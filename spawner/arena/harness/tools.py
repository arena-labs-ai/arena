"""The four session tools: read_file, write_file, edit_file, bash.

Every failure a model can recover from is raised as `ToolFailed`, which
pydantic-ai hands back to the model as a failed tool result instead of
aborting the run.
"""

import asyncio
import os
import signal
from dataclasses import dataclass
from enum import StrEnum
from pathlib import Path

from pydantic_ai import RunContext, Tool
from pydantic_ai.exceptions import ToolFailed

MAX_OUTPUT_CHARS = 30_000
DEFAULT_READ_LIMIT = 2_000
DEFAULT_BASH_TIMEOUT_SECONDS = 120
MAX_BASH_TIMEOUT_SECONDS = 600


class ToolName(StrEnum):
    READ_FILE = "read_file"
    WRITE_FILE = "write_file"
    EDIT_FILE = "edit_file"
    BASH = "bash"


@dataclass(frozen=True)
class ToolContext:
    cwd: Path
    allowed_dirs: tuple[Path, ...]
    env: dict[str, str]


async def read_file(
    ctx: RunContext[ToolContext],
    path: str,
    offset: int = 1,
    limit: int = DEFAULT_READ_LIMIT,
) -> str:
    """Read a text file and return its lines prefixed with line numbers.

    Args:
        path: File path, absolute or relative to the working directory.
        offset: Line number to start from (1-based).
        limit: Maximum number of lines to return.
    """
    if offset < 1 or limit < 1:
        raise ToolFailed("offset and limit must both be at least 1.")
    target = confine_path(ctx.deps, path)
    try:
        lines = target.read_text(errors="replace").splitlines()
    except OSError as exc:
        raise ToolFailed(f"Cannot read {path}: {exc}") from exc
    if not lines:
        return f"{path} is empty."
    selected = lines[offset - 1 : offset - 1 + limit]
    if not selected:
        return f"{path} has {len(lines)} lines; offset {offset} is past the end."
    numbered = "\n".join(
        f"{number:>6}\t{line}" for number, line in enumerate(selected, start=offset)
    )
    return truncate_output(numbered)


async def write_file(ctx: RunContext[ToolContext], path: str, content: str) -> str:
    """Write content to a file, replacing it if it exists and creating parent directories.

    Args:
        path: File path, absolute or relative to the working directory.
        content: The full file content.
    """
    target = confine_path(ctx.deps, path)
    try:
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(content)
    except (OSError, UnicodeEncodeError) as exc:
        raise ToolFailed(f"Cannot write {path}: {exc}") from exc
    return f"Wrote {len(content)} characters to {path}."


async def edit_file(
    ctx: RunContext[ToolContext],
    path: str,
    old: str,
    new: str,
    replace_all: bool = False,
) -> str:
    """Replace an exact string in a file.

    Args:
        path: File path, absolute or relative to the working directory.
        old: The exact text to replace. Must match exactly once unless replace_all is set.
        new: The replacement text.
        replace_all: Replace every occurrence instead of requiring a unique match.
    """
    if not old:
        raise ToolFailed("old must not be empty; use write_file to create a file.")
    target = confine_path(ctx.deps, path)
    try:
        text = target.read_text()
    except UnicodeDecodeError as exc:
        raise ToolFailed(f"{path} is not UTF-8 text; edit_file only edits text files.") from exc
    except OSError as exc:
        raise ToolFailed(f"Cannot read {path}: {exc}") from exc
    matches = text.count(old)
    if matches == 0:
        raise ToolFailed(f"old string not found in {path}.")
    if matches > 1 and not replace_all:
        raise ToolFailed(
            f"old string matches {matches} times in {path}; include more surrounding "
            "context to make it unique, or set replace_all."
        )
    try:
        target.write_text(text.replace(old, new))
    except (OSError, UnicodeEncodeError) as exc:
        raise ToolFailed(f"Cannot write {path}: {exc}") from exc
    return f"Replaced {matches} occurrence(s) in {path}."


async def bash(
    ctx: RunContext[ToolContext],
    command: str,
    timeout_seconds: int = DEFAULT_BASH_TIMEOUT_SECONDS,
) -> str:
    """Run a shell command in the working directory and return its output and exit code.

    The call waits until every process holding the output open exits, so redirect a
    background process's output (`server > server.log 2>&1 &`) or the call times out.

    Args:
        command: The bash command to run.
        timeout_seconds: Kill the command after this many seconds (max 600).
    """
    timeout = min(max(timeout_seconds, 1), MAX_BASH_TIMEOUT_SECONDS)
    try:
        process = await asyncio.create_subprocess_exec(
            "bash",
            "-c",
            command,
            cwd=ctx.deps.cwd,
            env=ctx.deps.env,
            stdin=asyncio.subprocess.DEVNULL,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
            start_new_session=True,
        )
    except (OSError, ValueError) as exc:
        raise ToolFailed(f"Cannot start command: {exc}") from exc
    assert process.stdout is not None and process.stderr is not None
    stdout: list[bytes] = []
    stderr: list[bytes] = []
    try:
        async with asyncio.timeout(timeout):
            await asyncio.gather(
                _collect(process.stdout, stdout),
                _collect(process.stderr, stderr),
                process.wait(),
            )
    except TimeoutError:
        await _kill_process_group(process)
        note = f"[timed out after {timeout} seconds; process group killed]"
        raise ToolFailed(_format_output(stdout, stderr, note)) from None
    except asyncio.CancelledError:
        await _kill_process_group(process)
        raise
    return _format_output(stdout, stderr, f"[exit code {process.returncode}]")


TOOLS: dict[ToolName, Tool[ToolContext]] = {
    ToolName.READ_FILE: Tool(read_file),
    ToolName.WRITE_FILE: Tool(write_file),
    ToolName.EDIT_FILE: Tool(edit_file),
    ToolName.BASH: Tool(bash),
}


def confine_path(context: ToolContext, path: str) -> Path:
    """Resolve `path` (following symlinks) and refuse it unless it is inside an allowed directory."""
    try:
        target = (context.cwd / path).resolve()
    except (OSError, ValueError, RuntimeError) as exc:
        raise ToolFailed(f"Invalid path {path!r}: {exc}") from exc
    if not any(target.is_relative_to(allowed) for allowed in context.allowed_dirs):
        allowed_list = ", ".join(str(allowed) for allowed in context.allowed_dirs)
        raise ToolFailed(f"{path} is outside the allowed directories ({allowed_list}).")
    return target


def truncate_output(text: str) -> str:
    if len(text) <= MAX_OUTPUT_CHARS:
        return text
    keep = MAX_OUTPUT_CHARS // 2
    cut = len(text) - 2 * keep
    return f"{text[:keep]}\n[... {cut} characters truncated ...]\n{text[-keep:]}"


async def _collect(stream: asyncio.StreamReader, chunks: list[bytes]) -> None:
    while chunk := await stream.read(65_536):
        chunks.append(chunk)


def _format_output(stdout: list[bytes], stderr: list[bytes], footer: str) -> str:
    sections = [b"".join(stdout).decode(errors="replace")]
    if stderr:
        sections.append(f"[stderr]\n{b''.join(stderr).decode(errors='replace')}")
    sections.append(footer)
    return truncate_output("\n".join(section for section in sections if section))


async def _kill_process_group(process: asyncio.subprocess.Process) -> None:
    try:
        os.killpg(process.pid, signal.SIGKILL)
    except ProcessLookupError:
        pass
    await process.wait()
