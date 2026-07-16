"""The feature-planner stage: after the skeleton, turn the plan + the skeleton's
frozen build ledger into one `FeatureContract` per feature (boundary + dependency
DAG + a full pre-written implementation plan), written to feature_contracts.json.

This is the synchronization point that lets feature authors run in parallel: every
route/table/nav/fragment namespace is allocated here, up front and disjoint, so no
two parallel authors collide. It also pre-writes each feature's implementation plan
so the authors execute rather than re-plan.
"""

from pathlib import Path

from .. import config as cfg
from ..agent import AgentError
from ..budget import SpawnMeta
from ..build_ledger import BUILD_LEDGER_FILENAME, BuildLedger
from ..feature_contract import FEATURE_CONTRACTS_FILENAME, FeatureContracts
from ..plan import Plan
from ..progress import ProgressSink
from ..prompts import (
    _FEATURE_PLANNER_SYSTEM_APPEND,
    render_feature_planner_prompt,
    stack_skills_for,
)
from ..spec import Spec
from .errors import SpawnReason
from .stage import run_agent_stage, stage_options


async def run_feature_planner(
    spec: Spec,
    plan: Plan,
    workdir: Path,
    sink: ProgressSink,
    meta: SpawnMeta,
) -> FeatureContracts:
    """Produce feature_contracts.json: one validated contract per plan feature."""
    ledger = BuildLedger.load_or_empty(workdir / BUILD_LEDGER_FILENAME)
    options = stage_options(
        workdir=workdir,
        spec=spec,
        stage_skill="plan-features",
        # The stack skill tells the planner the per-feature fragment layout so it
        # can allocate each feature's fragment_paths correctly.
        extra_skills=stack_skills_for(spec),
        allowed_tools=["Read", "Write", "Glob", "Grep"],
        disallowed_tools=["Bash", "WebFetch", "WebSearch"],
        max_turns=cfg.FEATURE_PLANNER_MAX_TURNS,
        system_append=_FEATURE_PLANNER_SYSTEM_APPEND,
        model=cfg.FEATURE_PLANNER_MODEL,
    )
    contracts_path = workdir / FEATURE_CONTRACTS_FILENAME

    def _validate() -> FeatureContracts:
        return FeatureContracts.load(contracts_path, plan=plan)

    contracts, _ = await run_agent_stage(
        spec_id=spec.id,
        stage_name="feature_planner",
        options=options,
        initial_prompt=render_feature_planner_prompt(
            spec, plan, workdir=workdir, ledger=ledger
        ),
        validate=_validate,
        sink=sink,
        max_fixups=cfg.FEATURE_PLANNER_MAX_FIXUPS,
        wallclock_seconds=cfg.FEATURE_PLANNER_WALLCLOCK_SECONDS,
        workdir=workdir,
        meta=meta,
        classify_error=_classify_feature_planner_error,
        wallclock_reason=SpawnReason.FEATURE_PLANNER_WALLCLOCK,
    )
    return contracts


def _classify_feature_planner_error(exc: AgentError) -> SpawnReason:
    if exc.reason == "error_max_turns":
        return SpawnReason.FEATURE_PLANNER_MAX_TURNS
    if exc.reason == "no_result":
        return SpawnReason.FEATURE_PLANNER_MISSING
    return SpawnReason.FEATURE_PLANNER_INVALID
