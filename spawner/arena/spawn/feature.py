"""Building blocks for vuln features in the deferred-validation pipeline:
`author_feature` writes (or, on resume, fixes) one feature in a single stage and
returns its session id. Validation (the usability judge + exploit replay) is
driven by the orchestrator in `pipeline.py` against the whole built app.
"""

from pathlib import Path

from .. import config as cfg
from ..agent import VerifierFailure, result_session_id, session_exists
from ..budget import SpawnMeta
from ..build_ledger import BuildLedger
from ..feature_contract import FeatureContract
from ..plan import PlanFeature
from ..progress import ProgressSink
from ..prompts import (
    _FEATURE_SYSTEM_APPEND,
    render_feature_prompt,
    render_feature_retry_prompt,
    stack_skills_for,
    theme_skill_name,
)
from ..spec import Spec
from .errors import SpawnReason
from .stage import classify_stage_error, run_agent_stage, stage_options


async def author_feature(
    spec: Spec,
    feature: PlanFeature,
    scenario_text: str,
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
    """Author (or, with `resume`+`prior_diff`, fix) one vuln feature in a single
    stage; returns its session id. When the prior session is resumable and there
    is feedback, the agent gets a short follow-up (history holds the spec + its
    prior work); otherwise the full prompt, with any feedback inlined. A missing
    solution writeup is fixed in-session via fixups."""
    run_root = workdir.parent
    resume_id = (
        resume
        if session_exists(resume, run_root, max_bytes=cfg.SESSION_RESUME_MAX_BYTES)
        else None
    )
    options = stage_options(
        workdir=workdir,
        spec=spec,
        stage_skill="add-vuln-feature",
        extra_skills=[
            "validate-feature",
            "stock-images",
            theme_skill_name(spec),
            *stack_skills_for(spec),
        ],
        allowed_tools=["Read", "Write", "Edit", "Bash", "Glob", "Grep", "TodoWrite"],
        disallowed_tools=["WebFetch", "WebSearch"],
        max_turns=cfg.FEATURE_MAX_TURNS,
        system_append=_FEATURE_SYSTEM_APPEND,
        resume=resume_id,
        model=cfg.IMPL_MODEL,
    )
    if resume_id and prior_diff:
        prompt = render_feature_retry_prompt(feature, prior_diff)
    else:
        prompt = render_feature_prompt(
            spec,
            feature,
            workdir=workdir,
            scenario=scenario_text,
            prior_diff=prior_diff,
            ledger=ledger,
            contract=contract,
            link_routes=link_routes,
        )

    def _validate() -> str:
        return _check_feature_authored(workdir, feature)

    _, result = await run_agent_stage(
        spec_id=spec.id,
        stage_name=stage_name,
        options=options,
        initial_prompt=prompt,
        validate=_validate,
        sink=sink,
        max_fixups=cfg.FEATURE_MAX_FIXUPS,
        wallclock_seconds=cfg.FEATURE_WALLCLOCK_SECONDS,
        workdir=workdir,
        meta=meta,
        classify_error=lambda exc: classify_stage_error(exc, prefix="feature"),
        wallclock_reason=SpawnReason.FEATURE_WALLCLOCK,
    )
    return result_session_id(result)


def _check_feature_authored(workdir: Path, feature: PlanFeature) -> str:
    """In-session structural check: confirm the agent wrote its solution writeup,
    raising VerifierFailure so a missing file is fixed in-session, not via retry."""
    solution = workdir / "solutions" / f"{feature.name}.md"
    if not solution.exists() or not solution.read_text(encoding="utf-8").strip():
        raise VerifierFailure(
            f"you did not write the solution writeup at solutions/{feature.name}.md "
            f"— a human-readable explanation of the vuln and how to exploit it."
        )
    return "feature authored"
