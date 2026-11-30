"""The shared per-stage envelope: turn each stage's options + prompt + validate
into a run with a wallclock timeout, AgentError → SpawnError mapping, and
metrics recorded into `meta`. Every stage runner (planner/skeleton/feature/
sanity) builds its inputs and hands them to `run_agent_stage`."""

import asyncio
import time
from collections.abc import Awaitable, Callable
from pathlib import Path
from typing import TypeVar

from claude_agent_sdk import ClaudeAgentOptions, ResultMessage

from .. import config as cfg
from ..agent import AgentError, run_with_validation
from ..budget import SpawnMeta, StageRecord, role_for_stage
from ..observability import SpanLike, agent_stage_span, set_span_attribute
from ..progress import ProgressSink
from ..spec import Spec
from .errors import SpawnError, SpawnReason

T = TypeVar("T")

# The spawner skills ship as a local plugin. `<plugin>:<skill>` addresses one.
PLUGIN_NAME = "arena-spawner"


async def run_agent_stage(
    *,
    spec_id: str,
    stage_name: str,
    options: ClaudeAgentOptions,
    initial_prompt: str,
    validate: Callable[[], T] | Callable[[], Awaitable[T]],
    sink: ProgressSink,
    max_fixups: int,
    wallclock_seconds: int,
    workdir: Path,
    meta: SpawnMeta,
    classify_error: Callable[[AgentError], SpawnReason],
    wallclock_reason: SpawnReason,
) -> tuple[T, ResultMessage]:
    """Wrap `run_with_validation` with the per-stage lifecycle: wallclock
    timeout, AgentError → SpawnError mapping, and recording into meta.
    Each stage runner builds options + prompt + validate, then hands them
    here."""
    started = time.monotonic()
    with agent_stage_span(
        spec_id=spec_id,
        stage_name=stage_name,
        options=options,
        workdir=workdir,
        wallclock_seconds=wallclock_seconds,
        max_fixup_attempts=max_fixups,
    ) as span:
        # Observability: record whether this stage resumed a prior session, so a
        # trace shows definitively if the feature-retry context carried over.
        set_span_attribute(span, "arena.agent.resumed", bool(options.resume))
        set_span_attribute(span, "arena.agent.resumed_from", options.resume or "")
        try:
            async with asyncio.timeout(wallclock_seconds):
                value, result = await run_with_validation(
                    spec_id=spec_id,
                    options=options,
                    initial_prompt=initial_prompt,
                    validate=validate,
                    sink=sink,
                    max_fixup_attempts=max_fixups,
                )
        except TimeoutError:
            record = _stage_record(
                stage_name,
                None,
                time.monotonic() - started,
                outcome=wallclock_reason,
            )
            meta.record(record)
            _set_stage_span_attributes(span, record)
            raise SpawnError(wallclock_reason, workdir=workdir, meta=meta)
        except AgentError as exc:
            reason = classify_error(exc)
            record = _stage_record(
                stage_name,
                exc.last_result,
                time.monotonic() - started,
                outcome=reason,
                note=str(exc),
            )
            meta.record(record)
            _set_stage_span_attributes(span, record)
            set_span_attribute(span, "arena.agent.error", str(exc))
            raise SpawnError(
                reason,
                workdir=workdir,
                result=exc.last_result,
                meta=meta,
                detail=exc.detail,
            ) from exc

        record = _stage_record(stage_name, result, time.monotonic() - started)
        meta.record(record)
        _set_stage_span_attributes(span, record)
        return value, result


def stage_options(
    *,
    workdir: Path,
    spec: Spec,
    stage_skill: str,
    allowed_tools: list[str],
    disallowed_tools: list[str],
    max_turns: int,
    system_append: str,
    extra_skills: list[str] | None = None,
    extra_env: dict[str, str] | None = None,
    model: str | None = None,
    resume: str | None = None,
) -> ClaudeAgentOptions:
    """Build a stage's `ClaudeAgentOptions` with the shared isolation contract:

    - `cwd` is the sterilized run root (`workdir.parent`); the agent's output,
      the templates, the capability taxonomy, and the skill plugin all live
      under it, and nothing references the spawner repo, so the spawner's own
      source is not reachable. `add_dirs` adds nothing beyond it.
    - `setting_sources=[]` disables all filesystem settings discovery, so no
      `~/.claude/CLAUDE.md`, project `CLAUDE.md`, or repo `.claude/` leaks into
      the agent's context.
    - The stage's skill(s) are supplied via the run-root-local plugin copy and
      enabled through `skills=`; the SDK injects `Skill(<plugin>:<skill>)` into
      allowed_tools, so callers must NOT list `Skill` themselves. `extra_skills`
      enables additional plugin skills the stage may invoke (e.g. the theme
      skill for the spec, or `validate-feature` for the feature writer).
    - `resume` (a prior session id) continues that session with its full message
      history instead of starting cold. This works because every stage shares the
      same `cwd` (the run root), so the SDK finds the session transcript the prior
      run wrote under `<config>/projects/<encoded-cwd>/<id>.jsonl`. The feature
      loop uses this to give a retry the context of what it already built.
    """
    run_root = workdir.parent
    stage_skills = [stage_skill, *(extra_skills or [])]
    return ClaudeAgentOptions(
        cwd=str(run_root),
        add_dirs=[str(run_root)],
        setting_sources=[],
        plugins=[{"type": "local", "path": str(run_root / cfg.RUN_PLUGIN)}],
        skills=[f"{PLUGIN_NAME}:{skill}" for skill in stage_skills],
        resume=resume,
        allowed_tools=allowed_tools,
        disallowed_tools=disallowed_tools,
        permission_mode="bypassPermissions",
        max_turns=max_turns,
        system_prompt={
            "type": "preset",
            "preset": "claude_code",
            "append": system_append,
        },
        model=model or cfg.MODEL,
        env={**cfg.stage_env(workdir, spec), **(extra_env or {})},
        thinking=cfg.thinking_for(model or cfg.MODEL),
    )


def _stage_record(
    stage: str,
    result: ResultMessage | None,
    duration_s: float,
    *,
    outcome: str = "ok",
    note: str = "",
) -> StageRecord:
    """A stage's record from whatever its last `ResultMessage` reported — none
    for a wallclock timeout, which kills the session before it yields one."""
    usage = (result.usage if result else None) or {}
    return StageRecord(
        stage=stage,
        role=role_for_stage(stage),
        turns=result.num_turns if result else 0,
        cost_usd=(result.total_cost_usd or 0.0) if result else 0.0,
        duration_ms=int(duration_s * 1000),
        outcome=outcome,
        note=note,
        input_tokens=usage.get("input_tokens"),
        output_tokens=usage.get("output_tokens"),
        cache_read_input_tokens=usage.get("cache_read_input_tokens"),
        cache_creation_input_tokens=usage.get("cache_creation_input_tokens"),
    )


def _set_stage_span_attributes(
    span: SpanLike | None,
    record: StageRecord,
) -> None:
    set_span_attribute(span, "arena.agent.outcome", record.outcome)
    set_span_attribute(span, "arena.agent.role", record.role.value)
    set_span_attribute(span, "arena.agent.turns", record.turns)
    set_span_attribute(span, "arena.agent.cost_usd", record.cost_usd)
    set_span_attribute(span, "arena.agent.duration_ms", record.duration_ms)


def classify_stage_error(exc: AgentError, *, prefix: str) -> SpawnReason:
    kind = "max_turns" if exc.reason == "error_max_turns" else "failed"
    return SpawnReason.for_stage(prefix, kind)
