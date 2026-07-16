"""Building blocks for supporting (vuln="none") features in the deferred-
validation pipeline. Like vuln features but with no exploit: the only gate is the
agentic usability judge, which confirms the page is reachable, works on real
data, and behaves like a real product feature. The author-then-validate loop
lives in `pipeline.py`.
"""

from pathlib import Path

from .. import config as cfg
from ..agent import result_session_id, session_exists
from ..budget import SpawnMeta
from ..build_ledger import BuildLedger
from ..feature_contract import FeatureContract
from ..plan import Plan, PlanFeature
from ..progress import ProgressSink
from ..prompts import (
    _SUPPORTING_SYSTEM_APPEND,
    render_supporting_prompt,
    render_supporting_retry_prompt,
    stack_skills_for,
    theme_skill_name,
)
from ..spec import Spec
from ..verify import Lab
from .errors import SpawnReason
from .stage import classify_stage_error, run_agent_stage, stage_options
from .usability import judge_usability


async def author_supporting_feature(
    spec: Spec,
    plan: Plan,
    feature: PlanFeature,
    workdir: Path,
    sink: ProgressSink,
    meta: SpawnMeta,
    *,
    stage_name: str,
    prior_diff: str | None = None,
    resume: str | None = None,
    ledger: BuildLedger | None = None,
    contract: FeatureContract | None = None,
    link_routes: dict[str, str] | None = None,
) -> str | None:
    """Author (or, with `resume`+`prior_diff`, fix) one supporting feature in a
    single stage; returns its session id. Resumable session + feedback → short
    follow-up; otherwise the full prompt with any feedback inlined."""
    run_root = workdir.parent
    resume_id = (
        resume
        if session_exists(resume, run_root, max_bytes=cfg.SESSION_RESUME_MAX_BYTES)
        else None
    )
    options = stage_options(
        workdir=workdir,
        spec=spec,
        stage_skill="add-supporting-feature",
        extra_skills=[
            "validate-feature",
            "stock-images",
            theme_skill_name(spec),
            *stack_skills_for(spec),
        ],
        allowed_tools=["Read", "Write", "Edit", "Bash", "Glob", "Grep", "TodoWrite"],
        disallowed_tools=["WebFetch", "WebSearch"],
        max_turns=cfg.SUPPORTING_MAX_TURNS,
        system_append=_SUPPORTING_SYSTEM_APPEND,
        resume=resume_id,
        model=cfg.IMPL_MODEL,
    )
    if resume_id and prior_diff:
        prompt = render_supporting_retry_prompt(feature, prior_diff)
    else:
        prompt = render_supporting_prompt(
            spec,
            plan,
            feature,
            workdir=workdir,
            prior_diff=prior_diff,
            ledger=ledger,
            contract=contract,
            link_routes=link_routes,
        )

    _, result = await run_agent_stage(
        spec_id=spec.id,
        stage_name=stage_name,
        options=options,
        initial_prompt=prompt,
        validate=lambda: "supporting feature authored",
        sink=sink,
        max_fixups=cfg.FEATURE_MAX_FIXUPS,
        wallclock_seconds=cfg.SUPPORTING_WALLCLOCK_SECONDS,
        workdir=workdir,
        meta=meta,
        classify_error=lambda exc: classify_stage_error(exc, prefix="supporting"),
        wallclock_reason=SpawnReason.SUPPORTING_WALLCLOCK,
    )
    return result_session_id(result)


async def validate_supporting_feature(
    spec: Spec,
    feature: PlanFeature,
    workdir: Path,
    sink: ProgressSink,
    meta: SpawnMeta,
    *,
    lab: Lab,
) -> str | None:
    """Run the usability judge against an already-running `lab`. Returns the
    judge's feedback when it fails, else None (including when there's no browser
    or UI to drive — the sanity sweep is the global gate there)."""
    verdict = await judge_usability(
        spec=spec, feature=feature, workdir=workdir, sink=sink, meta=meta, lab=lab
    )
    if verdict is not None and not verdict.ok:
        return verdict.as_feedback()
    return None
