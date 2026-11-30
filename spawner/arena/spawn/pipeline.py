"""The top-level spawn orchestrator: plan → skeleton → author-all-features →
validate-all-features (deferred) → sanity, each stage an isolated agent run
sharing the envelope in `stage.py`.

Validation is **deferred**: every feature is authored first, then the whole app
is built once per round and each feature is validated against the *complete*
app — so no feature is judged against a half-built lab (e.g. failed for a link
to a sibling feature that didn't exist yet). Any feature — the vuln feature
included — can retire as degraded; the run ships when at least
`MIN_VULN_PASS_RATIO` of vuln features and `MIN_SUPPORTING_PASS_RATIO` of
supporting features pass (the two gate independently — a lab is defined by its
vulns). Features that come back with feedback are re-authored — warm (resuming
their own session) or cold (after an author timeout) — and the round repeats
until clean or out of retries.

The stage runners and `pipeline_span` are imported into this module so `spawn()`
resolves them here — which is also where tests monkeypatch them.
"""

import asyncio
import logging
import math
import subprocess
from pathlib import Path

from .. import config as cfg
from .. import verify as verifier
from ..budget import SpawnMeta
from ..build_ledger import BuildLedger
from ..feature_contract import FeatureContract, FeatureContracts
from ..manifest import Manifest
from ..observability import (
    SpanLike,
    phase_span,
    pipeline_span,
    set_span_attribute,
)
from ..plan import Plan, PlanFeature
from ..progress import LoggingSink, ProgressSink
from ..spec import Spec
from ..scenarios import load_scenario
from .errors import SpawnError, SpawnReason
from .exploit_check import verify_exploit
from .feature import author_feature
from .feature_planner import run_feature_planner
from .image import new_image_tag
from .planner import run_planner
from .runroot import prepare_run_root, prune_run_support_trees
from .sanity import run_sanity
from .deps import apply_dependencies
from .scaffold import ScaffoldError, copy_stack_template
from .skeleton import run_skeleton
from .supporting import author_supporting_feature
from .usability import judge_usability

logger = logging.getLogger("ares.spawn")

# Only wallclock SpawnErrors degrade + cold-retry; anything else aborts the spawn.
_RETRYABLE_AUTHOR_REASONS = frozenset(
    {SpawnReason.FEATURE_WALLCLOCK, SpawnReason.SUPPORTING_WALLCLOCK}
)


async def spawn(
    spec: Spec,
    sink: ProgressSink | None = None,
    *,
    arena_root: Path | None = None,
    wallclock_seconds: int | None = None,
) -> Manifest:
    if sink is None:
        sink = LoggingSink()
    arena_root = arena_root or Path(__file__).resolve().parent.parent.parent
    run_root, workdir = prepare_run_root(arena_root, spec)

    meta = SpawnMeta()
    image_tag = new_image_tag(spec)

    try:
        with pipeline_span(spec, workdir=workdir, image_tag=image_tag) as span:
            try:
                with phase_span("arena.planner", spec_id=spec.id):
                    plan = await run_planner(spec, workdir, sink, meta)
                # Copy the stack's template trees + select the Dockerfile
                # deterministically, so the skeleton agent only fills config.
                try:
                    copy_stack_template(spec, workdir, run_root / cfg.RUN_TEMPLATES)
                except ScaffoldError as exc:
                    raise SpawnError(
                        SpawnReason.SKELETON_FAILED, workdir=workdir, meta=meta
                    ) from exc
                with phase_span("arena.skeleton", spec_id=spec.id):
                    await run_skeleton(
                        spec,
                        plan,
                        workdir,
                        sink,
                        meta,
                        image_tag=image_tag,
                    )

                # The feature planner freezes the shared state (the skeleton's
                # ledger) and allocates each feature's boundary + a full
                # implementation plan, so the authors can run in parallel waves.
                with phase_span("arena.feature_planner", spec_id=spec.id):
                    contracts = await run_feature_planner(
                        spec, plan, workdir, sink, meta
                    )
                # Install backend packages the planner declared (e.g. a GraphQL
                # server lib) into the manifest now — feature authors only write
                # their own fragments and can't touch package.json/requirements.txt.
                apply_dependencies(workdir, spec, contracts)

                degraded_features = await _author_and_validate_features(
                    spec,
                    plan,
                    contracts,
                    workdir,
                    sink,
                    meta,
                    image_tag=image_tag,
                )

                with phase_span("arena.sanity", spec_id=spec.id):
                    manifest = await _run_sanity_with_reruns(
                        spec,
                        plan,
                        workdir,
                        sink,
                        meta,
                        image_tag=image_tag,
                    )
            except SpawnError as exc:
                exc.meta = meta
                _set_pipeline_span_attributes(span, meta=meta, outcome=exc.reason)
                _best_effort_cleanup()
                raise

            totals = meta.as_dict()
            manifest.sdk_metadata = totals
            # Unreconciled: over-reporting a degraded feature is safe, claiming a
            # clean lab for one that couldn't be verified isn't.
            manifest.degraded_features = degraded_features
            manifest.public_endpoints = _visible_endpoints(
                plan, manifest.public_endpoints, contracts, workdir
            )
            _set_pipeline_span_attributes(span, meta=meta, outcome="ok")
            return manifest
    finally:
        prune_run_support_trees(run_root)


async def _author_and_validate_features(
    spec: Spec,
    plan: Plan,
    contracts: FeatureContracts,
    workdir: Path,
    sink: ProgressSink,
    meta: SpawnMeta,
    *,
    image_tag: str,
) -> list[str]:
    """Deferred validation, parallel authoring: author every feature first — in
    dependency-ordered **waves**, concurrently within a wave — then build the whole
    app **once** per round and validate each feature against that complete app, so
    no feature is judged against a half-built lab. Any feature — the vuln feature
    included — can retire as degraded; the run ships when at least
    `MIN_VULN_PASS_RATIO` of vuln features and `MIN_SUPPORTING_PASS_RATIO` of
    supporting features pass (the two gate independently — a lab is defined by its
    vulns). Features that come back with feedback are re-authored — warm (resuming
    their own session) or cold (after an author timeout) — then the round repeats
    (rebuild → revalidate only the re-authored features) until each feature's retry
    budget is exhausted. If any fix happened, one final exploit-only pass re-checks
    every live vuln feature against the final code, since a fix to one feature can
    break another; a regression it finds goes back through the fix rounds above (or,
    once the global fix cap is spent, retires the feature).

    Parallelism is safe because the feature planner allocated every route prefix,
    table, nav slot, and fragment path up front and disjoint (each author writes
    only its own files; the app auto-discovers them), and the build ledger is
    frozen — the skeleton seeded it and authors read it read-only, so there is no
    write race."""
    features = plan.features
    if not features:
        return []

    by_name = {f.name: f for f in features}
    contract_by_name = contracts.by_feature()
    # name → route_prefix, so a feature that links into a sibling's page gets that
    # sibling's exact route (parallel authors can't see each other's realized routes).
    route_by_feature = {c.feature: c.route_prefix for c in contracts.contracts}
    scenarios: dict[str, str] = {}
    sessions: dict[str, str | None] = {}

    with phase_span("arena.feature_loop", spec_id=spec.id):
        # Resolve each vuln feature's scenario text up front (sync).
        for feature in features:
            if feature.vuln != "none":
                scenario_text, _ = load_scenario(feature)
                scenarios[feature.name] = scenario_text

        # ── Phase A: author features in dependency waves; parallel within a wave ──
        # The feature planner allocated every route prefix, table, nav slot, and
        # fragment path up front and disjoint, so authors in one wave never collide.
        # The build ledger is the realized-state record: the skeleton seeded
        # build_ledger.json and each author appends its contributions to its OWN
        # fragment under build_ledger.d/ — disjoint files, so concurrent writes
        # within a wave don't race. We reload the MERGED ledger (base + fragments)
        # before each wave so wave N sees what waves <N actually built.
        sem = asyncio.Semaphore(cfg.FEATURE_MAX_PARALLEL)

        async def _author(
            feature: PlanFeature,
            contract: FeatureContract | None,
            ledger: BuildLedger,
            *,
            attempt_label: str,
            resume: str | None = None,
            prior_diff: str | None = None,
        ) -> str | None:
            if feature.vuln == "none":
                return await author_supporting_feature(
                    spec,
                    plan,
                    feature,
                    workdir,
                    sink,
                    meta,
                    stage_name=f"supporting:{feature.name}:{attempt_label}",
                    prior_diff=prior_diff,
                    resume=resume,
                    ledger=ledger,
                    contract=contract,
                    link_routes=route_by_feature,
                )
            return await author_feature(
                spec,
                feature,
                scenarios[feature.name],
                workdir,
                sink,
                meta,
                stage_name=f"feature:{feature.vuln}:{attempt_label}",
                prior_diff=prior_diff,
                resume=resume,
                ledger=ledger,
                contract=contract,
                link_routes=route_by_feature,
            )

        async def _author_one(feature: PlanFeature, ledger: BuildLedger) -> str | None:
            async with sem:
                # A span per feature name groups its author (and the agent-stage
                # span beneath) under one node in the trace. Each wave task carries
                # its own OTel context, so concurrent feature spans nest as siblings
                # under arena.writer rather than colliding.
                with phase_span(
                    f"arena.feature.{feature.name}",
                    spec_id=spec.id,
                    **{"arena.feature.vuln": feature.vuln},
                ):
                    return await _author(
                        feature,
                        contract_by_name.get(feature.name),
                        ledger,
                        attempt_label="author",
                    )

        errored_features: dict[str, str | None] = {}
        with phase_span(
            "arena.writer", spec_id=spec.id, **{"arena.writer.phase": "author"}
        ):
            for wave in contracts.waves():
                ledger = BuildLedger.load_merged(workdir)  # base + completed waves
                wave_features = [by_name[name] for name in wave]
                # A dependent of an errored producer isn't built yet (the producer's
                # tables/routes don't exist) — deferred, transitively, via errored_features.
                to_author: list[PlanFeature] = []
                deferred: list[PlanFeature] = []
                for feature in wave_features:
                    target = (
                        deferred
                        if _deps_errored(
                            contract_by_name.get(feature.name), errored_features
                        )
                        else to_author
                    )
                    target.append(feature)
                for feature in deferred:
                    errored_features[feature.name] = None
                    sessions[feature.name] = None
                # return_exceptions=True so every author in the wave runs to
                # completion (no orphaned in-flight agents): a SpawnError is held
                # for a cold re-author, any other BaseException still aborts.
                outcomes = await asyncio.gather(
                    *(_author_one(feature, ledger) for feature in to_author),
                    return_exceptions=True,
                )
                for feature, outcome in zip(to_author, outcomes):
                    if (
                        isinstance(outcome, SpawnError)
                        and outcome.reason in _RETRYABLE_AUTHOR_REASONS
                    ):
                        logger.warning(
                            "feature %s timed out, deferring to retry (%s)",
                            feature.name,
                            outcome.reason,
                        )
                        errored_features[feature.name] = None
                        sessions[feature.name] = None
                        _discard_fragments(contracts, feature.name, workdir)
                    elif isinstance(outcome, BaseException):
                        raise outcome
                    else:
                        sessions[feature.name] = outcome

        # ── Phase B/C: build the whole app, validate all, fix the flagged ones ──
        # All waves are done, so the merged ledger now holds every feature's
        # realized state; pass it read-only into fix rounds so a cold retry (resume
        # skipped) still gets the full "what already exists" context.
        ledger = BuildLedger.load_merged(workdir)
        dirty = {f.name for f in features}
        retry_limits = {f.name: _retry_limit(f) for f in features}
        fix_counts = {name: 0 for name in retry_limits}
        max_rounds = max(retry_limits.values())
        live_vulns = {f.name for f in features if f.vuln != "none"}
        # Never below the largest per-feature budget, so one feature can always
        # exhaust its own retries (a single vuln would otherwise be capped short).
        global_fix_cap = max(
            math.ceil(len(features) * cfg.GLOBAL_RETRY_RATIO),
            max(retry_limits.values(), default=0),
        )
        # Each feature spends its own budget: a feature that exhausts its retries
        # retires into `degraded_features` instead of aborting the loop, so it can't rob a
        # feature with a higher limit of a retry it still has coming.
        degraded_features: dict[str, str | None] = {}
        exploit_only = False
        full_exploit_pass_done = False
        # Room for the normal rounds, the one full exploit pass, and a regression it
        # finds spending its own remaining retries.
        for round_ in range(2 * max_rounds + 2):
            # The validator span is the parent of the concurrent usability/exploit
            # stages `_validate_round` gathers — contextvar propagation carries it
            # into those tasks.
            with phase_span(
                "arena.validator",
                spec_id=spec.id,
                **{
                    "arena.validator.round": round_,
                    "arena.validator.exploit_only": exploit_only,
                },
            ):
                features_failing_validation = await _validate_round(
                    spec,
                    plan,
                    workdir,
                    sink,
                    meta,
                    image_tag=image_tag,
                    dirty=dirty | errored_features.keys(),
                    skip=frozenset(degraded_features) | errored_features.keys(),
                    exploit_only=exploit_only,
                )
            full_exploit_pass_done |= exploit_only
            feedback: dict[str, str | None] = {
                **errored_features,
                **features_failing_validation,
            }
            # Retire any feature that just ran out of budget; the rest stay fixable.
            for name, diff in feedback.items():
                if fix_counts[name] >= retry_limits[name]:
                    degraded_features[name] = diff
            fixable = {n: d for n, d in feedback.items() if n not in degraded_features}
            if not fixable:
                live_vulns -= degraded_features.keys()
                if (
                    full_exploit_pass_done
                    or not any(fix_counts.values())
                    or not live_vulns
                ):
                    break  # everyone left has either passed or exhausted its budget
                # A fix to one feature can break another: re-prove every live vuln once.
                dirty = set(live_vulns)
                exploit_only = True
                continue

            exploit_only = False
            dirty = set()
            errored_features = {}
            with phase_span(
                "arena.writer", spec_id=spec.id, **{"arena.writer.phase": f"fix{round_}"}
            ):
                for name in fixable:
                    prior_diff = fixable[name]
                    try:
                        session_id = await _author(
                            by_name[name],
                            contract_by_name.get(name),
                            ledger,
                            attempt_label=f"fix{round_}",
                            resume=sessions.get(name),
                            prior_diff=prior_diff,
                        )
                    except SpawnError as exc:
                        if exc.reason not in _RETRYABLE_AUTHOR_REASONS:
                            raise
                        logger.warning(
                            "feature %s timed out, deferring to retry (%s)",
                            name,
                            exc.reason,
                        )
                        sessions[name] = None
                        errored_features[name] = prior_diff
                        _discard_fragments(contracts, name, workdir)
                    else:
                        sessions[name] = session_id
                        dirty.add(name)
                    fix_counts[name] += 1  # a timeout still spends one retry
                    # per-fix, not per-round: a wide round would overshoot the cap.
                    if sum(fix_counts.values()) >= global_fix_cap:
                        break

            # out of global budget: the fixable set is unconfirmed, so it fails.
            if sum(fix_counts.values()) >= global_fix_cap:
                degraded_features.update(fixable)
                break
        else:
            # Defensive net: a continuously-fixable feature retires via fix_counts
            # first, so this only bites if the last round's fixes went unvalidated.
            degraded_features.update(fixable)

        live_vulns -= degraded_features.keys()
        if live_vulns and any(fix_counts.values()) and not full_exploit_pass_done:
            # The fix budget ran out before the final pass: run it anyway, but a
            # regression can only retire the feature now.
            with phase_span(
                "arena.validator",
                spec_id=spec.id,
                **{
                    "arena.validator.round": round_ + 1,
                    "arena.validator.exploit_only": True,
                },
            ):
                degraded_features.update(
                    await _validate_round(
                        spec,
                        plan,
                        workdir,
                        sink,
                        meta,
                        image_tag=image_tag,
                        dirty=set(live_vulns),
                        skip=frozenset(degraded_features),
                        exploit_only=True,
                    )
                )

        def _pass_ratio(group: list[PlanFeature]) -> float:
            if not group:
                return 1.0  # vacuously passes; no div-by-zero
            return sum(
                feature.name not in degraded_features for feature in group
            ) / len(group)

        vuln_ratio = _pass_ratio(
            [feature for feature in features if feature.vuln != "none"]
        )
        supporting_ratio = _pass_ratio(
            [feature for feature in features if feature.vuln == "none"]
        )
        if (
            vuln_ratio < cfg.MIN_VULN_PASS_RATIO
            or supporting_ratio < cfg.MIN_SUPPORTING_PASS_RATIO
        ):
            raise SpawnError(
                SpawnReason.FEATURES_FAILED,
                workdir=workdir,
                meta=meta,
                detail=", ".join(sorted(degraded_features)),
            )
        return sorted(
            degraded_features
        )  # degraded features tolerated under the pass ratios


async def _validate_round(
    spec: Spec,
    plan: Plan,
    workdir: Path,
    sink: ProgressSink,
    meta: SpawnMeta,
    *,
    image_tag: str,
    dirty: set[str],
    skip: frozenset[str] = frozenset(),
    exploit_only: bool = False,
) -> dict[str, str]:
    """Build the whole app once and validate features against it. Returns
    `{feature.name: feedback}` for features that failed — empty when all pass. A
    build failure is attributed to the whole `dirty` set (the in-flight features,
    including errored ones awaiting a cold re-author) so they carry the build
    context into their next round; the container is always torn down.

    Both checks are gated on `dirty` minus `skip`: only changed, built features are
    re-judged (round 0 passes all features as dirty, so it judges everything), so an
    unchanged feature keeps the verdict it last passed with. The exploit verifier
    runs on the dirty vuln features not already flagged by usability.
    `exploit_only` skips usability judging — the final full exploit pass.

    `skip` holds features that have exhausted their retry budget (`degraded_features`)
    or errored during authoring and aren't built yet (`errored_features`). They're
    excluded from the usability judge and exploit re-verification so a dropped or
    not-yet-built feature isn't judged against an app where it doesn't exist — but a
    build failure still blames them via `dirty`, so the build error isn't dropped.

    Both the usability judges and the exploit verifiers run **concurrently** —
    each in its own agent-browser session, capped by the parallel knobs — against
    the one shared container. The exploit verifier reproduces the vuln live
    against the running app, and the caller owns the container lifecycle."""
    if cfg.USABILITY_MAX_PARALLEL < 1:
        raise SpawnError(
            SpawnReason.USABILITY_FAILED,
            workdir=workdir,
            meta=meta,
            detail="USABILITY_MAX_PARALLEL must be at least 1",
        )
    if cfg.EXPLOIT_MAX_PARALLEL < 1:
        raise SpawnError(
            SpawnReason.FEATURES_FAILED,
            workdir=workdir,
            meta=meta,
            detail="EXPLOIT_MAX_PARALLEL must be at least 1",
        )

    lab = verifier.build_and_run(workdir, spec, image_tag)
    if not lab.ok or lab.base is None or lab.cid is None:
        return {name: lab.diff for name in dirty}

    feedback: dict[str, str] = {}
    try:
        # Hard auth gate: a broken auth flow fails the round instead of falling back to the UI.
        cookie_jars: dict[str, str | None] | None = None
        if spec.identity.auth_strength is not None:
            jars: dict[str, str | None] = {}
            roles = _auth_roles_in_use(plan, skip)
            # Even when no live feature drives an authed role this round, the lab
            # still built an auth system — prove it once (as sanity does) so a broken
            # flow can't slip through unverified.
            for role in roles or [plan.primary_auth_role() or "user"]:
                outcome = await asyncio.to_thread(
                    verifier.attempt_prelogin, lab.base, spec, role
                )
                if not outcome.ok:
                    diff = _auth_gate_diff(spec, role, outcome.diff)
                    return {name: diff for name in dirty}
                jars[role] = outcome.jar
            cookie_jars = jars

        # Phase 1: usability judges in parallel (isolated browser sessions).
        sem = asyncio.Semaphore(cfg.USABILITY_MAX_PARALLEL)

        async def _judge(feature):
            async with sem:
                return await judge_usability(
                    spec,
                    feature,
                    workdir,
                    sink,
                    meta,
                    lab=lab,
                    session_name=f"arena-{feature.name}",
                    cookie_jars=cookie_jars,
                )

        to_judge = [
            feature
            for feature in plan.features
            if not exploit_only and feature.name in dirty and feature.name not in skip
        ]
        verdicts = await asyncio.gather(
            *(_judge(feature) for feature in to_judge),
            return_exceptions=True,
        )
        for feature, verdict in zip(to_judge, verdicts):
            if isinstance(verdict, BaseException):
                feedback[feature.name] = (
                    f"usability judge failed before producing a verdict:\n{verdict}"
                )
                continue
            if verdict is not None and not verdict.ok:
                feedback[feature.name] = verdict.as_feedback()

        # Phase 2: agentic exploit verifier on every dirty vuln feature not already
        # flagged by usability, concurrently against the shared lab (reusing each
        # feature's browser session). The verifier reproduces the vuln live, so a
        # skip is never a silent pass — see exploit_check.verify_exploit.
        exploit_targets = [
            f
            for f in plan.features
            if f.vuln != "none"
            and f.name in dirty
            and f.name not in feedback
            and f.name not in skip
        ]
        if exploit_targets:
            exploit_sem = asyncio.Semaphore(
                min(cfg.EXPLOIT_MAX_PARALLEL, cfg.USABILITY_MAX_PARALLEL)
            )

            async def _exploit(feature):
                async with exploit_sem:
                    return await verify_exploit(
                        spec,
                        feature,
                        workdir,
                        sink,
                        meta,
                        lab=lab,
                        session_name=f"arena-{feature.name}",
                        cookie_jars=cookie_jars,
                    )

            exploit_verdicts = await asyncio.gather(
                *(_exploit(f) for f in exploit_targets),
                return_exceptions=True,
            )
            for feature, verdict in zip(exploit_targets, exploit_verdicts):
                if isinstance(verdict, BaseException):
                    feedback[feature.name] = (
                        f"exploit verifier failed before a verdict:\n{verdict}"
                    )
                elif verdict is not None and not verdict.passed:
                    feedback[feature.name] = verdict.as_feedback()
    finally:
        verifier.docker_rm(lab.cid)
    return feedback


def _auth_roles_in_use(plan: Plan, skip: frozenset[str]) -> list[str]:
    """The distinct authenticated roles the gate signs in as this round — the
    plan's authenticated roles, minus any whose only features already retired as
    failed. Order-preserved so the gate is deterministic."""
    live = {
        feature.verification_auth_role
        for feature in plan.features
        if feature.name not in skip
    }
    return [role for role in plan.authenticated_roles() if role in live]


def _auth_gate_diff(spec: Spec, role: str, detail: str) -> str:
    """Blocking feedback when the built auth flow can't complete a real sign-in."""
    return (
        f"authentication gate failed: the lab's {spec.identity.auth_strength} auth "
        f"flow could not complete a real sign-in as the {role!r} role, so the built "
        f"auth system does not work. Fix the auth flow the 'Authentication system to "
        f"build' block specifies (its endpoints, fields, and second factor) so a "
        f"real login succeeds end-to-end.\n{detail}"
    )


def _retry_limit(feature: PlanFeature) -> int:
    return (
        cfg.SUPPORTING_MAX_RETRIES
        if feature.vuln == "none"
        else cfg.FEATURE_MAX_RETRIES
    )


def _deps_errored(
    contract: FeatureContract | None, errored: dict[str, str | None]
) -> bool:
    """Whether any producer this feature depends on has errored (so authoring it
    now would judge it against a lab where the producer doesn't exist yet). A
    missing contract has no declared deps."""
    if contract is None:
        return False
    return any(dep in errored for dep in contract.depends_on)


def _discard_fragments(contracts: FeatureContracts, name: str, workdir: Path) -> None:
    """Delete a killed author's fragment files so its half-written debris can't
    reach the next build. `fragment_paths` are workdir-relative and already carry
    the `app/` prefix (like `_feature_present`). The build-ledger fragment is left
    alone — out of scope here."""
    contract = contracts.by_feature().get(name)
    if contract is None:
        return
    for path in contract.fragment_paths:
        (workdir / path).unlink(missing_ok=True)


def _feature_present(name: str, contracts: FeatureContracts, workdir: Path) -> bool:
    """True when every fragment of `name` is present and non-empty on disk — a
    route 404s iff its file is missing. `fragment_paths` are workdir-relative and
    already carry the `app/` prefix. A missing contract → treat as not present."""
    contract = contracts.by_feature().get(name)
    if contract is None:
        return False
    return all(
        (workdir / path).is_file() and (workdir / path).stat().st_size > 0
        for path in contract.fragment_paths
    )


def _visible_endpoints(
    plan: Plan, public_endpoints: list[str], contracts: FeatureContracts, workdir: Path
) -> list[str]:
    """Drop endpoints that would 404: a route exists iff its fragment is on disk
    (sanity may have healed one). Keep any wire a present feature also serves, and
    leave skeleton routes (owned by no feature) like `/` untouched."""
    absent_names = {
        feature.name
        for feature in plan.features
        if not _feature_present(feature.name, contracts, workdir)
    }
    absent_wire = {
        endpoint.wire()
        for feature in plan.features
        if feature.name in absent_names
        for endpoint in feature.endpoints
    }
    present_wire = {
        endpoint.wire()
        for feature in plan.features
        if feature.name not in absent_names
        for endpoint in feature.endpoints
    }
    drop = absent_wire - present_wire
    return [endpoint for endpoint in public_endpoints if endpoint not in drop]


async def _run_sanity_with_reruns(
    spec: Spec,
    plan: Plan,
    workdir: Path,
    sink: ProgressSink,
    meta: SpawnMeta,
    *,
    image_tag: str,
) -> Manifest:
    """Run the sanity stage, retrying up to SANITY_MAX_PASSES times. The sanity
    skill self-edits blocking coherence/UI issues but tests the image built at
    the pass's start; a failing pass leaves its edits in `app/`, so the next
    pass rebuilds from them and re-checks. The failing pass's own summary of what
    it checked and fixed is threaded into the next pass so it can re-verify those
    specific things instead of re-deriving the whole walk. The pipeline gives up
    after the cap."""
    if cfg.SANITY_MAX_PASSES < 1:
        raise SpawnError(
            SpawnReason.SANITY_FAILED,
            workdir=workdir,
            meta=meta,
            detail="SANITY_MAX_PASSES must be at least 1",
        )
    last_exc: SpawnError | None = None
    prior_pass_notes: str | None = None
    for sanity_pass in range(cfg.SANITY_MAX_PASSES):
        try:
            return await run_sanity(
                spec,
                plan,
                workdir,
                sink,
                meta,
                image_tag=image_tag,
                sanity_pass=sanity_pass,
                prior_pass_notes=prior_pass_notes,
            )
        except SpawnError as exc:
            last_exc = exc
            if sanity_pass == cfg.SANITY_MAX_PASSES - 1:
                raise
            prior_pass_notes = _sanity_pass_summary(exc)
    assert last_exc is not None  # unreachable: the loop runs at least once
    raise last_exc


def _sanity_pass_summary(exc: SpawnError) -> str | None:
    """The failing sanity pass's final agent message — its own summary of what it
    checked and fixed — so the next pass can re-verify those specific things. None
    when the pass died before the agent produced a result (docker build/run
    failure, wallclock timeout). Keep the tail: the agent states what it fixed at
    the end of its report."""
    text = getattr(exc.result, "result", None)
    if not text or not text.strip():
        return None
    text = text.strip()
    return text[-2000:] if len(text) > 2000 else text


def _set_pipeline_span_attributes(
    span: SpanLike | None,
    *,
    meta: SpawnMeta,
    outcome: str,
) -> None:
    aggregate = meta.as_dict()
    set_span_attribute(span, "arena.pipeline.outcome", outcome)
    set_span_attribute(span, "arena.pipeline.stage_count", len(meta.stages))
    set_span_attribute(span, "arena.pipeline.total_turns", aggregate["total_turns"])
    set_span_attribute(
        span, "arena.pipeline.total_cost_usd", aggregate["total_cost_usd"]
    )
    set_span_attribute(
        span, "arena.pipeline.total_duration_ms", aggregate["total_duration_ms"]
    )


def _best_effort_cleanup() -> None:
    subprocess.run(
        "docker ps --filter name=arena-skel- -q | xargs -r docker rm -f; "
        "docker ps --filter name=arena-feat- -q | xargs -r docker rm -f; "
        "docker ps --filter name=arena-sanity- -q | xargs -r docker rm -f; "
        "command -v agent-browser >/dev/null && agent-browser close --all >/dev/null 2>&1 || true",
        shell=True,
        capture_output=True,
    )
