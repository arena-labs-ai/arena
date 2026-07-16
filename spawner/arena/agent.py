"""Multi-turn SDK driver with validation-driven fixup follow-ups.

This module exists alongside `arena/validator.py` which uses the older
function-style `query(...)` API in a one-shot loop. The spawn pipeline
needs in-session fixup (when Pydantic / verifier diffs come back, ask
the same session to repair the artifact rather than restarting), which
is what `ClaudeSDKClient` supports and what `run_with_validation` wraps.
The validator.py path will migrate here when it grows fixup needs of
its own — see the architecture note in validator.py.
"""

import json
import os
import re
from collections.abc import Awaitable, Callable
from pathlib import Path
from typing import TypeVar

from claude_agent_sdk import ClaudeAgentOptions, ClaudeSDKClient, ResultMessage
from pydantic import ValidationError

from .feature_contract import FeatureContractError
from .plan import PlanError
from .progress import ProgressSink

T = TypeVar("T")


# ── Session resume helpers ──────────────────────────────────────────────────
# The SDK persists each session's transcript to
# `<config>/projects/<encoded-cwd>/<session-id>.jsonl`, where <config> is
# $CLAUDE_CONFIG_DIR or ~/.claude and <encoded-cwd> is the absolute cwd with
# every non-alphanumeric character replaced by '-'. `resume=<id>` finds it ONLY
# when the resuming run uses the same cwd and the file exists — otherwise the
# SDK silently starts a fresh session. We check existence before resuming so a
# retry never ends up blind: present → resume with a short follow-up; missing →
# fall back to a cold run that re-sends the full prompt.


def result_session_id(result: ResultMessage | None) -> str | None:
    """The SDK session id of a finished stage, used to `resume` it later."""
    return getattr(result, "session_id", None) if result is not None else None


def session_transcript_path(session_id: str, cwd: Path | str) -> Path:
    config_dir = os.environ.get("CLAUDE_CONFIG_DIR")
    root = Path(config_dir) if config_dir else Path.home() / ".claude"
    encoded_cwd = re.sub(r"[^a-zA-Z0-9]", "-", str(Path(cwd).resolve()))
    return root / "projects" / encoded_cwd / f"{session_id}.jsonl"


def session_exists(
    session_id: str | None,
    cwd: Path | str,
    *,
    max_bytes: int | None = None,
) -> bool:
    """True when the SDK can resume `session_id` from `cwd` (its transcript is on
    disk where the SDK will look). When `max_bytes` is set, oversized transcripts
    are treated as non-resumable so hard retry cases can fall back to a cold run
    before the SDK rejects an overlong prompt."""
    if not session_id:
        return False
    path = session_transcript_path(session_id, cwd)
    if not path.is_file():
        return False
    return max_bytes is None or path.stat().st_size <= max_bytes


class VerifierFailure(Exception):
    """
    Raised by a stage's validate() callback when a runtime verifier (docker
    build, health probe, exploit replay) fails. The `diff` is shown to the
    agent verbatim as the fix-up prompt body.
    """

    def __init__(self, diff: str) -> None:
        self.diff = diff
        super().__init__(diff)


# Validation failures that we ask the model to fix in-session.
# Anything outside this tuple bubbles up as a real error.
_FIXABLE = (
    ValidationError,
    PlanError,
    FeatureContractError,
    json.JSONDecodeError,
    FileNotFoundError,
    VerifierFailure,
)


class AgentError(Exception):
    def __init__(
        self,
        reason: str,
        *,
        last_result: ResultMessage | None = None,
        detail: str | None = None,
    ) -> None:
        self.reason = reason
        self.last_result = last_result
        self.detail = detail
        super().__init__(reason)


async def run_with_validation(
    *,
    spec_id: str,
    options: ClaudeAgentOptions,
    initial_prompt: str,
    validate: Callable[[], T] | Callable[[], Awaitable[T]],
    sink: ProgressSink,
    max_fixup_attempts: int = 2,
) -> tuple[T, ResultMessage]:
    """
    Run an agent in an interactive session. After it reports done, call
    `validate()` — which loads/parses the artifact the agent wrote and
    raises one of:
      - FileNotFoundError      (agent never wrote the file)
      - json.JSONDecodeError   (file is not valid JSON)
      - pydantic.ValidationError (field-level schema problem)
      - PlanError              (cross-artifact / spec mismatch)

    On any of these, send a follow-up message in the same session
    describing what failed and let the agent fix the file. Repeats up to
    max_fixup_attempts before giving up.

    Returns (validated_value, last_ResultMessage).
    """
    async with ClaudeSDKClient(options=options) as client:
        await client.query(initial_prompt)
        result = await _drain(client, sink, spec_id)

        for attempt in range(max_fixup_attempts + 1):
            try:
                value = validate()
                if hasattr(value, "__await__"):
                    value = await value  # type: ignore[misc]
                return value, result
            except _FIXABLE as exc:
                if attempt == max_fixup_attempts:
                    # Only a curated, customer-facing hint is carried forward —
                    # never the raw exception text (which can be a Pydantic dump
                    # or a verifier diff). Today only PlanError sets one.
                    raise AgentError(
                        "validation_failed",
                        last_result=result,
                        detail=getattr(exc, "user_hint", None),
                    ) from exc
                await client.query(_fixup_prompt(exc))
                result = await _drain(client, sink, spec_id)

    raise AgentError("validation_failed", last_result=result)


async def _drain(
    client: ClaudeSDKClient, sink: ProgressSink, spec_id: str
) -> ResultMessage:
    last: ResultMessage | None = None
    async for msg in client.receive_response():
        await sink.emit(spec_id, msg)
        if isinstance(msg, ResultMessage):
            last = msg
    if last is None:
        raise AgentError("no_result")
    if last.is_error:
        raise AgentError(last.subtype or "error", last_result=last)
    return last


def _fixup_prompt(exc: Exception) -> str:
    if isinstance(exc, ValidationError):
        errors = "\n".join(
            f"  - {'.'.join(str(p) for p in e['loc'])}: {e['msg']}"
            for e in exc.errors()
        )
        body = f"The output file failed Pydantic validation:\n{errors}"
    elif isinstance(exc, json.JSONDecodeError):
        body = (
            f"The output file is not valid JSON: {exc.msg} "
            f"(line {exc.lineno}, column {exc.colno})"
        )
    elif isinstance(exc, FileNotFoundError):
        body = (
            "The expected output file was not written. "
            "Please write it to the path specified in the user prompt."
        )
    elif isinstance(exc, VerifierFailure):
        body = f"Runtime verifier reported:\n\n{exc.diff}"
    else:
        body = f"The output file is invalid: {exc}"

    return (
        f"{body}\n\n"
        f"Please fix the file in $ARENA_WORKDIR and report done again. "
        f"Only fix the listed problems — do not rewrite parts that were not flagged."
    )
