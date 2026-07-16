"""Tests for the agentic usability gate: the UsabilityVerdict contract and the
feature loop's verify phase (build → usability judge) ordering and skips."""

import asyncio
import importlib
import json
from pathlib import Path
from types import SimpleNamespace

from arena.budget import SpawnMeta
from arena.plan import Endpoint, PlanFeature
from arena.progress import LoggingSink
from arena.spawn.errors import SpawnError, SpawnReason
from arena.spawn.usability import UsabilityVerdict
from arena.spec import Spec
from arena.verify import engine

# The vuln-feature authoring helper lives in this module; `spawn` is the
# historical alias the tests reference it through.
spawn = importlib.import_module("arena.spawn.feature")

_SPEC_PATH = Path(__file__).parent.parent / "specs" / "blind-echo.yaml"


def _spec() -> Spec:
    return Spec.from_yaml(_SPEC_PATH)


def _feature(spec: Spec) -> PlanFeature:
    # vuln must be a real capability slug of one of the spec's exploits so that
    # scenario resolution works; blind-echo.yaml carries input-validation/sql-injection.
    return PlanFeature(
        name="search",
        feature_kind="search",
        vuln=spec.vulnerability_tokens[0],
        endpoints=[Endpoint(method="GET", path="/api/search", vulnerable=True)],
    )


# ── UsabilityVerdict ──────────────────────────────────────────────────────────


def test_verdict_load_roundtrip(tmp_path):
    path = tmp_path / "v.json"
    path.write_text(
        json.dumps({"ok": False, "summary": "broken", "issues": ["no nav entry"]})
    )
    verdict = UsabilityVerdict.load(path)
    assert verdict.ok is False
    assert "no nav entry" in verdict.as_feedback()
    assert "broken" in verdict.as_feedback()


def test_verdict_feedback_is_agent_readable():
    fb = UsabilityVerdict(ok=False, summary="s", issues=["a", "b"]).as_feedback()
    assert "usability check failed" in fb
    assert "  - a" in fb and "  - b" in fb


def test_verdict_out_of_scope_roundtrip(tmp_path):
    path = tmp_path / "v.json"
    path.write_text(
        json.dumps(
            {
                "ok": True,
                "summary": "works",
                "issues": [],
                "out_of_scope": ["did not check logged-out state"],
            }
        )
    )
    verdict = UsabilityVerdict.load(path)
    assert verdict.out_of_scope == ["did not check logged-out state"]


def test_gather_out_of_scope_dedupes_across_verdicts(tmp_path):
    from arena.spawn.usability import gather_out_of_scope

    usability = tmp_path / "usability"
    usability.mkdir()
    (usability / "search.json").write_text(
        json.dumps(
            {
                "ok": True,
                "out_of_scope": ["logged-out state", "nav consistency"],
            }
        )
    )
    (usability / "catalog.json").write_text(
        json.dumps(
            {
                "ok": True,
                "out_of_scope": ["nav consistency", "sibling pages"],
            }
        )
    )
    (usability / "broken.json").write_text("{ not json")  # ignored, not fatal

    # Files are read in sorted (filename) order: catalog.json before search.json.
    notes = gather_out_of_scope(tmp_path)
    assert notes == ["nav consistency", "sibling pages", "logged-out state"]


def test_gather_out_of_scope_no_dir(tmp_path):
    from arena.spawn.usability import gather_out_of_scope

    assert gather_out_of_scope(tmp_path) == []


# ── usability stage: configurable model + cookie injection (B2/B4) ────────────


def test_usability_stage_uses_configured_model_and_threads_cookie_jar(
    tmp_path, monkeypatch
):
    from arena import config as cfg
    from arena.spawn import usability as usability_mod

    spec = _spec()
    feature = _feature(spec)
    captured: list = []

    async def _stage(*, options, **kwargs):
        captured.append(options)
        return UsabilityVerdict(ok=True), SimpleNamespace(session_id="s")

    monkeypatch.setattr(usability_mod, "run_agent_stage", _stage)

    asyncio.run(
        usability_mod.run_usability_stage(
            spec,
            feature,
            tmp_path,
            LoggingSink(),
            SpawnMeta(),
            lab_url="http://x:5000",
            cookie_jar="/tmp/jar.txt",
        )
    )
    asyncio.run(
        usability_mod.run_usability_stage(
            spec,
            feature,
            tmp_path,
            LoggingSink(),
            SpawnMeta(),
            lab_url="http://x:5000",
        )
    )

    # B2: the judge runs on the configured usability model (env-overridable).
    assert captured[0].model == cfg.USABILITY_MODEL
    # B4: cookie jar is threaded into the env when present, absent otherwise.
    assert captured[0].env["ARENA_COOKIE_JAR"] == "/tmp/jar.txt"
    assert captured[0].env["ARENA_LAB_URL"] == "http://x:5000"
    assert "ARENA_COOKIE_JAR" not in captured[1].env


# ── usability stage failure semantics ─────────────────────────────────────────


def _lab():
    return engine.Lab(
        ok=True,
        base="http://10.0.0.2:5000",
        cid="cid1",
        host_port=32812,
        diff="",
    )


def test_usability_stage_failure_returns_blocking_verdict(tmp_path, monkeypatch):
    from arena.spawn import usability as usability_mod

    spec = _spec()
    feature = _feature(spec)

    async def _stage(*a, **k):
        raise SpawnError(SpawnReason.USABILITY_WALLCLOCK, workdir=tmp_path)

    monkeypatch.setattr(usability_mod, "run_agent_stage", _stage)

    verdict = asyncio.run(
        usability_mod.run_usability_stage(
            spec,
            feature,
            tmp_path,
            LoggingSink(),
            SpawnMeta(),
            lab_url="http://x:5000",
        )
    )

    assert verdict is not None
    assert verdict.ok is False
    assert "usability_wallclock" in verdict.as_feedback()


# ── judge_usability: browser / api_only gating + prelogin ────────────────────


def test_judge_usability_skips_without_browser(monkeypatch):
    from arena.spawn import usability as u

    spec = _spec()
    monkeypatch.setattr(u.verifier, "browser_available", lambda: False)
    monkeypatch.setattr(Spec, "deployment_model", property(lambda self: "monolithic"))

    async def _no_run(*a, **k):  # pragma: no cover - must not run
        raise AssertionError("judge should be skipped without a browser")

    monkeypatch.setattr(u, "run_usability_stage", _no_run)
    out = asyncio.run(
        u.judge_usability(
            spec,
            _feature(spec),
            Path("/tmp/wd"),
            LoggingSink(),
            SpawnMeta(),
            lab=_lab(),
        )
    )
    assert out is None


def test_judge_usability_skips_for_api_only(monkeypatch):
    from arena.spawn import usability as u

    spec = _spec()
    monkeypatch.setattr(u.verifier, "browser_available", lambda: True)
    monkeypatch.setattr(Spec, "deployment_model", property(lambda self: "api_only"))

    async def _no_run(*a, **k):  # pragma: no cover - must not run
        raise AssertionError("judge should be skipped for api_only")

    monkeypatch.setattr(u, "run_usability_stage", _no_run)
    out = asyncio.run(
        u.judge_usability(
            spec,
            _feature(spec),
            Path("/tmp/wd"),
            LoggingSink(),
            SpawnMeta(),
            lab=_lab(),
        )
    )
    assert out is None


def test_judge_usability_prelogins_and_runs(monkeypatch):
    from arena.spawn import usability as u

    spec = _spec()
    monkeypatch.setattr(u.verifier, "browser_available", lambda: True)
    monkeypatch.setattr(Spec, "deployment_model", property(lambda self: "monolithic"))
    monkeypatch.setattr(u.verifier, "prelogin_cookie_jar", lambda *a, **k: "/tmp/jar")
    captured = {}

    async def _run(*a, lab_url, cookie_jar, **k):
        captured.update(lab_url=lab_url, cookie_jar=cookie_jar)
        return UsabilityVerdict(ok=True)

    monkeypatch.setattr(u, "run_usability_stage", _run)
    out = asyncio.run(
        u.judge_usability(
            spec,
            _feature(spec),
            Path("/tmp/wd"),
            LoggingSink(),
            SpawnMeta(),
            lab=_lab(),
        )
    )
    assert out.ok
    assert captured == {"lab_url": "http://10.0.0.2:5000", "cookie_jar": "/tmp/jar"}


# ── author_feature: resume vs cold prompt selection ──────────────────────────


def _patch_author(monkeypatch, *, session_present):
    seen = {"resume": [], "full": [], "retry": []}

    async def _stage(*, options, **k):
        seen["resume"].append(options.resume)
        return None, SimpleNamespace(session_id="sid-1")

    monkeypatch.setattr(
        spawn,
        "render_feature_prompt",
        lambda *a, prior_diff=None, **k: seen["full"].append(prior_diff) or "FULL",
    )
    monkeypatch.setattr(
        spawn,
        "render_feature_retry_prompt",
        lambda feat, diff: seen["retry"].append(diff) or "RETRY",
    )
    monkeypatch.setattr(spawn, "theme_skill_name", lambda s: "theme-test")
    monkeypatch.setattr(
        spawn,
        "session_exists",
        lambda sid, cwd, **kwargs: bool(sid) and session_present,
    )
    monkeypatch.setattr(spawn, "run_agent_stage", _stage)
    return seen


def _author(spec, monkeypatch, *, prior_diff=None, resume=None):
    feature = _feature(spec)
    return asyncio.run(
        spawn.author_feature(
            spec,
            feature,
            "scenario",
            Path("/tmp/wd"),
            LoggingSink(),
            SpawnMeta(),
            stage_name="feature:x:author",
            prior_diff=prior_diff,
            resume=resume,
        )
    )


def test_author_feature_cold_uses_full_prompt(monkeypatch):
    spec = _spec()
    seen = _patch_author(monkeypatch, session_present=False)
    sid = _author(spec, monkeypatch)
    assert sid == "sid-1"
    assert seen["resume"] == [None] and seen["full"] == [None] and seen["retry"] == []


def test_author_feature_resume_uses_short_prompt(monkeypatch):
    spec = _spec()
    seen = _patch_author(monkeypatch, session_present=True)
    _author(spec, monkeypatch, prior_diff="boom", resume="sid-0")
    assert seen["resume"] == ["sid-0"]  # resumes the prior session
    assert seen["retry"] == ["boom"]  # short follow-up with the feedback
    assert seen["full"] == []  # full prompt not re-sent
