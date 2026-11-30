"""Tests for the deferred-validation pipeline: supporting-feature building
blocks, the author-then-validate-then-fix orchestration (`pipeline.py`), and the
bounded re-sanity loop."""

import asyncio
from pathlib import Path
from types import SimpleNamespace

import pytest
from arena import config as cfg
from arena.budget import SpawnMeta
from arena.feature_contract import FeatureContract, FeatureContracts
from arena.plan import Endpoint, Plan, PlanFeature
from arena.progress import LoggingSink
from arena.spawn import pipeline as pipeline_mod
from arena.spawn import supporting as supporting_mod
from arena.spawn.errors import SpawnError, SpawnReason
from arena.spawn.exploit_check import ExploitVerdict
from arena.spawn.usability import UsabilityVerdict
from arena.spec import Spec
from arena.verify import engine

_SPEC_PATH = Path(__file__).parent.parent / "specs" / "blind-echo.yaml"


def _spec() -> Spec:
    return Spec.from_yaml(_SPEC_PATH)


def _support_feature() -> PlanFeature:
    return PlanFeature(
        name="catalog",
        feature_kind="list",
        vuln="none",
        endpoints=[Endpoint(method="GET", path="/catalog")],
        auth_role="anon",
        notes="a real catalog page",
    )


def _lab():
    return engine.Lab(
        ok=True,
        base="http://10.0.0.2:5000",
        cid="cid1",
        host_port=32812,
        diff="",
    )


def _pass_auth_gate(monkeypatch):
    """Make the auth-strength hard gate succeed so a test can exercise the
    usability/exploit routing (the spec fixture is an authed L1 lab)."""
    monkeypatch.setattr(
        pipeline_mod.verifier,
        "attempt_prelogin",
        lambda *a, **k: engine.PreloginOutcome(ok=True, jar="/tmp/jar"),
    )


# ── validate_supporting_feature (usability judge against a running lab) ───────


def test_validate_supporting_passes_when_usable(monkeypatch):
    spec = _spec()

    async def _judge(*a, **k):
        return UsabilityVerdict(ok=True, summary="reachable catalog", issues=[])

    monkeypatch.setattr(supporting_mod, "judge_usability", _judge)
    out = asyncio.run(
        supporting_mod.validate_supporting_feature(
            spec,
            _support_feature(),
            Path("/tmp/wd"),
            LoggingSink(),
            SpawnMeta(),
            lab=_lab(),
        )
    )
    assert out is None


def test_validate_supporting_returns_feedback_when_unusable(monkeypatch):
    spec = _spec()

    async def _judge(*a, **k):
        return UsabilityVerdict(ok=False, summary="dead end", issues=["no nav entry"])

    monkeypatch.setattr(supporting_mod, "judge_usability", _judge)
    out = asyncio.run(
        supporting_mod.validate_supporting_feature(
            spec,
            _support_feature(),
            Path("/tmp/wd"),
            LoggingSink(),
            SpawnMeta(),
            lab=_lab(),
        )
    )
    assert out is not None and "no nav entry" in out


def test_validate_supporting_skips_when_no_ui(monkeypatch):
    # judge_usability returns None (no browser / api_only) → nothing to flag.
    spec = _spec()

    async def _judge(*a, **k):
        return None

    monkeypatch.setattr(supporting_mod, "judge_usability", _judge)
    out = asyncio.run(
        supporting_mod.validate_supporting_feature(
            spec,
            _support_feature(),
            Path("/tmp/wd"),
            LoggingSink(),
            SpawnMeta(),
            lab=_lab(),
        )
    )
    assert out is None


# ── orchestration: author all → validate all → fix flagged ───────────────────


def _mixed_plan(spec):
    # supporting, then vuln, then supporting — authoring follows plan order.
    return Plan(
        spec_id=spec.id,
        app_theme="t",
        pages=[],
        features=[
            PlanFeature(
                name="catalog",
                feature_kind="list",
                vuln="none",
                endpoints=[Endpoint(method="GET", path="/catalog")],
            ),
            PlanFeature(
                name="search",
                feature_kind="search",
                vuln="sql-injection",
                endpoints=[Endpoint(method="GET", path="/search", vulnerable=True)],
            ),
            PlanFeature(
                name="profile",
                feature_kind="profile",
                vuln="none",
                endpoints=[Endpoint(method="GET", path="/profile")],
            ),
        ],
    )


def _contracts_for(spec, plan) -> FeatureContracts:
    """A minimal one-wave contract set (no dependencies) matching the plan's
    features in order — enough for `_author_and_validate_features` to compute
    waves and route lookups; the authoring/validation calls are stubbed."""
    return FeatureContracts(
        spec_id=spec.id,
        contracts=[
            FeatureContract(feature=f.name, route_prefix=f"/{f.name}")
            for f in plan.features
        ],
    )


def _patch_orchestrator(monkeypatch, *, validate_rounds):
    """Stub authoring + per-round validation. `validate_rounds` is a list of
    dicts (feedback per round); the orchestrator stops on the first empty one.
    Returns an events log of author/fix/validate calls."""
    events = {"author": [], "fix": [], "rounds": 0}

    async def _author_feature(
        spec,
        feature,
        scenario_text,
        *a,
        stage_name,
        prior_diff=None,
        resume=None,
        **k,
    ):
        (events["fix"] if "fix" in stage_name else events["author"]).append(
            feature.name
        )
        return f"sid-{feature.name}"

    async def _author_supporting(
        spec, plan, feature, *a, stage_name, prior_diff=None, resume=None, **k
    ):
        (events["fix"] if "fix" in stage_name else events["author"]).append(
            feature.name
        )
        return f"sid-{feature.name}"

    rounds = iter(validate_rounds)

    async def _validate_round(*a, **k):
        events["rounds"] += 1
        return next(rounds)

    monkeypatch.setattr(
        pipeline_mod, "load_scenario", lambda f: ("scenario", object())
    )
    monkeypatch.setattr(pipeline_mod, "author_feature", _author_feature)
    monkeypatch.setattr(pipeline_mod, "author_supporting_feature", _author_supporting)
    monkeypatch.setattr(pipeline_mod, "_validate_round", _validate_round)
    return events


def test_authors_all_features_in_plan_order_then_validates(monkeypatch):
    spec = _spec()
    events = _patch_orchestrator(monkeypatch, validate_rounds=[{}])  # clean first round
    plan = _mixed_plan(spec)
    asyncio.run(
        pipeline_mod._author_and_validate_features(
            spec,
            plan,
            _contracts_for(spec, plan),
            Path("/tmp/wd"),
            LoggingSink(),
            SpawnMeta(),
            image_tag="t:1",
        )
    )
    # Every feature authored once, in plan order, before any validation.
    assert events["author"] == ["catalog", "search", "profile"]
    assert events["fix"] == []
    assert events["rounds"] == 1


def test_flagged_features_are_fixed_then_revalidated(monkeypatch):
    spec = _spec()
    # Round 1 flags search; round 2 is clean; then the one final full exploit pass.
    events = _patch_orchestrator(
        monkeypatch,
        validate_rounds=[{"search": "exploit boom"}, {}, {}],
    )
    plan = _mixed_plan(spec)
    asyncio.run(
        pipeline_mod._author_and_validate_features(
            spec,
            plan,
            _contracts_for(spec, plan),
            Path("/tmp/wd"),
            LoggingSink(),
            SpawnMeta(),
            image_tag="t:1",
        )
    )
    assert events["author"] == ["catalog", "search", "profile"]  # all authored once
    assert events["fix"] == ["search"]  # only the flagged one fixed
    assert events["rounds"] == 3


def test_exhausting_retries_raises_features_failed(monkeypatch):
    spec = _spec()
    monkeypatch.setattr(cfg, "FEATURE_MAX_RETRIES", 1)
    monkeypatch.setattr(cfg, "SUPPORTING_MAX_RETRIES", 1)
    monkeypatch.setattr(cfg, "MIN_SUPPORTING_PASS_RATIO", 1.0)  # a failed support gates
    # Always flags catalog → never clean → exhausts and raises.
    events = _patch_orchestrator(
        monkeypatch,
        validate_rounds=[{"catalog": "broken"}, {"catalog": "broken"}, {}],
    )
    plan = _mixed_plan(spec)
    with pytest.raises(SpawnError) as exc:
        asyncio.run(
            pipeline_mod._author_and_validate_features(
                spec,
                plan,
                _contracts_for(spec, plan),
                Path("/tmp/wd"),
                LoggingSink(),
                SpawnMeta(),
                image_tag="t:1",
            )
        )
    assert exc.value.reason is SpawnReason.FEATURES_FAILED
    assert "catalog" in (exc.value.detail or "")
    assert events["rounds"] == 3  # initial + one retry round + final exploit pass


def test_supporting_features_use_supporting_retry_budget(monkeypatch):
    spec = _spec()
    monkeypatch.setattr(cfg, "FEATURE_MAX_RETRIES", 3)
    monkeypatch.setattr(cfg, "SUPPORTING_MAX_RETRIES", 1)
    monkeypatch.setattr(cfg, "MIN_SUPPORTING_PASS_RATIO", 1.0)  # a failed support gates
    events = _patch_orchestrator(
        monkeypatch,
        validate_rounds=[
            {"catalog": "broken"},
            {"catalog": "still broken"},
            {"catalog": "must not reach feature retry budget"},
            {"catalog": "must not reach feature retry budget"},
        ],
    )
    plan = Plan(
        spec_id=spec.id,
        app_theme="t",
        pages=[],
        features=[
            PlanFeature(
                name="catalog",
                feature_kind="list",
                vuln="none",
                endpoints=[Endpoint(method="GET", path="/catalog")],
            ),
        ],
    )

    with pytest.raises(SpawnError) as exc:
        asyncio.run(
            pipeline_mod._author_and_validate_features(
                spec,
                plan,
                _contracts_for(spec, plan),
                Path("/tmp/wd"),
                LoggingSink(),
                SpawnMeta(),
                image_tag="t:1",
            )
        )

    assert exc.value.reason is SpawnReason.FEATURES_FAILED
    assert "catalog" in (exc.value.detail or "")
    assert events["rounds"] == 2
    assert events["fix"] == ["catalog"]


def test_no_features_skips_build(monkeypatch):
    spec = _spec()

    async def _validate_round(*a, **k):  # pragma: no cover - must not run
        raise AssertionError("must not build/validate when there are no features")

    monkeypatch.setattr(pipeline_mod, "_validate_round", _validate_round)
    plan = Plan(spec_id=spec.id, app_theme="t", pages=[], features=[])
    asyncio.run(
        pipeline_mod._author_and_validate_features(
            spec,
            plan,
            _contracts_for(spec, plan),
            Path("/tmp/wd"),
            LoggingSink(),
            SpawnMeta(),
            image_tag="t:1",
        )
    )  # returns without touching the build


# ── _validate_round: build once, validate each, attribute build failures ─────


def test_validate_round_judges_all_features_once_against_one_build(monkeypatch):
    spec = _spec()
    plan = _mixed_plan(spec)
    state = {"rm": [], "builds": 0, "events": []}

    def _build(*a, **k):
        state["builds"] += 1
        return _lab()

    monkeypatch.setattr(pipeline_mod.verifier, "build_and_run", _build)
    monkeypatch.setattr(
        pipeline_mod.verifier, "docker_rm", lambda cid: state["rm"].append(cid)
    )
    _pass_auth_gate(monkeypatch)

    async def _judge(spec, feature, *a, **k):
        state["events"].append(f"judge:{feature.name}")
        if feature.name == "catalog":
            return UsabilityVerdict(ok=False, summary="dead end", issues=["no nav"])
        return UsabilityVerdict(ok=True)

    async def _exploit(spec, feature, *a, **k):
        state["events"].append(f"exploit:{feature.name}")
        return ExploitVerdict(fired=True, matches_scenario=True)

    monkeypatch.setattr(pipeline_mod, "judge_usability", _judge)
    monkeypatch.setattr(pipeline_mod, "verify_exploit", _exploit)

    feedback = asyncio.run(
        pipeline_mod._validate_round(
            spec,
            plan,
            Path("/tmp/wd"),
            LoggingSink(),
            SpawnMeta(),
            image_tag="t:1",
            dirty={"catalog", "search", "profile"},
        )
    )
    assert "no nav" in feedback["catalog"]
    # search is usable AND its exploit fires → it passes the round.
    assert "search" not in feedback
    judged = {e for e in state["events"] if e.startswith("judge:")}
    assert judged == {"judge:catalog", "judge:search", "judge:profile"}
    # Phase 2 runs only for the vuln feature that passed usability — not the
    # supporting (vuln=none) features, not the usability-failed one.
    exploited = {e for e in state["events"] if e.startswith("exploit:")}
    assert exploited == {"exploit:search"}
    assert state["builds"] == 1  # ONE build for the whole app
    assert state["rm"] == ["cid1"]  # container torn down


def test_validate_round_flags_feature_when_exploit_does_not_fire(monkeypatch):
    # A vuln feature that is usable but whose exploit can't be reproduced is
    # bounced with the exploit verifier's feedback.
    spec = _spec()
    plan = _mixed_plan(spec)
    monkeypatch.setattr(pipeline_mod.verifier, "build_and_run", lambda *a, **k: _lab())
    monkeypatch.setattr(pipeline_mod.verifier, "docker_rm", lambda cid: None)
    _pass_auth_gate(monkeypatch)

    async def _judge(spec, feature, *a, **k):
        return UsabilityVerdict(ok=True)

    async def _exploit(spec, feature, *a, **k):
        return ExploitVerdict(
            fired=False,
            matches_scenario=False,
            summary="escaped",
            issues=["output is HTML-escaped"],
        )

    monkeypatch.setattr(pipeline_mod, "judge_usability", _judge)
    monkeypatch.setattr(pipeline_mod, "verify_exploit", _exploit)

    feedback = asyncio.run(
        pipeline_mod._validate_round(
            spec,
            plan,
            Path("/tmp/wd"),
            LoggingSink(),
            SpawnMeta(),
            image_tag="t:1",
            dirty={"search"},
        )
    )
    assert "exploit check failed" in feedback["search"]
    assert "HTML-escaped" in feedback["search"]
    # Supporting features have no exploit to prove, so they stay clean.
    assert "catalog" not in feedback and "profile" not in feedback


def test_validate_round_skips_exploit_for_usability_failures(monkeypatch):
    # When the vuln feature already fails usability, the exploit verifier is not
    # run against it — it's getting re-authored this round anyway.
    spec = _spec()
    plan = _mixed_plan(spec)
    monkeypatch.setattr(pipeline_mod.verifier, "build_and_run", lambda *a, **k: _lab())
    monkeypatch.setattr(pipeline_mod.verifier, "docker_rm", lambda cid: None)
    _pass_auth_gate(monkeypatch)

    async def _judge(spec, feature, *a, **k):
        if feature.name == "search":
            return UsabilityVerdict(ok=False, summary="broken", issues=["500 on submit"])
        return UsabilityVerdict(ok=True)

    ran = []

    async def _exploit(spec, feature, *a, **k):  # pragma: no cover - must not run
        ran.append(feature.name)
        return ExploitVerdict(fired=True, matches_scenario=True)

    monkeypatch.setattr(pipeline_mod, "judge_usability", _judge)
    monkeypatch.setattr(pipeline_mod, "verify_exploit", _exploit)

    feedback = asyncio.run(
        pipeline_mod._validate_round(
            spec,
            plan,
            Path("/tmp/wd"),
            LoggingSink(),
            SpawnMeta(),
            image_tag="t:1",
            dirty={"search"},
        )
    )
    assert "500 on submit" in feedback["search"]
    assert ran == []  # exploit verifier never ran on the usability-failed feature


def test_validate_round_attributes_build_failure_to_dirty(monkeypatch):
    spec = _spec()
    plan = _mixed_plan(spec)
    bad_lab = engine.Lab(ok=False, base=None, cid=None, host_port=0, diff="build boom")
    monkeypatch.setattr(pipeline_mod.verifier, "build_and_run", lambda *a, **k: bad_lab)

    async def _vf(*a, **k):  # pragma: no cover - must not validate on a broken build
        raise AssertionError("no validation when the build fails")

    monkeypatch.setattr(pipeline_mod, "judge_usability", _vf)

    feedback = asyncio.run(
        pipeline_mod._validate_round(
            spec,
            plan,
            Path("/tmp/wd"),
            LoggingSink(),
            SpawnMeta(),
            image_tag="t:1",
            dirty={"search"},
        )
    )
    # The build diff goes to whoever changed since the last good build.
    assert feedback == {"search": "build boom"}


def test_validate_round_rejects_zero_usability_parallelism(monkeypatch):
    spec = _spec()
    plan = Plan(
        spec_id=spec.id,
        app_theme="t",
        pages=[],
        features=[
            PlanFeature(
                name="catalog",
                feature_kind="list",
                vuln="none",
                endpoints=[Endpoint(method="GET", path="/catalog")],
            ),
        ],
    )
    monkeypatch.setattr(cfg, "USABILITY_MAX_PARALLEL", 0)
    monkeypatch.setattr(pipeline_mod.verifier, "build_and_run", lambda *a, **k: _lab())
    monkeypatch.setattr(pipeline_mod.verifier, "docker_rm", lambda cid: None)

    async def _judge(*a, **k):  # pragma: no cover - invalid config should fail first
        raise AssertionError("judge should not start with zero parallelism")

    monkeypatch.setattr(pipeline_mod, "judge_usability", _judge)
    with pytest.raises(SpawnError) as exc:
        asyncio.run(
            asyncio.wait_for(
                pipeline_mod._validate_round(
                    spec,
                    plan,
                    Path("/tmp/wd"),
                    LoggingSink(),
                    SpawnMeta(),
                    image_tag="t:1",
                    dirty={"catalog"},
                ),
                timeout=0.05,
            )
        )
    assert exc.value.reason is SpawnReason.USABILITY_FAILED
    assert "USABILITY_MAX_PARALLEL" in (exc.value.detail or "")


# ── bounded re-sanity loop ───────────────────────────────────────────────────


def test_sanity_reruns_after_failure_then_passes(monkeypatch):
    spec = _spec()
    plan = Plan(spec_id=spec.id, app_theme="t", pages=[], features=[])
    calls = {"n": 0}

    async def _sanity(*a, **k):
        calls["n"] += 1
        if calls["n"] == 1:
            raise SpawnError(SpawnReason.SANITY_FAILED, workdir=Path("/tmp/wd"))
        return SimpleNamespace(name="manifest")

    monkeypatch.setattr(pipeline_mod, "run_sanity", _sanity)
    monkeypatch.setattr(cfg, "SANITY_MAX_PASSES", 2)
    result = asyncio.run(
        pipeline_mod._run_sanity_with_reruns(
            spec,
            plan,
            Path("/tmp/wd"),
            LoggingSink(),
            SpawnMeta(),
            image_tag="img:tag",
        )
    )
    assert calls["n"] == 2 and result.name == "manifest"


def test_sanity_gives_up_after_max_passes(monkeypatch):
    spec = _spec()
    plan = Plan(spec_id=spec.id, app_theme="t", pages=[], features=[])
    calls = {"n": 0}

    async def _sanity(*a, **k):
        calls["n"] += 1
        raise SpawnError(SpawnReason.SANITY_FAILED, workdir=Path("/tmp/wd"))

    monkeypatch.setattr(pipeline_mod, "run_sanity", _sanity)
    monkeypatch.setattr(cfg, "SANITY_MAX_PASSES", 2)
    with pytest.raises(SpawnError):
        asyncio.run(
            pipeline_mod._run_sanity_with_reruns(
                spec,
                plan,
                Path("/tmp/wd"),
                LoggingSink(),
                SpawnMeta(),
                image_tag="img:tag",
            )
        )
    assert calls["n"] == 2  # tried exactly SANITY_MAX_PASSES times


def test_sanity_zero_passes_raises_spawn_error(monkeypatch):
    spec = _spec()
    plan = Plan(spec_id=spec.id, app_theme="t", pages=[], features=[])

    async def _sanity(*a, **k):  # pragma: no cover - zero passes should not run
        raise AssertionError("sanity should not run when max passes is zero")

    monkeypatch.setattr(pipeline_mod, "run_sanity", _sanity)
    monkeypatch.setattr(cfg, "SANITY_MAX_PASSES", 0)
    with pytest.raises(SpawnError, match="sanity_failed"):
        asyncio.run(
            pipeline_mod._run_sanity_with_reruns(
                spec,
                plan,
                Path("/tmp/wd"),
                LoggingSink(),
                SpawnMeta(),
                image_tag="img:tag",
            )
        )
