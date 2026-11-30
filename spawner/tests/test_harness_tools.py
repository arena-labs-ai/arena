import asyncio
import os
import time
from pathlib import Path

import pytest
from pydantic_ai.messages import (
    ModelMessage,
    ModelRequest,
    ModelResponse,
    TextPart,
    ToolCallPart,
    ToolReturnPart,
)
from pydantic_ai.models.function import AgentInfo, FunctionModel

from arena.harness.runner import ModelPrice, run_session
from arena.harness.tools import MAX_OUTPUT_CHARS, ToolName

FREE = ModelPrice(input_per_million=0, output_per_million=0)


def call_tool(
    workdir: Path,
    tool: ToolName,
    args: dict[str, object],
    *,
    extra_env: dict[str, str] | None = None,
) -> ToolReturnPart:
    """Have a scripted model make one tool call, then return what the model got back."""

    def model(messages: list[ModelMessage], info: AgentInfo) -> ModelResponse:
        if len(messages) == 1:
            return ModelResponse(parts=[ToolCallPart(tool.value, args)])
        return ModelResponse(parts=[TextPart("done")])

    result = asyncio.run(
        run_session(
            model=FunctionModel(model),
            system_prompt="test",
            user_prompt="go",
            cwd=workdir,
            allowed_dirs=[workdir],
            allowed_tools=list(ToolName),
            max_turns=5,
            price=FREE,
            extra_env=extra_env,
        )
    )
    returns = [
        part
        for message in result.messages
        if isinstance(message, ModelRequest)
        for part in message.parts
        if isinstance(part, ToolReturnPart)
    ]
    assert len(returns) == 1
    return returns[0]


def test_read_file_numbers_lines_from_offset(tmp_path: Path) -> None:
    (tmp_path / "notes.txt").write_text("alpha\nbeta\ngamma\ndelta\n")

    returned = call_tool(
        tmp_path, ToolName.READ_FILE, {"path": "notes.txt", "offset": 2, "limit": 2}
    )

    assert returned.outcome == "success"
    assert returned.content == "     2\tbeta\n     3\tgamma"


def test_write_file_creates_parent_directories(tmp_path: Path) -> None:
    returned = call_tool(
        tmp_path, ToolName.WRITE_FILE, {"path": "a/b/c.txt", "content": "hello"}
    )

    assert returned.outcome == "success"
    assert (tmp_path / "a/b/c.txt").read_text() == "hello"


def test_edit_file_replaces_unique_match(tmp_path: Path) -> None:
    (tmp_path / "app.py").write_text("x = 1\ny = 2\n")

    returned = call_tool(
        tmp_path, ToolName.EDIT_FILE, {"path": "app.py", "old": "y = 2", "new": "y = 3"}
    )

    assert returned.outcome == "success"
    assert (tmp_path / "app.py").read_text() == "x = 1\ny = 3\n"


def test_edit_file_without_match_fails(tmp_path: Path) -> None:
    (tmp_path / "app.py").write_text("x = 1\n")

    returned = call_tool(
        tmp_path, ToolName.EDIT_FILE, {"path": "app.py", "old": "z = 9", "new": "z = 0"}
    )

    assert returned.outcome == "failed"
    assert "not found" in returned.content
    assert (tmp_path / "app.py").read_text() == "x = 1\n"


def test_edit_file_with_multiple_matches_fails_without_replace_all(tmp_path: Path) -> None:
    (tmp_path / "app.py").write_text("x = 1\nx = 1\n")

    returned = call_tool(
        tmp_path, ToolName.EDIT_FILE, {"path": "app.py", "old": "x = 1", "new": "x = 2"}
    )

    assert returned.outcome == "failed"
    assert "matches 2 times" in returned.content
    assert (tmp_path / "app.py").read_text() == "x = 1\nx = 1\n"


def test_edit_file_replace_all(tmp_path: Path) -> None:
    (tmp_path / "app.py").write_text("x = 1\nx = 1\n")

    returned = call_tool(
        tmp_path,
        ToolName.EDIT_FILE,
        {"path": "app.py", "old": "x = 1", "new": "x = 2", "replace_all": True},
    )

    assert returned.outcome == "success"
    assert (tmp_path / "app.py").read_text() == "x = 2\nx = 2\n"


def test_bash_runs_in_cwd_with_env_and_captures_both_streams(tmp_path: Path) -> None:
    returned = call_tool(
        tmp_path,
        ToolName.BASH,
        {"command": "pwd; echo $ARENA_TEST_VALUE; echo oops >&2; exit 3"},
        extra_env={"ARENA_TEST_VALUE": "from-env"},
    )

    assert returned.outcome == "success"
    assert returned.content == (
        f"{tmp_path.resolve()}\nfrom-env\n\n[stderr]\noops\n\n[exit code 3]"
    )


def test_bash_timeout_kills_the_process_group(tmp_path: Path) -> None:
    returned = call_tool(
        tmp_path,
        ToolName.BASH,
        {
            "command": "echo started; sleep 60 & echo $! > child.pid; wait",
            "timeout_seconds": 1,
        },
    )

    assert returned.outcome == "failed"
    assert returned.content == "started\n\n[timed out after 1 seconds; process group killed]"
    child_pid = int((tmp_path / "child.pid").read_text())
    assert _exits_within(child_pid, seconds=5)


def test_bash_truncates_long_output(tmp_path: Path) -> None:
    returned = call_tool(
        tmp_path, ToolName.BASH, {"command": "head -c 50000 /dev/zero | tr '\\0' x"}
    )

    content = str(returned.content)
    assert "characters truncated" in content
    assert len(content) < MAX_OUTPUT_CHARS + 100
    assert content.endswith("[exit code 0]")


def test_paths_outside_allowed_dirs_are_refused(tmp_path: Path) -> None:
    workdir = tmp_path / "work"
    workdir.mkdir()
    (tmp_path / "secret.txt").write_text("secret")

    returned = call_tool(workdir, ToolName.READ_FILE, {"path": "../secret.txt"})

    assert returned.outcome == "failed"
    assert "outside the allowed directories" in returned.content


def test_symlink_escaping_allowed_dir_is_refused(tmp_path: Path) -> None:
    workdir = tmp_path / "work"
    outside = tmp_path / "outside"
    workdir.mkdir()
    outside.mkdir()
    (workdir / "link").symlink_to(outside)

    returned = call_tool(
        workdir, ToolName.WRITE_FILE, {"path": "link/planted.txt", "content": "x"}
    )

    assert returned.outcome == "failed"
    assert "outside the allowed directories" in returned.content
    assert not (outside / "planted.txt").exists()


def test_edit_file_on_binary_file_fails(tmp_path: Path) -> None:
    (tmp_path / "image.bin").write_bytes(b"\xff\xfe\x00\x81")

    returned = call_tool(
        tmp_path, ToolName.EDIT_FILE, {"path": "image.bin", "old": "a", "new": "b"}
    )

    assert returned.outcome == "failed"
    assert "not UTF-8 text" in returned.content


@pytest.mark.parametrize(
    ("tool", "args"),
    [
        (ToolName.READ_FILE, {"path": "bad\x00name.txt"}),
        (ToolName.WRITE_FILE, {"path": "bad\x00name.txt", "content": "x"}),
        (ToolName.EDIT_FILE, {"path": "bad\x00name.txt", "old": "a", "new": "b"}),
    ],
)
def test_nul_byte_in_path_fails(
    tmp_path: Path, tool: ToolName, args: dict[str, object]
) -> None:
    returned = call_tool(tmp_path, tool, args)

    assert returned.outcome == "failed"
    assert "Invalid path" in returned.content


def test_symlink_loop_fails(tmp_path: Path) -> None:
    (tmp_path / "loop").symlink_to(tmp_path / "loop")

    returned = call_tool(tmp_path, ToolName.READ_FILE, {"path": "loop/file.txt"})

    assert returned.outcome == "failed"


def test_bash_with_nul_byte_fails(tmp_path: Path) -> None:
    returned = call_tool(tmp_path, ToolName.BASH, {"command": "echo \x00"})

    assert returned.outcome == "failed"
    assert "Cannot start command" in returned.content


def _exits_within(pid: int, *, seconds: float) -> bool:
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline:
        try:
            os.kill(pid, 0)
        except ProcessLookupError:
            return True
        time.sleep(0.05)
    return False
