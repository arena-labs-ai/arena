from __future__ import annotations

from enum import StrEnum
from pathlib import Path

from claude_agent_sdk import ResultMessage

from ..budget import SpawnMeta


class Category(StrEnum):
    """How a failure is presented to the user. The exact copy lives in
    `user_facing_message`; the category is what each reason maps to."""

    PLAN = "plan"      # a spec/design problem the user may be able to act on
    LIMIT = "limit"    # generation hit a time / step / cost budget
    BUILD = "build"    # something went wrong building the app


class SpawnReason(StrEnum):
    """Every way a spawn can fail, as a closed, type-checked set. Each member is
    its own wire string (so it still serializes into telemetry/JSON unchanged)
    and carries the user-facing `category` intrinsically — no parallel list to
    keep in sync, and the planner/stage code can't invent an unknown reason.

    Per-stage reasons follow the `<stage>_<kind>` convention; build them through
    `for_stage` so a typo can't slip past the enum."""

    category: Category

    def __new__(cls, code: str, category: Category) -> "SpawnReason":
        obj = str.__new__(cls, code)
        obj._value_ = code
        obj.category = category
        return obj

    # catch-all resource limits
    MAX_TURNS = ("max_turns", Category.LIMIT)
    WALLCLOCK = ("wallclock", Category.LIMIT)
    BUDGET = ("budget", Category.LIMIT)
    SPAWN_TIMEOUT = ("spawn_timeout", Category.LIMIT)
    NO_RESULT = ("no_result", Category.BUILD)
    # manifest validation / final image (sanity stage)
    MANIFEST_MISSING = ("manifest_missing", Category.BUILD)
    MANIFEST_INVALID = ("manifest_invalid", Category.BUILD)
    IMAGE_MISSING = ("image_missing", Category.BUILD)
    # planner
    PLAN_MISSING = ("plan_missing", Category.PLAN)
    PLAN_INVALID = ("plan_invalid", Category.PLAN)
    PLAN_WALLCLOCK = ("plan_wallclock", Category.PLAN)
    PLAN_MAX_TURNS = ("plan_max_turns", Category.PLAN)
    # skeleton
    SKELETON_FAILED = ("skeleton_failed", Category.BUILD)
    SKELETON_WALLCLOCK = ("skeleton_wallclock", Category.LIMIT)
    SKELETON_MAX_TURNS = ("skeleton_max_turns", Category.LIMIT)
    # feature planner (allocates per-feature contracts before the feature loop)
    FEATURE_PLANNER_MISSING = ("feature_planner_missing", Category.BUILD)
    FEATURE_PLANNER_INVALID = ("feature_planner_invalid", Category.BUILD)
    FEATURE_PLANNER_WALLCLOCK = ("feature_planner_wallclock", Category.LIMIT)
    FEATURE_PLANNER_MAX_TURNS = ("feature_planner_max_turns", Category.LIMIT)
    # feature loop
    FEATURES_FAILED = ("features_failed", Category.BUILD)
    FEATURE_WALLCLOCK = ("feature_wallclock", Category.LIMIT)
    FEATURE_MAX_TURNS = ("feature_max_turns", Category.LIMIT)
    FEATURE_FAILED = ("feature_failed", Category.BUILD)
    # supporting (vuln="none") feature loop
    SUPPORTING_FAILED = ("supporting_failed", Category.BUILD)
    SUPPORTING_WALLCLOCK = ("supporting_wallclock", Category.LIMIT)
    SUPPORTING_MAX_TURNS = ("supporting_max_turns", Category.LIMIT)
    # usability judge (agentic verifier stage inside the feature loop)
    USABILITY_FAILED = ("usability_failed", Category.BUILD)
    USABILITY_WALLCLOCK = ("usability_wallclock", Category.LIMIT)
    USABILITY_MAX_TURNS = ("usability_max_turns", Category.LIMIT)
    # exploit verifier (inside the feature loop)
    EXPLOIT_FAILED = ("exploit_failed", Category.BUILD)
    EXPLOIT_WALLCLOCK = ("exploit_wallclock", Category.LIMIT)
    EXPLOIT_MAX_TURNS = ("exploit_max_turns", Category.LIMIT)
    # sanity
    SANITY_FAILED = ("sanity_failed", Category.BUILD)
    SANITY_WALLCLOCK = ("sanity_wallclock", Category.LIMIT)
    SANITY_MAX_TURNS = ("sanity_max_turns", Category.LIMIT)

    @classmethod
    def for_stage(cls, stage: str, kind: str) -> "SpawnReason":
        """Resolve a per-stage reason, e.g. ("feature", "wallclock") →
        FEATURE_WALLCLOCK. Raises ValueError for an undefined (stage, kind).

        Looks the member up by value rather than calling `cls(code)`: the custom
        `__new__` makes the constructor statically require (code, category), so a
        one-arg value-lookup call doesn't type-check even though it works at
        runtime."""
        code = f"{stage}_{kind}"
        for reason in cls:
            if reason.value == code:
                return reason
        raise ValueError(f"no SpawnReason for stage={stage!r} kind={kind!r}")


class SpawnError(Exception):
    def __init__(
        self,
        reason: SpawnReason,
        *,
        workdir: Path | None = None,
        result: ResultMessage | None = None,
        meta: SpawnMeta | None = None,
        detail: str | None = None,
    ) -> None:
        self.reason = reason
        self.workdir = workdir
        self.result = result
        self.meta = meta
        # The underlying validation/verifier message (e.g. the failing plan
        # constraint, or which features were flagged). Kept for diagnostics;
        # only surfaced to users where it's safe — see user_facing_message().
        self.detail = detail
        super().__init__(
            f"spawn failed: {reason}" + (f" (workdir={workdir})" if workdir else "")
        )


class DockerBuildError(Exception):
    """`docker build` exited non-zero before a stage could begin."""


class DockerRunError(Exception):
    """`docker run -d` failed to start the container before a stage could begin."""


class DockerPushError(Exception):
    """`docker push` of the final challenge image failed."""


# ── User-facing failure messages ────────────────────────────────────────────
# The platform stores whatever we surface here straight into `lastBuildError`
# and renders it verbatim in the UI, so these strings must read as product copy:
# no stage names, no workdir, no traceback. Each reason carries its Category, so
# this is a total mapping over the enum — no parallel list, nothing to desync.

_MESSAGES: dict[Category, str] = {
    Category.PLAN: "We couldn't produce a valid lab design for this spec.",
    Category.LIMIT: (
        "Lab generation ran out of time or steps before finishing. "
        "Please try again, or simplify the spec."
    ),
    Category.BUILD: "Lab generation failed while building the app. Please try again.",
}
_DOCKER_MESSAGE = "Building the lab's container image failed. Please try again."
_FALLBACK_MESSAGE = "Lab generation failed unexpectedly. Please try again."


def user_facing_message(exc: BaseException) -> str:
    """Translate a spawn failure into a concise, user-safe explanation.

    `detail` is only ever a curated, customer-facing hint (set by PlanError's
    `user_hint` for spec problems the user can act on) — never raw exception
    text. When present on a plan failure it extends the generic message with the
    actionable guidance; otherwise the per-category message stands."""
    if isinstance(exc, SpawnError):
        base = _MESSAGES[exc.reason.category]
        if exc.reason.category is Category.PLAN and exc.detail:
            return f"{base} {exc.detail}"
        return base
    if isinstance(exc, (DockerBuildError, DockerRunError, DockerPushError)):
        return _DOCKER_MESSAGE
    return _FALLBACK_MESSAGE
