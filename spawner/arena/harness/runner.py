"""Run one agent session on pydantic-ai with the harness tools."""

import logging
import os
import time
from collections.abc import Awaitable, Callable, Collection, Mapping, Sequence
from enum import StrEnum
from pathlib import Path

import pydantic_ai
from pydantic import BaseModel
from pydantic_ai import Agent, AgentRun, UsageLimits
from pydantic_ai.exceptions import AgentRunError
from pydantic_ai.messages import (
    FunctionToolCallEvent,
    FunctionToolResultEvent,
    ModelMessage,
    ModelRequest,
    ModelResponse,
)
from pydantic_ai.models import Model
from pydantic_ai.usage import RequestUsage, RunUsage

from .tools import TOOLS, ToolContext, ToolName

logger = logging.getLogger("arena.harness")

pydantic_ai.BANNER_ENABLED = False

TOOL_ARGUMENT_RETRIES = 3

SessionEvent = ModelResponse | FunctionToolCallEvent | FunctionToolResultEvent
EventCallback = Callable[[SessionEvent], Awaitable[None]]


class ModelPrice(BaseModel):
    """USD per million tokens. Cache reads fall back to the input price when unset."""

    input_per_million: float
    output_per_million: float
    cached_input_per_million: float | None = None

    def cost_usd(self, usage: RunUsage | RequestUsage) -> float:
        """Uncached input at the input price, cache reads at the cached price, output at the output price."""
        cached_price = self.cached_input_per_million
        if cached_price is None:
            cached_price = self.input_per_million
        uncached_input = usage.input_tokens - usage.cache_read_tokens
        return (
            uncached_input * self.input_per_million
            + usage.cache_read_tokens * cached_price
            + usage.output_tokens * self.output_per_million
        ) / 1_000_000


class SessionOutcome(StrEnum):
    OK = "ok"
    MAX_TURNS = "max_turns"
    ERROR = "error"


class SessionResult(BaseModel):
    outcome: SessionOutcome
    final_text: str
    turns: int
    input_tokens: int
    output_tokens: int
    cached_tokens: int
    cost_usd: float
    duration_seconds: float
    messages: list[ModelMessage]
    error: str | None = None


async def run_session(
    *,
    model: Model | str,
    system_prompt: str,
    user_prompt: str,
    cwd: Path,
    allowed_dirs: Sequence[Path],
    allowed_tools: Collection[ToolName],
    max_turns: int,
    price: ModelPrice,
    message_history: Sequence[ModelMessage] | None = None,
    extra_env: Mapping[str, str] | None = None,
    on_event: EventCallback | None = None,
) -> SessionResult:
    """Run the agent until it answers, hits `max_turns` model calls, or errors.

    `model` is a pydantic-ai model or a `provider:model` id (e.g. `openrouter:z-ai/glm-5.3-flash`).
    """
    started = time.monotonic()
    context = ToolContext(
        cwd=cwd.resolve(),
        allowed_dirs=tuple(directory.resolve() for directory in allowed_dirs),
        env={**os.environ, **(extra_env or {})},
    )
    agent = Agent(
        model,
        instructions=system_prompt,
        deps_type=ToolContext,
        tools=[TOOLS[name] for name in ToolName if name in allowed_tools],
        retries=TOOL_ARGUMENT_RETRIES,
    )
    outcome = SessionOutcome.OK
    error: str | None = None
    async with agent.iter(
        user_prompt,
        deps=context,
        message_history=list(message_history) if message_history else None,
        usage_limits=UsageLimits(request_limit=None),
    ) as run:
        unsent_tool_results: ModelRequest | None = None
        try:
            unsent_tool_results = await _drive(run, max_turns=max_turns, on_event=on_event)
        except AgentRunError as exc:
            logger.error("harness session failed: %s", exc)
            outcome = SessionOutcome.ERROR
            error = str(exc)
        messages = run.all_messages()
        if unsent_tool_results is not None:
            outcome = SessionOutcome.MAX_TURNS
            messages.append(unsent_tool_results)
        usage = run.usage
        final_text = run.result.output if run.result is not None else _last_response_text(messages)

    return SessionResult(
        outcome=outcome,
        final_text=final_text,
        turns=usage.requests,
        input_tokens=usage.input_tokens,
        output_tokens=usage.output_tokens,
        cached_tokens=usage.cache_read_tokens,
        cost_usd=price.cost_usd(usage),
        duration_seconds=time.monotonic() - started,
        messages=messages,
        error=error,
    )


async def _drive(
    run: AgentRun[ToolContext, str], *, max_turns: int, on_event: EventCallback | None
) -> ModelRequest | None:
    """Step the run to completion. Returns the tool results it did not send when it hit `max_turns`."""
    async for node in run:
        if Agent.is_model_request_node(node) and run.usage.requests >= max_turns:
            return node.request
        if Agent.is_call_tools_node(node) and on_event is not None:
            await on_event(node.model_response)
            async with node.stream(run.ctx) as tool_events:
                async for event in tool_events:
                    if isinstance(event, FunctionToolCallEvent | FunctionToolResultEvent):
                        await on_event(event)
    return None


def _last_response_text(messages: list[ModelMessage]) -> str:
    for message in reversed(messages):
        if isinstance(message, ModelResponse) and message.text:
            return message.text
    return ""
