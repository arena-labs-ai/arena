from pathlib import Path

from .. import config as cfg
from .. import verify as verifier
from ..agent import VerifierFailure
from ..budget import SpawnMeta
from ..plan import Plan
from ..progress import ProgressSink
from ..prompts import (
    _SKELETON_SYSTEM_APPEND,
    render_skeleton_prompt,
    stack_skills_for,
    theme_skill_name,
)
from ..spec import Spec
from .errors import SpawnReason
from .stage import classify_stage_error, run_agent_stage, stage_options


async def run_skeleton(
    spec: Spec,
    plan: Plan,
    workdir: Path,
    sink: ProgressSink,
    meta: SpawnMeta,
    *,
    image_tag: str,
) -> None:
    options = stage_options(
        workdir=workdir,
        spec=spec,
        stage_skill="scaffold-vuln-app",
        extra_skills=["stock-images", theme_skill_name(spec), *stack_skills_for(spec)],
        allowed_tools=["Read", "Write", "Edit", "Bash", "Glob", "Grep"],
        disallowed_tools=["WebFetch", "WebSearch"],
        max_turns=cfg.SKELETON_MAX_TURNS,
        system_append=_SKELETON_SYSTEM_APPEND,
        model=cfg.IMPL_MODEL,
    )

    def _validate() -> str:
        result = verifier.verify_skeleton(workdir, spec, image_tag)
        if not result.ok:
            raise VerifierFailure(result.diff)
        return result.diff

    await run_agent_stage(
        spec_id=spec.id,
        stage_name="skeleton",
        options=options,
        initial_prompt=render_skeleton_prompt(spec, plan, workdir=workdir),
        validate=_validate,
        sink=sink,
        max_fixups=cfg.SKELETON_MAX_FIXUPS,
        wallclock_seconds=cfg.SKELETON_WALLCLOCK_SECONDS,
        workdir=workdir,
        meta=meta,
        classify_error=lambda exc: classify_stage_error(exc, prefix="skeleton"),
        wallclock_reason=SpawnReason.SKELETON_WALLCLOCK,
    )
