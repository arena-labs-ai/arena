"""Validation reaches the lab through the TLS proxy, against a real fixture lab.
Needs a local Docker daemon; skipped without one."""

import json
import shutil
import subprocess
import urllib.request
import uuid
from collections.abc import Callable, Iterator
from pathlib import Path

import pytest

from arena import config as cfg
from arena.spec import Spec
from arena.verify import docker as docker_mod
from arena.verify import engine

_SPEC_PATH = Path(__file__).parent.parent / "specs" / "blind-echo.yaml"
_APP_SOURCE = Path(__file__).parent / "fixtures" / "origin_check_app" / "app.py"


def _docker_daemon_up() -> bool:
    if shutil.which("docker") is None:
        return False
    try:
        return subprocess.run(["docker", "info"], capture_output=True, timeout=20).returncode == 0
    except subprocess.TimeoutExpired:
        return False


pytestmark = pytest.mark.skipif(not _docker_daemon_up(), reason="needs a local Docker daemon")

StartLab = Callable[[Path, dict[str, str]], engine.Lab]


def _container_exists(ref: str) -> bool:
    return subprocess.run(["docker", "inspect", ref], capture_output=True).returncode == 0


def _write_app(app_dir: Path, env: dict[str, str], cmd: str = '["python", "/app.py"]') -> None:
    app_dir.mkdir(parents=True)
    shutil.copy(_APP_SOURCE, app_dir / "app.py")
    env_lines = "".join(f"ENV {key}={value}\n" for key, value in env.items())
    (app_dir / "Dockerfile").write_text(
        f"FROM python:3.13-alpine\nCOPY app.py /app.py\n{env_lines}EXPOSE 5000\nCMD {cmd}\n"
    )


@pytest.fixture
def spec() -> Spec:
    return Spec.from_yaml(_SPEC_PATH)


@pytest.fixture
def start_lab(spec: Spec) -> Iterator[StartLab]:
    """Build + run the fixture app via `build_and_run`; tear down every lab and
    image afterwards."""
    tag = f"arena-tlsfixture:t{uuid.uuid4().hex[:10]}"
    labs: list[engine.Lab] = []

    def _start(workdir: Path, env: dict[str, str]) -> engine.Lab:
        _write_app(workdir / "app", env)
        lab = engine.build_and_run(workdir, spec, tag)
        labs.append(lab)
        assert lab.ok, lab.diff
        return lab

    yield _start
    for lab in labs:
        if lab.cid:
            docker_mod.docker_rm(lab.cid)
    subprocess.run(["docker", "rmi", "-f", tag], capture_output=True)


def _get_json(url: str) -> dict[str, str]:
    with urllib.request.urlopen(url, timeout=5, context=docker_mod._ACCEPT_SELF_SIGNED) as resp:
        return json.loads(resp.read())


def test_checks_reach_lab_over_https_with_secure_cookie(tmp_path, spec, start_lab):
    lab = start_lab(tmp_path, {"SECURE_COOKIE": "1"})
    assert lab.base is not None and lab.base.startswith("https://")

    headers = _get_json(f"{lab.base}/api/headers")
    assert headers["X-Forwarded-Proto"] == "https"
    assert headers["Host"] == lab.base.removeprefix("https://")

    outcome = engine.attempt_prelogin(lab.base, spec, "user")
    assert outcome.ok and outcome.jar, outcome.diff
    cookie_rows = [
        line.split("\t") for line in Path(outcome.jar).read_text().splitlines()
        if "\tsid\t" in line
    ]
    assert len(cookie_rows) == 1 and cookie_rows[0][3] == "TRUE"
    Path(outcome.jar).unlink()


def test_http_only_origin_check_fails_behind_proxy(tmp_path, spec, start_lab, monkeypatch):
    behind_proxy = start_lab(tmp_path / "on", {"ORIGIN_SCHEME": "http"})
    rejected = engine.attempt_prelogin(behind_proxy.base or "", spec, "user")
    assert not rejected.ok and "403" in rejected.diff

    monkeypatch.setattr(cfg, "VERIFY_TLS_PROXY", False)
    direct = start_lab(tmp_path / "off", {"ORIGIN_SCHEME": "http"})
    assert direct.base is not None and direct.base.startswith("http://")
    accepted = engine.attempt_prelogin(direct.base, spec, "user")
    assert accepted.ok and accepted.jar, accepted.diff
    Path(accepted.jar).unlink()


def test_removing_lab_removes_its_proxy(tmp_path, start_lab):
    lab = start_lab(tmp_path, {})
    assert lab.cid is not None
    proxy = docker_mod._tls_proxy_name(lab.cid)
    assert _container_exists(proxy)
    docker_mod.docker_rm(lab.cid)
    assert not _container_exists(lab.cid) and not _container_exists(proxy)


def test_unhealthy_lab_teardown_removes_proxy(tmp_path, spec):
    tag = f"arena-tlsfixture:t{uuid.uuid4().hex[:10]}"
    _write_app(tmp_path / "app", {}, cmd='["sleep", "300"]')
    ok, _, build_err = docker_mod.docker_build(tmp_path / "app", tag)
    assert ok, build_err
    cid, port, run_err = docker_mod.docker_run_detached(
        tag, f"arena-tlsfixture-{uuid.uuid4().hex[:10]}", container_port=spec.port
    )
    try:
        assert cid is not None and port is not None, run_err
        base, err = docker_mod.expose_lab(cid, spec.port, port, timeout_s=3.0)
        assert base is None and "tried" in err
        proxy = docker_mod._tls_proxy_name(cid)
        assert _container_exists(proxy)
    finally:
        if cid:
            docker_mod.docker_rm(cid)
        subprocess.run(["docker", "rmi", "-f", tag], capture_output=True)
    assert not _container_exists(cid) and not _container_exists(proxy)
