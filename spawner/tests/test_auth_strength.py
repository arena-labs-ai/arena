"""Auth-strength: technique prose in every stage, the L2 TOTP contract, the RFC
6238 helper, the prelogin branches, and the hard auth gate."""

import asyncio
import base64
import http.server
import json
import subprocess
import threading
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path
from types import SimpleNamespace

import pytest

from arena import manifest as manifest_mod
from arena.budget import SpawnMeta
from arena.manifest import Manifest
from arena.plan import Endpoint, Plan, PlanError, PlanFeature
from arena.progress import LoggingSink
from arena.prompts import (
    _format_spec_block,
    render_exploit_prompt,
    render_feature_prompt,
    render_planner_prompt,
    render_sanity_prompt,
    render_skeleton_prompt,
    render_supporting_prompt,
    render_usability_prompt,
)
from arena.scenarios import load_scenario, with_resolved_scenarios
from arena.spawn import pipeline as pipeline_mod
from arena.spawn import sanity as sanity_mod
from arena.spawn.exploit_check import ExploitVerdict
from arena.spawn.usability import UsabilityVerdict
from arena.spec import Spec
from arena.verify import engine


def _spec(auth: str | None) -> Spec:
    return Spec.model_validate(
        {
            "id": "auth-test",
            "name": "Auth Test",
            "exploits": [
                {"category": "input-validation", "capability": "sql-injection", "level": "L1"}
            ],
            "identity": {"authStrength": auth} if auth is not None else {},
            "scale": {"enumeratedRoutes": "L1", "routingComplexity": "L1"},
            "techStack": {"backend": "flask", "database": "sqlite", "frontend": "vanilla"},
            "flavor": {"theme": "ecommerce"},
        }
    )


def _plan() -> Plan:
    return Plan(
        spec_id="auth-test",
        app_theme="store",
        pages=["home"],
        features=[
            PlanFeature(
                name="search",
                feature_kind="search",
                vuln="sql-injection",
                endpoints=[Endpoint(method="GET", path="/s", vulnerable=True)],
                auth_role="user",
            ),
        ],
    )


def _lab() -> engine.Lab:
    return engine.Lab(ok=True, base="http://10.0.0.2:5000", cid="cid1", host_port=32812)


def _user_secret(spec: Spec) -> str:
    return next(cred.totp_secret for cred in spec.credentials if cred.role == "user")


# ── spec block: auth section per level ───────────────────────────────────────
_LEVEL_MARKERS = {
    "L1": ["/api/auth/login"],
    "L2": ["/api/auth/mfa", "RFC 6238"],
}


@pytest.mark.parametrize("level", ["L1", "L2"])
def test_spec_block_renders_auth_section_per_level(level: str) -> None:
    block = _format_spec_block(_spec(level))
    assert "## Authentication system to build" in block
    for marker in _LEVEL_MARKERS[level]:
        assert marker in block, f"{marker!r} missing from {level} spec block"


def test_spec_block_has_no_auth_section_for_anon() -> None:
    spec = _spec(None)
    block = _format_spec_block(spec)
    assert "## Authentication system to build" not in block
    assert block.endswith(f"endpoint_count: {spec.endpoint_count}\n")


# ── totp_secret build contract ───────────────────────────────────────────────


def test_totp_secret_generated_only_for_l2() -> None:
    for level in ("L1", "L3", "L4"):
        assert all(cred.totp_secret is None for cred in _spec(level).credentials)
    l2_creds = _spec("L2").credentials
    assert l2_creds and all(cred.totp_secret for cred in l2_creds)
    for cred in l2_creds:
        secret = cred.totp_secret or ""
        base64.b32decode(secret + "=" * (-len(secret) % 8))


def test_totp_secret_is_stable_within_a_run() -> None:
    first = _spec("L2").credentials
    second = _spec("L2").credentials
    assert [cred.totp_secret for cred in first] == [cred.totp_secret for cred in second]
    assert first[0].totp_secret != first[1].totp_secret


def test_totp_secret_rendered_only_with_include_secrets() -> None:
    assert "totp_secret=" in _format_spec_block(_spec("L2"), include_secrets=True)
    assert "totp_secret=" not in _format_spec_block(_spec("L2"))
    for level in ("L1", "L3", "L4", None):
        assert "totp_secret=" not in _format_spec_block(_spec(level), include_secrets=True)


def _supporting_feature() -> PlanFeature:
    return PlanFeature(
        name="catalog",
        feature_kind="list",
        vuln="none",
        endpoints=[Endpoint(method="GET", path="/catalog")],
    )


def test_totp_secret_reaches_only_the_skeleton_prompt(tmp_path: Path) -> None:
    spec = _spec("L2")
    plan = with_resolved_scenarios(_plan(), spec)
    feature = plan.features[0]
    scenario_text, _ = load_scenario(feature)
    workdir = tmp_path / "work"

    skeleton = render_skeleton_prompt(spec, plan, workdir=workdir)
    assert "totp_secret=" in skeleton

    others = {
        "planner": render_planner_prompt(spec, workdir=workdir),
        "feature": render_feature_prompt(
            spec, feature, workdir=workdir, scenario=scenario_text
        ),
        "supporting": render_supporting_prompt(
            spec, plan, _supporting_feature(), workdir=workdir
        ),
        "usability": render_usability_prompt(
            spec, feature, workdir=workdir, lab_url="http://lab"
        ),
        "exploit": render_exploit_prompt(
            spec, feature, workdir=workdir, lab_url="http://lab", scenario_block=scenario_text
        ),
        "sanity": render_sanity_prompt(
            spec, plan, workdir=workdir, lab_url="http://lab", image_tag="t:1"
        ),
    }
    for stage, prompt in others.items():
        assert "totp_secret=" not in prompt, f"totp_secret leaked into {stage} prompt"


# ── RFC 6238 helper vs published vectors ─────────────────────────────────────


def test_totp_matches_rfc6238_sha1_vectors() -> None:
    secret = base64.b32encode(b"12345678901234567890").decode("ascii")
    # RFC 6238 Appendix B, SHA1 column (8-digit codes).
    vectors = {
        59: "94287082",
        1111111109: "07081804",
        1111111111: "14050471",
        1234567890: "89005924",
        2000000000: "69279037",
        20000000000: "65353130",
    }
    for at, expected in vectors.items():
        assert engine.totp(secret, at=at, digits=8) == expected
    # Default is 6 digits — the low-order digits of the 8-digit vector.
    assert engine.totp(secret, at=59) == "287082"


# ── level-aware prelogin branches ────────────────────────────────────────────


class _AuthStub(http.server.BaseHTTPRequestHandler):
    """Minimal auth server for one level, so prelogin drives a real HTTP dance."""

    protocol_version = "HTTP/1.1"

    level = "L1"
    secret = ""
    passwords = {"ArenaUserPass!1", "ArenaAdminPass!1"}

    def log_message(self, *args) -> None:
        pass

    def _json_body(self) -> dict:
        length = int(self.headers.get("Content-Length", 0))
        raw = self.rfile.read(length) if length else b""
        try:
            return json.loads(raw or b"{}")
        except json.JSONDecodeError:
            return {}

    def _send(self, status, *, body=None, cookie=None) -> None:
        self.send_response(status)
        if cookie:
            self.send_header("Set-Cookie", cookie)
        payload = json.dumps(body or {}).encode()
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)

    authed_user = ""

    def do_POST(self) -> None:
        path = self.path.split("?", 1)[0]
        data = self._json_body()
        if path == "/api/auth/login":
            if data.get("password") not in self.passwords:
                return self._send(401, body={"error": "bad credentials"})
            if self.level == "L1":
                type(self).authed_user = data.get("username", "")
                return self._send(200, cookie="session=ok; Path=/")
            return self._send(200, body={"mfa_required": True}, cookie="challenge=1; Path=/")
        if path == "/api/auth/mfa":
            if engine.totp(self.secret) != data.get("code", ""):
                return self._send(401, body={"error": "bad code"})
            type(self).authed_user = data.get("username", "")
            return self._send(200, cookie="session=ok; Path=/")
        self._send(404, body={})

    def do_GET(self) -> None:
        if self.path.split("?", 1)[0] == "/api/auth/me":
            return self._send(200, body={"username": type(self).authed_user})
        self._send(200, body={})


@contextmanager
def _serve(level: str, *, secret: str = ""):
    handler = type("_Handler", (_AuthStub,), {"level": level, "secret": secret})
    server = http.server.HTTPServer(("127.0.0.1", 0), handler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        yield f"http://127.0.0.1:{server.server_address[1]}"
    finally:
        server.shutdown()
        server.server_close()


@pytest.mark.parametrize("level", ["L1", "L2"])
def test_prelogin_branch_produces_a_jar(level: str, monkeypatch) -> None:
    # Pin the clock so harness and stub land in the same TOTP window.
    monkeypatch.setattr(engine.time, "time", lambda: 1234567890.0)
    spec = _spec(level)
    secret = _user_secret(spec) if level == "L2" else ""
    with _serve(level, secret=secret) as base:
        outcome = engine.attempt_prelogin(base, spec, "user")
    assert outcome.ok and outcome.jar
    assert Path(outcome.jar).exists()


def test_prelogin_rejects_unsupported_level(monkeypatch) -> None:
    with _serve("L1") as base:
        outcome = engine.attempt_prelogin(base, _spec("L3"), "user")
    assert not outcome.ok and "unsupported auth level" in outcome.diff


def test_prelogin_failure_is_distinct_from_no_auth() -> None:
    spec = _spec("L1")
    failed = engine.attempt_prelogin("http://127.0.0.1:1", spec, "user")
    assert not failed.ok and failed.jar is None

    anon = engine.attempt_prelogin("http://127.0.0.1:1", spec, "anon")
    assert anon.ok and anon.jar is None

    no_auth = engine.attempt_prelogin("http://127.0.0.1:1", _spec(None), "user")
    assert no_auth.ok and no_auth.jar is None


def test_prelogin_rejects_unseeded_role() -> None:
    with _serve("L1") as base:
        outcome = engine.attempt_prelogin(base, _spec("L1"), "service")
    assert not outcome.ok and "no seeded credential" in outcome.diff


def test_prelogin_fails_when_no_session_established() -> None:
    class _NoSession(_AuthStub):
        def do_GET(self):
            if self.path.split("?", 1)[0] == "/api/auth/me":
                return self._send(401, body={"error": "no session"})
            super().do_GET()

    handler = type("_H", (_NoSession,), {"level": "L1"})
    server = http.server.HTTPServer(("127.0.0.1", 0), handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        base = f"http://127.0.0.1:{server.server_address[1]}"
        outcome = engine.attempt_prelogin(base, _spec("L1"), "user")
    finally:
        server.shutdown()
        server.server_close()
    assert not outcome.ok and "did not establish a session" in outcome.diff


def test_prelogin_fails_when_me_returns_anon() -> None:
    # A 2xx /api/auth/me with no user is vacuous — confirm must reject it.
    class _AnonMe(_AuthStub):
        def do_GET(self):
            if self.path.split("?", 1)[0] == "/api/auth/me":
                return self._send(200, body={"username": None})
            super().do_GET()

    handler = type("_H", (_AnonMe,), {"level": "L1"})
    server = http.server.HTTPServer(("127.0.0.1", 0), handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        base = f"http://127.0.0.1:{server.server_address[1]}"
        outcome = engine.attempt_prelogin(base, _spec("L1"), "user")
    finally:
        server.shutdown()
        server.server_close()
    assert not outcome.ok and "did not identify the user" in outcome.diff


def test_prelogin_times_out_without_crashing(monkeypatch) -> None:
    def _boom(*args, **kwargs):
        raise subprocess.TimeoutExpired(cmd="curl", timeout=10)

    monkeypatch.setattr(engine, "_curl_post_json", _boom)
    outcome = engine.attempt_prelogin("http://127.0.0.1:1", _spec("L1"), "user")
    assert not outcome.ok and "timed out" in outcome.diff


def test_plan_rejects_unseeded_auth_role() -> None:
    plan = Plan(
        spec_id="auth-test",
        app_theme="store",
        pages=["home"],
        features=[
            PlanFeature(
                name="search",
                feature_kind="search",
                vuln="sql-injection",
                endpoints=[Endpoint(method="GET", path="/s", vulnerable=True)],
                auth_role="service",
            ),
        ],
    )
    with pytest.raises(PlanError, match="service"):
        plan._validate_against_spec(_spec("L1"))


# ── hard auth gate in the validation round ───────────────────────────────────


def _round(spec: Spec, monkeypatch, *, judge, exploit=None, plan=None):
    monkeypatch.setattr(pipeline_mod.verifier, "build_and_run", lambda *a, **k: _lab())
    removed: list[str] = []
    monkeypatch.setattr(
        pipeline_mod.verifier, "docker_rm", lambda cid: removed.append(cid)
    )
    monkeypatch.setattr(pipeline_mod, "judge_usability", judge)
    if exploit is not None:
        monkeypatch.setattr(pipeline_mod, "verify_exploit", exploit)
    feedback = asyncio.run(
        pipeline_mod._validate_round(
            spec,
            plan or _plan(),
            Path("/tmp/wd"),
            LoggingSink(),
            SpawnMeta(),
            image_tag="t:1",
            dirty={"search"},
        )
    )
    return feedback, removed


def test_gate_fails_round_and_skips_judges_on_auth_failure(monkeypatch) -> None:
    judged: list[str] = []

    async def _judge(spec, feature, *a, **k):  # pragma: no cover - must not run
        judged.append(feature.name)
        return UsabilityVerdict(ok=True)

    monkeypatch.setattr(
        pipeline_mod.verifier,
        "attempt_prelogin",
        lambda *a, **k: engine.PreloginOutcome(ok=False, diff="HTTP '401'"),
    )
    feedback, removed = _round(_spec("L2"), monkeypatch, judge=_judge)

    assert "authentication gate failed" in feedback["search"]
    assert judged == []
    assert removed == ["cid1"]


def test_gate_reuses_one_jar_per_role(monkeypatch) -> None:
    calls: list[str] = []
    judge_jars: list[str | None] = []
    exploit_jars: list[str | None] = []

    def _prelogin(base, spec, role):
        calls.append(role)
        return engine.PreloginOutcome(ok=True, jar="/tmp/jar-user")

    async def _judge(spec, feature, *a, cookie_jars=None, **k):
        judge_jars.append(cookie_jars.get(feature.verification_auth_role) if cookie_jars else None)
        return UsabilityVerdict(ok=True)

    async def _exploit(spec, feature, *a, cookie_jars=None, **k):
        exploit_jars.append(
            cookie_jars.get(feature.verification_auth_role) if cookie_jars else None
        )
        return ExploitVerdict(fired=True, matches_scenario=True)

    monkeypatch.setattr(pipeline_mod.verifier, "attempt_prelogin", _prelogin)
    feedback, _ = _round(_spec("L2"), monkeypatch, judge=_judge, exploit=_exploit)

    assert feedback == {}
    assert calls == ["user"]
    assert judge_jars == ["/tmp/jar-user"]
    assert exploit_jars == ["/tmp/jar-user"]


def test_gate_proves_auth_even_when_no_role_in_use(monkeypatch) -> None:
    # An L2 lab whose only live feature is anon still built an auth system; the gate
    # must prove it once via the default role, not skip.
    calls: list[str] = []

    def _prelogin(base, spec, role):
        calls.append(role)
        return engine.PreloginOutcome(ok=True, jar="/tmp/jar")

    async def _judge(spec, feature, *a, **k):
        return UsabilityVerdict(ok=True)

    async def _exploit(spec, feature, *a, **k):
        return ExploitVerdict(fired=True, matches_scenario=True)

    anon_plan = Plan(
        spec_id="auth-test",
        app_theme="store",
        pages=["home"],
        features=[
            PlanFeature(
                name="search",
                feature_kind="search",
                vuln="sql-injection",
                endpoints=[Endpoint(method="GET", path="/s", vulnerable=True)],
                auth_role="anon",
            ),
        ],
    )
    monkeypatch.setattr(pipeline_mod.verifier, "attempt_prelogin", _prelogin)
    feedback, _ = _round(
        _spec("L2"), monkeypatch, judge=_judge, exploit=_exploit, plan=anon_plan
    )
    assert feedback == {}
    assert calls == ["user"]


def test_primary_auth_role_prefers_admin_for_widest_coverage() -> None:
    def _feat(role: str) -> PlanFeature:
        return PlanFeature(
            name=f"f-{role}",
            feature_kind="list",
            vuln="none",
            endpoints=[Endpoint(method="GET", path=f"/{role}")],
            auth_role=role,
        )

    def _plan_with(*roles: str) -> Plan:
        return Plan(
            spec_id="x", app_theme="t", pages=["p"], features=[_feat(r) for r in roles]
        )

    assert _plan_with("user", "admin").primary_auth_role() == "admin"
    assert _plan_with("user").primary_auth_role() == "user"
    assert _plan_with("anon").primary_auth_role() is None


def test_gate_is_skipped_for_anon_labs(monkeypatch) -> None:
    calls: list[str] = []

    def _prelogin(*a, **k):  # pragma: no cover - must not run for anon
        calls.append("x")
        return engine.PreloginOutcome(ok=True)

    async def _judge(spec, feature, *a, **k):
        return UsabilityVerdict(ok=True)

    async def _exploit(spec, feature, *a, **k):
        return ExploitVerdict(fired=True, matches_scenario=True)

    monkeypatch.setattr(pipeline_mod.verifier, "attempt_prelogin", _prelogin)
    feedback, _ = _round(_spec(None), monkeypatch, judge=_judge, exploit=_exploit)

    assert feedback == {}
    assert calls == []


# ── sanity injects the jar only for L2 ───────────────────────────────────────


class _StopSanity(Exception):
    """Halts run_sanity right after it builds extra_env, before the agent runs."""


def _sanity_env(spec: Spec, monkeypatch) -> dict[str, str]:
    captured: dict[str, dict[str, str]] = {}
    monkeypatch.setattr(sanity_mod.verifier, "docker_build", lambda *a, **k: (True, "", ""))
    monkeypatch.setattr(
        sanity_mod.verifier, "docker_run_detached", lambda *a, **k: ("cid", 5000, "")
    )
    monkeypatch.setattr(
        sanity_mod.verifier, "wait_for_healthy_base", lambda *a, **k: ("http://lab", "")
    )
    monkeypatch.setattr(sanity_mod.verifier, "docker_rm", lambda *a, **k: None)
    monkeypatch.setattr(
        sanity_mod.verifier,
        "attempt_prelogin",
        lambda *a, **k: engine.PreloginOutcome(ok=True, jar="/tmp/jar"),
    )

    def _stage_options(*a, extra_env=None, **k):
        captured["extra_env"] = extra_env or {}
        raise _StopSanity()

    monkeypatch.setattr(sanity_mod, "stage_options", _stage_options)
    with pytest.raises(_StopSanity):
        asyncio.run(
            sanity_mod.run_sanity(
                spec,
                _plan(),
                Path("/tmp/wd"),
                LoggingSink(),
                SpawnMeta(),
                image_tag="t:1",
            )
        )
    return captured["extra_env"]


@pytest.mark.parametrize(
    "level,expect_jar",
    [("L1", False), ("L2", True), (None, False)],
)
def test_sanity_injects_jar_only_for_second_factor_levels(
    level: str | None, expect_jar: bool, monkeypatch
) -> None:
    env = _sanity_env(_spec(level), monkeypatch)
    assert ("ARENA_COOKIE_JAR" in env) is expect_jar


# ── manifest: totp_secret injected from spec, authoritative ──────────────────
_AGENT_STRAY_SECRET = "LEAKEDSECRETAAAA"


def _manifest_path(tmp_path: Path) -> Path:
    raw = {
        "spec_id": "auth-test",
        "name": "Auth Test",
        "artifacts": [
            {
                "type": "docker_image",
                "role": "backend",
                "image_tag": "img:tag",
                "container_port": 5000,
            }
        ],
        "credentials": [
            {
                "role": "user",
                "username": "user@ares.local",
                "password": "ArenaUserPass!1",
                "totp_secret": _AGENT_STRAY_SECRET,
            }
        ],
        "public_endpoints": ["GET /"],
        "terraform": {
            "module": "arena-monolithic",
            "vars": {
                "credentials": [
                    {
                        "role": "user",
                        "username": "user@ares.local",
                        "totp_secret": _AGENT_STRAY_SECRET,
                    }
                ]
            },
            "expected_outputs": [],
        },
        "workdir": str(tmp_path / "work"),
        "built_at": datetime.now(timezone.utc).isoformat(),
    }
    path = tmp_path / "manifest.json"
    path.write_text(json.dumps(raw), encoding="utf-8")
    return path


@pytest.fixture
def _stub_docker_inspect(monkeypatch):
    monkeypatch.setattr(
        manifest_mod.subprocess,
        "run",
        lambda *a, **k: SimpleNamespace(returncode=0, stdout=b"", stderr=b""),
    )


def test_manifest_injects_l2_totp_secret_authoritatively(
    tmp_path: Path, _stub_docker_inspect
) -> None:
    spec = _spec("L2")
    expected = _user_secret(spec)
    assert expected != _AGENT_STRAY_SECRET

    loaded = Manifest.load(_manifest_path(tmp_path), spec=spec)

    assert loaded.credentials[0].totp_secret == expected
    terraform_creds = loaded.terraform.vars["credentials"]
    assert terraform_creds[0]["totp_secret"] == expected
    dumped = loaded.model_dump_json()
    assert expected in dumped
    assert _AGENT_STRAY_SECRET not in dumped


def test_manifest_omits_totp_secret_for_non_l2(
    tmp_path: Path, _stub_docker_inspect
) -> None:
    loaded = Manifest.load(_manifest_path(tmp_path), spec=_spec("L1"))

    assert loaded.credentials[0].totp_secret is None
    terraform_creds = loaded.terraform.vars["credentials"]
    assert "totp_secret" not in terraform_creds[0]


def test_manifest_raises_when_l2_secret_not_injected(
    tmp_path: Path, _stub_docker_inspect
) -> None:
    # A typo'd username pops the secret; loading must fail loudly, not ship an unloggable cred.
    path = _manifest_path(tmp_path)
    raw = json.loads(path.read_text(encoding="utf-8"))
    raw["credentials"][0]["username"] = "typo@ares.local"
    path.write_text(json.dumps(raw), encoding="utf-8")

    with pytest.raises(manifest_mod.ManifestError, match="not injected"):
        Manifest.load(path, spec=_spec("L2"))
