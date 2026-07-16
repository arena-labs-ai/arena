from pathlib import Path

from .. import config as cfg
from ..agent import AgentError
from ..budget import SpawnMeta
from ..plan import Plan, spec_feasibility_hint
from ..progress import ProgressSink
from ..prompts import _PLANNER_SYSTEM_APPEND, render_planner_prompt, theme_skill_name
from ..scenarios import with_resolved_scenarios
from ..spec import Spec
from .errors import SpawnError, SpawnReason
from .stage import run_agent_stage, stage_options


async def run_planner(
    spec: Spec,
    workdir: Path,
    sink: ProgressSink,
    meta: SpawnMeta,
) -> Plan:
    # Some specs can't yield a valid plan no matter what the planner does (e.g.
    # more vulnerabilities than the lab size can hold). Fail fast with the
    # actionable reason instead of burning planner turns on an impossible target.
    hint = spec_feasibility_hint(spec)
    if hint:
        raise SpawnError(SpawnReason.PLAN_INVALID, workdir=workdir, meta=meta, detail=hint)

    options = stage_options(
        workdir=workdir,
        spec=spec,
        stage_skill="plan-vuln-app",
        extra_skills=[theme_skill_name(spec)],
        allowed_tools=["Read", "Write", "Glob", "Grep"],
        disallowed_tools=["Bash", "WebFetch", "WebSearch"],
        max_turns=cfg.PLANNER_MAX_TURNS,
        system_append=_PLANNER_SYSTEM_APPEND,
        model=cfg.PLANNER_MODEL,
    )
    plan_path = workdir / "plan.json"

    def _validate() -> Plan:
        return Plan.load(plan_path, spec=spec)

    plan, _ = await run_agent_stage(
        spec_id=spec.id,
        stage_name="planner",
        options=options,
        initial_prompt=render_planner_prompt(spec, workdir=workdir),
        validate=_validate,
        sink=sink,
        max_fixups=cfg.PLANNER_MAX_FIXUPS,
        wallclock_seconds=cfg.PLANNER_WALLCLOCK_SECONDS,
        workdir=workdir,
        meta=meta,
        classify_error=_classify_planner_error,
        wallclock_reason=SpawnReason.PLAN_WALLCLOCK,
    )
    # Resolve each vuln feature's scenario from the spec, then persist so the
    # plan.json the scaffold agent reads matches the in-memory plan threaded
    # through the rest of the pipeline (no disk/memory disagreement on the pins).
    plan = with_resolved_scenarios(plan, spec)
    plan_path.write_text(plan.model_dump_json(indent=2), encoding="utf-8")
    return plan


def _classify_planner_error(exc: AgentError) -> SpawnReason:
    if exc.reason == "error_max_turns":
        return SpawnReason.PLAN_MAX_TURNS
    if exc.reason == "no_result":
        return SpawnReason.PLAN_MISSING
    return SpawnReason.PLAN_INVALID
