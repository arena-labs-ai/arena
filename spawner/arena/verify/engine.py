"""High-level verification flows.

`verify_skeleton` confirms the scaffolded app builds and serves
`/api/health`. `build_and_run` builds the image and starts a container the
caller shares — the agentic usability judge and exploit verifier drive it,
and `prelogin_cookie_jar` pre-authenticates so they can skip the login.

Every failure path goes through `_fail()` which logs at error level
before returning, per `agent_docs/code_review_rules.md`.
"""

import base64
import hashlib
import hmac
import json
import logging
import shutil
import struct
import subprocess
import tempfile
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

from ..spec import CredentialSpec, Spec
from .docker import (
    container_logs,
    docker_build,
    docker_rm,
    docker_run_detached,
    expose_lab,
    probe_page,
)


logger = logging.getLogger("arena.verify")


@dataclass
class VerifyResult:
    ok: bool
    diff: str = ""
    image_tag: str | None = None
    container_id: str | None = None
    host_port: int | None = None
    stdout: str = ""
    stderr: str = ""


@dataclass
class Lab:
    """A built + running lab container the caller owns teardown for, so several
    checks can share one build. On failure the container is already removed."""
    ok: bool
    base: str | None = None
    cid: str | None = None
    host_port: int | None = None
    image_tag: str | None = None
    diff: str = ""


def _fail(diff: str, **kwargs: Any) -> VerifyResult:
    """Log + return a failing VerifyResult so every failure path is traceable."""
    logger.error("verify: %s", diff.splitlines()[0] if diff else "<no detail>")
    return VerifyResult(ok=False, diff=diff, **kwargs)


def _lab_fail(diff: str, *, image_tag: str | None = None) -> Lab:
    """Log + return a failing Lab; the container (if started) is already removed."""
    logger.error("verify: %s", diff.splitlines()[0] if diff else "<no detail>")
    return Lab(ok=False, diff=diff, image_tag=image_tag)


def browser_available() -> bool:
    """True when the `agent-browser` CLI is on PATH. Callers skip the usability
    stage when it is absent so verification never false-fails for missing tooling."""
    return shutil.which("agent-browser") is not None


def _tail(text: str, lines: int) -> str:
    parts = text.splitlines()
    return "\n".join(parts[-lines:]) if len(parts) > lines else text


# ── verify_skeleton ─────────────────────────────────────────────────────────


def verify_skeleton(workdir: Path, spec: Spec, image_tag: str) -> VerifyResult:
    """Build the skeleton image, run it, confirm /api/health responds. The
    container is stopped before returning — the verifier owns its lifecycle."""
    app_dir = workdir / "app"
    if not app_dir.exists():
        return _fail(f"app/ directory not found at {app_dir}")

    ok, build_out, build_err = docker_build(app_dir, image_tag)
    if not ok:
        return _fail(
            f"docker build failed:\n{_tail(build_err, 60)}",
            stdout=build_out, stderr=build_err,
        )

    name = f"arena-skel-{spec.id[:20]}-{int(time.time())}"
    cid, port, run_err = docker_run_detached(image_tag, name, container_port=spec.port)
    if cid is None or port is None:
        if cid:
            docker_rm(cid)
        return _fail(
            f"docker run / port lookup failed:\n{_tail(run_err, 30)}",
            image_tag=image_tag, container_id=cid, stderr=run_err,
        )

    try:
        base, err = expose_lab(cid, spec.port, port, timeout_s=40.0)
        if base is None:
            logs = container_logs(cid)
            return _fail(
                f"/api/health did not become reachable ({err})\n"
                f"--- last container logs ---\n{_tail(logs, 60)}",
                image_tag=image_tag, container_id=cid, host_port=port, stderr=err,
            )
        # For SPA stacks the backend must also serve the compiled frontend at /.
        # Catches "API up but the SPA bundle wasn't built / served" — the exact
        # failure mode the multi-stage build risks.
        if spec.deployment_model == "api_spa":
            probe = probe_page(base, "/")
            if not probe.served:
                logs = container_logs(cid)
                return _fail(
                    f"SPA root / did not serve a page (status={probe.status}, "
                    f"body_len={probe.body_len}, err={probe.error}); the frontend "
                    f"bundle is missing or not served.\n"
                    f"--- last container logs ---\n{_tail(logs, 60)}",
                    image_tag=image_tag, container_id=cid, host_port=port, stderr=probe.error,
                )
        return VerifyResult(
            ok=True, image_tag=image_tag, container_id=cid, host_port=port,
            diff="health ok",
        )
    finally:
        docker_rm(cid)


# ── build_and_run ───────────────────────────────────────────────────────────


def build_and_run(workdir: Path, spec: Spec, image_tag: str) -> Lab:
    """Build the image and start a container, returning a reachable base URL. The
    container is left running for the caller to share across checks and tear down."""
    app_dir = workdir / "app"
    if not app_dir.exists():
        return _lab_fail(f"app/ directory not found at {app_dir}", image_tag=image_tag)

    ok, _build_out, build_err = docker_build(app_dir, image_tag)
    if not ok:
        return _lab_fail(
            f"docker build failed:\n{_tail(build_err, 60)}", image_tag=image_tag
        )

    name = f"arena-feat-{spec.id[:14]}-{feature_safe(image_tag)}-{int(time.time())}"
    cid, port, run_err = docker_run_detached(image_tag, name, container_port=spec.port)
    if cid is None or port is None:
        if cid:
            docker_rm(cid)
        return _lab_fail(
            f"docker run / port lookup failed:\n{_tail(run_err, 30)}", image_tag=image_tag
        )

    base, err = expose_lab(cid, spec.port, port, timeout_s=40.0)
    if base is None:
        logs = container_logs(cid)
        docker_rm(cid)
        return _lab_fail(
            f"container did not become healthy: {err}\n--- logs ---\n{_tail(logs, 60)}",
            image_tag=image_tag,
        )
    return Lab(
        ok=True, base=base, cid=cid, host_port=port, image_tag=image_tag, diff="health ok"
    )


def feature_safe(image_tag: str) -> str:
    """A short, docker-name-safe token derived from the image tag."""
    tail = image_tag.rsplit(":", 1)[-1]
    return "".join(c for c in tail if c.isalnum() or c in "-_")[:14] or "run"


# ── prelogin ─────────────────────────────────────────────────────────────────
# Paths pinned to the technique prose in capabilities/identity/auth-strength/<level>/.
_LOGIN_PATH = "/api/auth/login"
_MFA_PATH = "/api/auth/mfa"
_SESSION_PATH = "/api/auth/me"


@dataclass
class PreloginOutcome:
    """One prelogin attempt. `ok` covers both a completed flow (`jar` set) and no
    auth needed (`jar` None); not `ok` means the flow failed (`diff` explains)."""

    ok: bool
    jar: str | None = None
    diff: str = ""


def totp(secret: str, *, at: float | None = None, period: int = 30, digits: int = 6) -> str:
    """RFC 6238 TOTP with the defaults both sides pin: HMAC-SHA1, 6 digits, 30s
    period, base32 secret. `at` is Unix seconds (defaults to now)."""
    key = base64.b32decode(secret.strip().upper() + "=" * (-len(secret.strip()) % 8))
    counter = int((time.time() if at is None else at) // period)
    mac = hmac.new(key, struct.pack(">Q", counter), hashlib.sha1).digest()
    offset = mac[-1] & 0x0F
    truncated = struct.unpack(">I", mac[offset : offset + 4])[0] & 0x7FFFFFFF
    return str(truncated % (10**digits)).zfill(digits)


def prelogin_cookie_jar(base: str, spec: Spec, auth_role: str | None) -> str | None:
    """Best-effort pre-auth for a judge/sanity stage: sign in as `auth_role` and
    return a curl cookie-jar path to inject, or None when no auth is needed or
    login failed (the stage then signs in through the UI itself)."""
    return attempt_prelogin(base, spec, auth_role).jar


def attempt_prelogin(base: str, spec: Spec, auth_role: str | None) -> PreloginOutcome:
    """One real sign-in attempt for the hard gate; no retries, so a failed sign-in
    never hammers the login endpoint."""
    result = _login_and_save_cookies(base, spec, auth_role)
    if result is None:
        return PreloginOutcome(ok=True)
    if isinstance(result, str):
        return PreloginOutcome(ok=True, jar=result)
    return PreloginOutcome(ok=False, diff=result.diff)


def _new_jar(spec_id: str) -> str:
    handle = tempfile.NamedTemporaryFile(
        prefix=f"arena-jar-{spec_id}-", suffix=".txt", delete=False,
    )
    handle.close()
    return handle.name


def _curl_post_json(
    jar: str, url: str, payload: dict[str, str]
) -> tuple[int, str, str]:
    """POST JSON, persisting and sending cookies through `jar`. Sends the
    same-origin `Origin` a browser's sign-in fetch would. Returns
    `(returncode, http_status, body)`."""
    parts = urlsplit(url)
    proc = subprocess.run(
        [
            "curl", "-s", "-k", "-w", "\n%{http_code}", "-c", jar, "-b", jar,
            "-X", "POST",
            "-H", "Content-Type: application/json",
            "-H", f"Origin: {parts.scheme}://{parts.netloc}",
            "-d", json.dumps(payload),
            url,
        ],
        capture_output=True, text=True, timeout=15,
    )
    body, _, status = proc.stdout.rpartition("\n")
    return proc.returncode, status.strip(), body


def _curl_get(jar: str, url: str) -> tuple[int, str, str]:
    proc = subprocess.run(
        ["curl", "-s", "-k", "-w", "\n%{http_code}", "-c", jar, "-b", jar, url],
        capture_output=True, text=True, timeout=15,
    )
    body, _, status = proc.stdout.rpartition("\n")
    return proc.returncode, status.strip(), body


def _login_and_save_cookies(
    base: str, spec: Spec, auth_role: str | None,
) -> str | VerifyResult | None:
    """Sign in as the seeded `auth_role` user. Returns the jar path on success,
    None when no auth was needed, or a failing VerifyResult — confirmed via
    `GET /api/auth/me` so a cookieless 2xx doesn't pass."""
    if not auth_role or auth_role == "anon" or not spec.credentials:
        return None

    creds = next((c for c in spec.credentials if c.role == auth_role), None)
    if creds is None:
        return _fail(
            f"pre-login: no seeded credential for role {auth_role!r} "
            f"(seeded roles: {[c.role for c in spec.credentials]})"
        )

    jar = _new_jar(spec.id)
    level = spec.identity.auth_strength
    try:
        if level == "L1":
            result: str | VerifyResult = _login_password(base, creds, jar)
        elif level == "L2":
            result = _login_totp(base, creds, jar)
        else:
            # L3/L4 are out of scope; fail clearly rather than silently signing in as L1.
            result = _fail(f"pre-login: unsupported auth level {level!r}")
        if isinstance(result, str):
            confirmed = _confirm_session(base, creds, jar)
            if confirmed is not None:
                result = confirmed
    except subprocess.TimeoutExpired as exc:
        # A hung login must fail the round, not crash the whole spawn.
        result = _fail(f"pre-login as {creds.role!r} timed out after {exc.timeout}s")

    if isinstance(result, str):
        return result
    Path(jar).unlink(missing_ok=True)
    return result


def _confirm_session(base: str, creds: CredentialSpec, jar: str) -> VerifyResult | None:
    """Prove the jar holds a real session: GET /api/auth/me must be 2xx AND name the
    signed-in user, so a lab that 2xxs with an anonymous/empty body can't pass."""
    code, status, body = _curl_get(jar, f"{base}{_SESSION_PATH}")
    if code != 0 or not status.startswith("2"):
        return _fail(
            f"pre-login as {creds.role!r} did not establish a session: "
            f"GET {_SESSION_PATH} returned curl exit {code}, HTTP {status!r}"
        )
    if creds.username not in body:
        return _fail(
            f"pre-login as {creds.role!r}: GET {_SESSION_PATH} was {status} but did not "
            f"identify the user (expected {creds.username!r} in the response body)"
        )
    return None


def _login_password(base: str, creds: CredentialSpec, jar: str) -> str | VerifyResult:
    """L1: POST username/password to /api/auth/login → session cookie."""
    code, status, _ = _curl_post_json(
        jar, f"{base}{_LOGIN_PATH}",
        {"username": creds.username, "password": creds.password},
    )
    if code != 0 or not status.startswith("2"):
        return _fail(
            f"pre-login as {creds.role!r} failed: curl exit {code}, HTTP {status!r}"
        )
    return jar


def _login_totp(base: str, creds: CredentialSpec, jar: str) -> str | VerifyResult:
    """L2: password, then a computed RFC 6238 TOTP as the second factor."""
    code, status, _ = _curl_post_json(
        jar, f"{base}{_LOGIN_PATH}",
        {"username": creds.username, "password": creds.password},
    )
    if code != 0 or not status.startswith("2"):
        return _fail(
            f"L2 pre-login step 1 (password) as {creds.role!r} failed: "
            f"curl exit {code}, HTTP {status!r}"
        )
    if not creds.totp_secret:
        return _fail(
            f"L2 pre-login as {creds.role!r} has no totp_secret in the spec creds"
        )
    code, status, _ = _curl_post_json(
        jar, f"{base}{_MFA_PATH}",
        {"username": creds.username, "code": totp(creds.totp_secret)},
    )
    if code != 0 or not status.startswith("2"):
        return _fail(
            f"L2 pre-login step 2 (totp) as {creds.role!r} failed: "
            f"curl exit {code}, HTTP {status!r}"
        )
    return jar


__all__ = [
    "VerifyResult",
    "Lab",
    "PreloginOutcome",
    "verify_skeleton",
    "build_and_run",
    "browser_available",
    "prelogin_cookie_jar",
    "attempt_prelogin",
    "totp",
]
