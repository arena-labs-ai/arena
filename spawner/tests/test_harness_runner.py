import asyncio
import subprocess
import sys
from pathlib import Path

import pytest
from pydantic_ai.messages import (
    ModelMessage,
    ModelRequest,
    ModelResponse,
    TextPart,
    ToolCallPart,
    ToolReturnPart,
    UserPromptPart,
)
from pydantic_ai.models.function import AgentInfo, FunctionModel
from pydantic_ai.models.test import TestModel
from pydantic_ai.usage import RequestUsage

from arena.harness.history import load_history, save_history
from arena.harness.runner import (
    ModelPrice,
    SessionEvent,
    SessionOutcome,
    SessionResult,
    run_session,
)
from arena.harness.tools import ToolName

FREE = ModelPrice(input_per_million=0, output_per_million=0)


def run(
    workdir: Path,
    model: FunctionModel | TestModel,
    *,
    allowed_tools: list[ToolName] | None = None,
    max_turns: int = 10,
    price: ModelPrice = FREE,
    history: list[ModelMessage] | None = None,
    events: list[SessionEvent] | None = None,
) -> SessionResult:
    async def record(event: SessionEvent) -> None:
        if events is not None:
            events.append(event)

    return asyncio.run(
        run_session(
            model=model,
            system_prompt="test",
            user_prompt="go",
            cwd=workdir,
            allowed_dirs=[workdir],
            allowed_tools=list(ToolName) if allowed_tools is None else allowed_tools,
            max_turns=max_turns,
            price=price,
            message_history=history,
            on_event=record,
        )
    )


def tool_returns(messages: list[ModelMessage]) -> list[ToolReturnPart]:
    return [
        part
        for message in messages
        if isinstance(message, ModelRequest)
        for part in message.parts
        if isinstance(part, ToolReturnPart)
    ]


def test_completes_with_final_text(tmp_path: Path) -> None:
    result = run(tmp_path, TestModel(call_tools=[], custom_output_text="all done"))

    assert result.outcome == SessionOutcome.OK
    assert result.final_text == "all done"
    assert result.turns == 1
    assert result.error is None


def test_tool_error_is_fed_back_and_model_recovers(tmp_path: Path) -> None:
    (tmp_path / "app.py").write_text("x = 1\n")

    def model(messages: list[ModelMessage], info: AgentInfo) -> ModelResponse:
        returned = tool_returns(messages)
        if not returned:
            call = {"path": "app.py", "old": "y = 1", "new": "y = 2"}
        elif returned[-1].outcome == "failed":
            call = {"path": "app.py", "old": "x = 1", "new": "x = 2"}
        else:
            return ModelResponse(parts=[TextPart("fixed")])
        return ModelResponse(parts=[ToolCallPart("edit_file", call)])

    result = run(tmp_path, FunctionModel(model))

    assert result.outcome == SessionOutcome.OK
    assert result.final_text == "fixed"
    assert [part.outcome for part in tool_returns(result.messages)] == ["failed", "success"]
    assert (tmp_path / "app.py").read_text() == "x = 2\n"


def test_stops_at_max_turns(tmp_path: Path) -> None:
    def model(messages: list[ModelMessage], info: AgentInfo) -> ModelResponse:
        return ModelResponse(parts=[ToolCallPart("bash", {"command": "echo again"})])

    result = run(tmp_path, FunctionModel(model), max_turns=3)

    assert result.outcome == SessionOutcome.MAX_TURNS
    assert result.turns == 3
    assert len(tool_returns(result.messages)) == 3
    assert isinstance(result.messages[-1], ModelRequest)


def test_resumes_from_saved_history(tmp_path: Path) -> None:
    def first(messages: list[ModelMessage], info: AgentInfo) -> ModelResponse:
        if not tool_returns(messages):
            return ModelResponse(
                parts=[ToolCallPart("write_file", {"path": "a.txt", "content": "one"})]
            )
        return ModelResponse(parts=[TextPart("wrote a.txt")])

    first_result = run(tmp_path, FunctionModel(first))
    history_path = tmp_path / "history" / "session.json"
    save_history(history_path, first_result.messages)

    seen: list[ModelMessage] = []

    def second(messages: list[ModelMessage], info: AgentInfo) -> ModelResponse:
        seen.extend(messages)
        return ModelResponse(parts=[TextPart("continued")])

    second_result = run(tmp_path, FunctionModel(second), history=load_history(history_path))

    assert second_result.outcome == SessionOutcome.OK
    assert any(
        isinstance(part, ToolCallPart) and part.tool_name == "write_file"
        for message in seen
        if isinstance(message, ModelResponse)
        for part in message.parts
    )
    prompts = [
        part.content
        for message in second_result.messages
        if isinstance(message, ModelRequest)
        for part in message.parts
        if isinstance(part, UserPromptPart)
    ]
    assert prompts == ["go", "go"]
    assert len(second_result.messages) == len(first_result.messages) + 2


def test_resumes_from_history_saved_at_max_turns(tmp_path: Path) -> None:
    def busy(messages: list[ModelMessage], info: AgentInfo) -> ModelResponse:
        return ModelResponse(parts=[ToolCallPart("bash", {"command": "echo step"})])

    capped = run(tmp_path, FunctionModel(busy), max_turns=1)
    assert capped.outcome == SessionOutcome.MAX_TURNS
    history_path = tmp_path / "capped.json"
    save_history(history_path, capped.messages)

    def finish(messages: list[ModelMessage], info: AgentInfo) -> ModelResponse:
        assert tool_returns(messages)[-1].content == "step\n\n[exit code 0]"
        return ModelResponse(parts=[TextPart("finished")])

    resumed = run(tmp_path, FunctionModel(finish), history=load_history(history_path))

    assert resumed.outcome == SessionOutcome.OK
    assert resumed.final_text == "finished"


@pytest.mark.parametrize(
    ("allowed", "expected"),
    [
        ([ToolName.READ_FILE], ["read_file"]),
        (
            [ToolName.READ_FILE, ToolName.WRITE_FILE, ToolName.EDIT_FILE],
            ["read_file", "write_file", "edit_file"],
        ),
    ],
)
def test_only_allowed_tools_are_offered(
    tmp_path: Path, allowed: list[ToolName], expected: list[str]
) -> None:
    offered: list[str] = []

    def model(messages: list[ModelMessage], info: AgentInfo) -> ModelResponse:
        offered.extend(tool.name for tool in info.function_tools)
        return ModelResponse(parts=[TextPart("ok")])

    run(tmp_path, FunctionModel(model), allowed_tools=allowed)

    assert offered == expected


def test_events_report_responses_and_tool_calls(tmp_path: Path) -> None:
    events: list[SessionEvent] = []

    run(tmp_path, TestModel(call_tools=["bash"]), allowed_tools=[ToolName.BASH], events=events)

    kinds = [type(event).__name__ for event in events]
    assert kinds == ["ModelResponse", "FunctionToolCallEvent", "FunctionToolResultEvent", "ModelResponse"]


def test_cost_uses_caller_prices_and_cached_rate(tmp_path: Path) -> None:
    def model(messages: list[ModelMessage], info: AgentInfo) -> ModelResponse:
        return ModelResponse(
            parts=[TextPart("ok")],
            usage=RequestUsage(input_tokens=1_000_000, cache_read_tokens=400_000, output_tokens=100_000),
        )

    price = ModelPrice(input_per_million=2.0, output_per_million=10.0, cached_input_per_million=0.5)
    result = run(tmp_path, FunctionModel(model), price=price)

    assert result.input_tokens == 1_000_000
    assert result.cached_tokens == 400_000
    assert result.output_tokens == 100_000
    assert result.cost_usd == pytest.approx(0.6 * 2.0 + 0.4 * 0.5 + 0.1 * 10.0)


def test_harness_does_not_load_claude_agent_sdk() -> None:
    check = (
        "import sys, arena.harness.runner, arena.harness.history; "
        "sys.exit('claude_agent_sdk' in sys.modules)"
    )
    assert subprocess.run([sys.executable, "-c", check]).returncode == 0


def test_model_failure_reports_error_outcome_with_history(tmp_path: Path) -> None:
    def model(messages: list[ModelMessage], info: AgentInfo) -> ModelResponse:
        return ModelResponse(parts=[ToolCallPart("read_file", {"wrong_argument": 1})])

    result = run(tmp_path, FunctionModel(model))

    assert result.outcome == SessionOutcome.ERROR
    assert result.error is not None
    assert result.messages
