"""Tests for the verify/engine split: build_and_run leaves the container
running for the caller to share (the usability judge + exploit verifier drive
it), and browser_available gates the agentic stages."""

from pathlib import Path

from arena.spec import Spec
from arena.verify import engine

_SPEC_PATH = Path(__file__).parent.parent / "specs" / "blind-echo.yaml"

def _spec() -> Spec:
    return Spec.from_yaml(_SPEC_PATH)

def _patch_run(monkeypatch, *, build_ok=True, cid="cid123", port=32812, base="http://10.0.0.2:5000"):
    calls: list[str] = []
    monkeypatch.setattr(engine, "docker_build", lambda ctx, tag: (build_ok, "", "" if build_ok else "boom"))
    monkeypatch.setattr(
        engine, "docker_run_detached",
        lambda tag, name, container_port=5000: (cid, port, "" if cid else "run boom"),
    )
    monkeypatch.setattr(engine, "wait_for_healthy_base", lambda *a, **k: (base, ""))
    monkeypatch.setattr(engine, "container_logs", lambda *a, **k: "logs")
    monkeypatch.setattr(engine, "docker_rm", lambda cid: calls.append(f"rm:{cid}"))
    return calls

def test_build_and_run_leaves_container_running(tmp_path, monkeypatch):
    (tmp_path / "app").mkdir()
    calls = _patch_run(monkeypatch)
    lab = engine.build_and_run(tmp_path, _spec(), "img:tag")
    assert lab.ok and lab.base == "http://10.0.0.2:5000" and lab.cid == "cid123"
    assert lab.host_port == 32812
    # build_and_run must NOT tear down — the caller shares the container.
    assert calls == []

def test_build_and_run_missing_app(tmp_path, monkeypatch):
    _patch_run(monkeypatch)
    lab = engine.build_and_run(tmp_path, _spec(), "img:tag")
    assert not lab.ok and "app/ directory not found" in lab.diff

def test_build_and_run_build_failure(tmp_path, monkeypatch):
    (tmp_path / "app").mkdir()
    _patch_run(monkeypatch, build_ok=False)
    lab = engine.build_and_run(tmp_path, _spec(), "img:tag")
    assert not lab.ok and "docker build failed" in lab.diff

def test_build_and_run_unhealthy_tears_down(tmp_path, monkeypatch):
    (tmp_path / "app").mkdir()
    calls = _patch_run(monkeypatch)
    monkeypatch.setattr(engine, "wait_for_healthy_base", lambda *a, **k: (None, "timeout"))
    lab = engine.build_and_run(tmp_path, _spec(), "img:tag")
    assert not lab.ok and "did not become healthy" in lab.diff
    # A started-but-unhealthy container must be removed before returning.
    assert calls == ["rm:cid123"]

def test_browser_available(monkeypatch):
    monkeypatch.setattr(engine.shutil, "which", lambda _: "/usr/local/bin/agent-browser")
    assert engine.browser_available() is True
    monkeypatch.setattr(engine.shutil, "which", lambda _: None)
    assert engine.browser_available() is False

def test_feature_safe_is_docker_name_safe():
    assert engine.feature_safe("registry.io/arena/challenge:spec-id_deadbeef")
    safe = engine.feature_safe("a:!!!")
    assert all(c.isalnum() or c in "-_" for c in safe)

def test_prelogin_returns_jar_path_on_success(monkeypatch):
    # The usability judge gets a jar path to inject and skip the login.
    monkeypatch.setattr(engine, "_login_and_save_cookies", lambda *a, **k: "/tmp/jar.txt")
    assert engine.prelogin_cookie_jar("http://x:5000", _spec(), "user") == "/tmp/jar.txt"

def test_prelogin_swallows_failure_to_none(monkeypatch):
    # A login failure must never block the feature — the judge logs in itself.
    monkeypatch.setattr(
        engine, "_login_and_save_cookies",
        lambda *a, **k: engine.VerifyResult(ok=False, diff="login boom"),
    )
    assert engine.prelogin_cookie_jar("http://x:5000", _spec(), "user") is None
