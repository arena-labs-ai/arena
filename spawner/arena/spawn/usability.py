"""The agentic usability stage: an agent browser-drives one freshly built
feature and writes a structured verdict the feature loop feeds back to the
writer. Co-locates the verdict model and the stage runner so the usability
logic lives in one place rather than split across spawn and verify."""

import asyncio
import json
import logging
from pathlib import Path

from pydantic import BaseModel, Field

from .. import config as cfg
from .. import verify as verifier
from ..budget import SpawnMeta
from ..plan import PlanFeature
from ..progress import ProgressSink
from ..prompts import _USABILITY_SYSTEM_APPEND, render_usability_prompt
from ..spec import Spec
from ..verify import Lab
from .errors import SpawnError, SpawnReason
from .stage import classify_stage_error, run_agent_stage, stage_options

logger = logging.getLogger(__name__)


class UsabilityVerdict(BaseModel):
    """The usability judge's verdict on one feature, written to
    `$ARENA_WORKDIR/usability/<feature.name>.json` and read back by the loop."""

    ok: bool
    """True iff the feature is reachable from the UI, its primary flow works,
    and it behaves coherently like a real feature."""

    summary: str = ""

    issues: list[str] = Field(default_factory=list)
    """Specific, fixable problems for the feature agent; empty when `ok`."""

    out_of_scope: list[str] = Field(default_factory=list)
    """What this single-feature judge did NOT verify (logged-out state,
    cross-feature nav, sibling pages, …). Surfaced to the sanity coherence
    judge so it knows what is still unverified and targets it."""

    @classmethod
    def load(cls, path: Path) -> "UsabilityVerdict":
        raw = json.loads(Path(path).read_text(encoding="utf-8"))
        return cls.model_validate(raw)

    def as_feedback(self) -> str:
        """Render the verdict as feature-agent-readable feedback."""
        lines = [
            "usability check failed: the feature is not yet a coherent, "
            "reachable product feature."
        ]
        if self.summary:
            lines.append(f"\n{self.summary.strip()}")
        if self.issues:
            lines.append("\nFix these specific issues:")
            lines.extend(f"  - {issue.strip()}" for issue in self.issues)
        return "\n".join(lines)


def gather_out_of_scope(workdir: Path) -> list[str]:
    """Collect the `out_of_scope` notes from every per-feature usability verdict
    in `$ARENA_WORKDIR/usability/`. The sanity coherence sweep reads these to know
    what each single-feature judge could not verify, deduped and order-preserved."""
    notes: list[str] = []
    seen: set[str] = set()
    usability_dir = workdir / "usability"
    if not usability_dir.is_dir():
        return notes
    for path in sorted(usability_dir.glob("*.json")):
        try:
            verdict = UsabilityVerdict.load(path)
        except (json.JSONDecodeError, OSError, ValueError):
            continue
        for note in verdict.out_of_scope:
            cleaned = note.strip()
            if cleaned and cleaned not in seen:
                seen.add(cleaned)
                notes.append(cleaned)
    return notes


async def run_usability_stage(
    spec: Spec,
    feature: PlanFeature,
    workdir: Path,
    sink: ProgressSink,
    meta: SpawnMeta,
    *,
    lab_url: str,
    cookie_jar: str | None = None,
    session_name: str | None = None,
) -> UsabilityVerdict | None:
    """Run the agentic usability judge against the running lab. Returns its
    verdict; if the judge fails before writing one, returns a blocking verdict so
    the feature remains unverified instead of silently passing. When `cookie_jar`
    is a pre-authenticated curl jar, the judge injects it to skip the interactive
    login. `session_name` gives the judge an isolated agent-browser session so
    several judges can drive the same lab concurrently without colliding."""
    verdict_path = workdir / "usability" / f"{feature.name}.json"
    verdict_path.parent.mkdir(parents=True, exist_ok=True)
    verdict_path.unlink(missing_ok=True)

    extra_env = {"ARENA_LAB_URL": lab_url}
    if cookie_jar:
        extra_env["ARENA_COOKIE_JAR"] = cookie_jar
    if session_name:
        extra_env["AGENT_BROWSER_SESSION"] = session_name

    options = stage_options(
        workdir=workdir,
        spec=spec,
        stage_skill="verify-feature-usability",
        extra_skills=["verify-browser"],
        allowed_tools=["Read", "Write", "Bash", "Glob", "Grep"],
        disallowed_tools=["Edit", "WebFetch", "WebSearch"],
        max_turns=cfg.USABILITY_MAX_TURNS,
        system_append=_USABILITY_SYSTEM_APPEND,
        extra_env=extra_env,
        model=cfg.USABILITY_MODEL,
    )

    def _validate() -> UsabilityVerdict:
        return UsabilityVerdict.load(verdict_path)

    try:
        verdict, _ = await run_agent_stage(
            spec_id=spec.id,
            stage_name=f"usability:{feature.vuln}",
            options=options,
            initial_prompt=render_usability_prompt(
                spec,
                feature,
                workdir=workdir,
                lab_url=lab_url,
            ),
            validate=_validate,
            sink=sink,
            max_fixups=cfg.FEATURE_MAX_FIXUPS,
            wallclock_seconds=cfg.USABILITY_WALLCLOCK_SECONDS,
            workdir=workdir,
            meta=meta,
            classify_error=lambda exc: classify_stage_error(exc, prefix="usability"),
            wallclock_reason=SpawnReason.USABILITY_WALLCLOCK,
        )
        # The judge is instructed to leave a screenshot breadcrumb that the lab
        # page shows beside this feature's solution writeup. Warn (don't fail)
        # when it's missing so a low capture rate is visible in the run logs.
        screenshot = verdict_path.with_suffix(".png")
        if not screenshot.exists() or screenshot.stat().st_size == 0:
            logger.warning(
                "usability judge for %r left no screenshot at %s; the lab page "
                "will render this feature's solution without an image",
                feature.name,
                screenshot,
            )
        return verdict
    except SpawnError as exc:
        logger.warning("usability judge produced no verdict (%s)", exc.reason)
        return UsabilityVerdict(
            ok=False,
            summary=f"usability judge produced no verdict ({exc.reason})",
            issues=[
                "The usability judge failed or timed out before writing a verdict; "
                "the feature remains unverified.",
            ],
        )


async def judge_usability(
    spec: Spec,
    feature: PlanFeature,
    workdir: Path,
    sink: ProgressSink,
    meta: SpawnMeta,
    *,
    lab: Lab,
    session_name: str | None = None,
    cookie_jars: dict[str, str | None] | None = None,
) -> UsabilityVerdict | None:
    """Run the usability judge against an already-running `lab`, or return None
    when there's no browser or no UI to drive. Pre-authenticates as the feature's
    role so the judge can skip the interactive login, and gives the judge an
    isolated browser session (`session_name`) so judges for different features can
    run concurrently. When `cookie_jars` is provided (auth-strength labs), the
    jar the hard gate already minted for this role is reused instead of logging in
    again. The caller owns the container lifecycle."""
    if not verifier.browser_available() or spec.deployment_model == "api_only":
        return None
    # The caller (pipeline) only judges against a lab it already confirmed is up
    # (`lab.base is None` short-circuits there), so base is set by here.
    assert lab.base is not None
    lab_url = lab.base
    if cookie_jars is not None:
        cookie_jar = cookie_jars.get(feature.verification_auth_role)
    else:
        cookie_jar = await asyncio.to_thread(
            verifier.prelogin_cookie_jar, lab_url, spec, feature.verification_auth_role
        )
    return await run_usability_stage(
        spec,
        feature,
        workdir,
        sink,
        meta,
        lab_url=lab_url,
        cookie_jar=cookie_jar,
        session_name=session_name,
    )
