"""Browser OAuth (Authorization Code + PKCE, loopback redirect) for the CLI.

Stdlib only. `get_access_token()` returns a bearer token, minting one via the
browser flow on first use and reusing / refreshing the cached token afterward.
Tokens are cached at `~/.config/arena/tokens.json` with 0600 permissions.
"""

import base64
import hashlib
import json
import logging
import os
import secrets
import time
import webbrowser
from collections.abc import Callable
from http.server import BaseHTTPRequestHandler, HTTPServer
from typing import cast
from urllib.error import HTTPError, URLError
from urllib.parse import parse_qs, urlencode, urlparse
from urllib.request import Request, urlopen

from . import settings

logger = logging.getLogger("arena")

EXPIRY_SKEW_SECONDS = 30
_HTTP_TIMEOUT_SECONDS = 30
LOGIN_TIMEOUT_SECONDS = 300


class AuthError(Exception):
    """Login / token-exchange failure surfaced to the CLI user."""


def pkce_challenge(verifier: str) -> str:
    digest = hashlib.sha256(verifier.encode("ascii")).digest()
    return base64.urlsafe_b64encode(digest).rstrip(b"=").decode("ascii")


def generate_pkce() -> tuple[str, str]:
    """`(code_verifier, code_challenge)` for the S256 PKCE flow."""
    verifier = base64.urlsafe_b64encode(secrets.token_bytes(32)).rstrip(b"=").decode("ascii")
    return verifier, pkce_challenge(verifier)


def load_tokens() -> dict[str, object] | None:
    path = settings.tokens_path()
    if not path.exists():
        return None
    try:
        loaded = json.loads(path.read_text(encoding="utf-8"))
    except (json.JSONDecodeError, OSError):
        return None
    return loaded if isinstance(loaded, dict) else None


def save_tokens(tokens: dict[str, object]) -> None:
    path = settings.tokens_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as handle:
        json.dump(tokens, handle)
    os.chmod(path, 0o600)


def clear_cache() -> None:
    settings.tokens_path().unlink(missing_ok=True)


def is_expired(tokens: dict[str, object], now: float, skew: float = EXPIRY_SKEW_SECONDS) -> bool:
    expires_at = tokens.get("expires_at")
    if not isinstance(expires_at, (int, float)):
        return True
    return now + skew >= expires_at


def _get_json(url: str) -> dict[str, object]:
    request = Request(url, headers={"Accept": "application/json"})
    try:
        with urlopen(request, timeout=_HTTP_TIMEOUT_SECONDS) as response:
            return _require_json_object(json.loads(response.read().decode("utf-8")), url)
    except (HTTPError, URLError) as exc:
        raise AuthError(f"cannot reach {url}: {exc}") from exc


def _post_form(url: str, form: dict[str, str]) -> dict[str, object]:
    data = urlencode(form).encode("ascii")
    request = Request(
        url,
        data=data,
        headers={"Content-Type": "application/x-www-form-urlencoded", "Accept": "application/json"},
    )
    try:
        with urlopen(request, timeout=_HTTP_TIMEOUT_SECONDS) as response:
            return _require_json_object(json.loads(response.read().decode("utf-8")), url)
    except HTTPError as exc:
        body = exc.read().decode("utf-8", "replace")
        raise AuthError(f"token endpoint returned {exc.code}: {body}") from exc
    except URLError as exc:
        raise AuthError(f"cannot reach token endpoint: {exc.reason}") from exc


def _require_json_object(parsed: object, url: str) -> dict[str, object]:
    if not isinstance(parsed, dict):
        raise AuthError(f"{url} returned {type(parsed).__name__} JSON, expected an object")
    return parsed


def discover_endpoints(issuer: str) -> dict[str, str]:
    doc = _get_json(f"{issuer}/.well-known/openid-configuration")
    try:
        return {
            "authorization_endpoint": str(doc["authorization_endpoint"]),
            "token_endpoint": str(doc["token_endpoint"]),
        }
    except KeyError as exc:
        raise AuthError(f"OIDC discovery document missing {exc}") from exc


def _cache_from_response(response: dict[str, object], token_endpoint: str, now: float) -> dict[str, object]:
    access_token = response.get("access_token")
    if not isinstance(access_token, str) or not access_token:
        raise AuthError("token response missing access_token")
    expires_in = response.get("expires_in", 0)
    expires_in = expires_in if isinstance(expires_in, (int, float)) else 0
    tokens: dict[str, object] = {
        "access_token": access_token,
        "expires_at": now + int(expires_in),
        "token_endpoint": token_endpoint,
    }
    refresh_token = response.get("refresh_token")
    if isinstance(refresh_token, str) and refresh_token:
        tokens["refresh_token"] = refresh_token
    return tokens


def refresh_tokens(
    token_endpoint: str, client_id: str, refresh_token: str, *, now: float | None = None
) -> dict[str, object]:
    now = time.time() if now is None else now
    response = _post_form(
        token_endpoint,
        {"grant_type": "refresh_token", "client_id": client_id, "refresh_token": refresh_token},
    )
    tokens = _cache_from_response(response, token_endpoint, now)
    tokens.setdefault("refresh_token", refresh_token)
    return tokens


class _LoopbackServer(HTTPServer):
    callback_query: dict[str, str] | None = None
    timed_out: bool = False

    def handle_timeout(self) -> None:
        self.timed_out = True


class _CallbackHandler(BaseHTTPRequestHandler):
    def do_GET(self) -> None:  # noqa: N802
        parsed = urlparse(self.path)
        query = {key: value[0] for key, value in parse_qs(parsed.query).items()}
        if parsed.path != "/callback" or not ("code" in query or "error" in query):
            self.send_response(404)
            self.end_headers()
            return
        cast(_LoopbackServer, self.server).callback_query = query
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.end_headers()
        body = _SUCCESS_PAGE if callback_succeeded(query) else _FAILURE_PAGE
        self.wfile.write(body)

    def log_message(self, *args: object) -> None:
        pass


def callback_succeeded(query: dict[str, str]) -> bool:
    return "code" in query and "error" not in query


_SUCCESS_PAGE = b"<html><body>ARENA login complete. You can close this tab.</body></html>"
_FAILURE_PAGE = b"<html><body>ARENA login failed. Return to the terminal for details.</body></html>"

_MIN_ACCEPT_SECONDS = 0.25


def _await_callback(
    server: _LoopbackServer, timeout: float, *, monotonic: Callable[[], float] = time.monotonic
) -> dict[str, str]:
    """Serve requests on the loopback port until the OAuth redirect arrives.
    Stray hits (favicon, preflight) are ignored. Each accept waits at most the
    time left to `deadline`, so the total wait is hard-bounded by `timeout`."""
    deadline = monotonic() + timeout
    while True:
        remaining = deadline - monotonic()
        if remaining <= 0:
            break
        server.timeout = max(remaining, _MIN_ACCEPT_SECONDS)
        server.callback_query = None
        server.timed_out = False
        server.handle_request()
        if server.timed_out:
            break
        if server.callback_query is not None:
            return server.callback_query
    raise AuthError("login timed out")


def login(*, issuer: str | None = None, client_id: str | None = None, now: float | None = None) -> dict[str, object]:
    now = time.time() if now is None else now
    issuer = issuer or settings.ARENA_OIDC_ISSUER
    client_id = client_id or settings.ARENA_OIDC_CLIENT_ID
    endpoints = discover_endpoints(issuer)

    verifier, challenge = generate_pkce()
    state = secrets.token_urlsafe(32)

    server = _LoopbackServer(("127.0.0.1", 0), _CallbackHandler)
    port = server.server_address[1]
    redirect_uri = f"http://127.0.0.1:{port}/callback"

    authorize_url = endpoints["authorization_endpoint"] + "?" + urlencode(
        {
            "response_type": "code",
            "client_id": client_id,
            "redirect_uri": redirect_uri,
            "scope": "openid email",
            "state": state,
            "code_challenge": challenge,
            "code_challenge_method": "S256",
        }
    )
    logger.info("Opening browser to sign in. If it doesn't open, visit:\n  %s", authorize_url)
    webbrowser.open(authorize_url)
    try:
        query = _await_callback(server, LOGIN_TIMEOUT_SECONDS)
    finally:
        server.server_close()

    if query.get("state") != state:
        raise AuthError("OAuth state mismatch — possible CSRF, aborting")
    code = query.get("code")
    if not code:
        raise AuthError(query.get("error_description") or query.get("error") or "no authorization code returned")

    response = _post_form(
        endpoints["token_endpoint"],
        {
            "grant_type": "authorization_code",
            "client_id": client_id,
            "code": code,
            "redirect_uri": redirect_uri,
            "code_verifier": verifier,
        },
    )
    return _cache_from_response(response, endpoints["token_endpoint"], now)


def _access_token(tokens: dict[str, object]) -> str:
    access = tokens.get("access_token")
    if not isinstance(access, str) or not access:
        raise AuthError("cached token is missing an access token")
    return access


def get_access_token(*, now: float | None = None) -> str:
    """A valid bearer token: reuse cache if unexpired, else refresh, else login."""
    now = time.time() if now is None else now
    tokens = load_tokens()

    if tokens and not is_expired(tokens, now):
        return _access_token(tokens)

    refresh_token = tokens.get("refresh_token") if tokens else None
    if isinstance(refresh_token, str) and refresh_token:
        cached_endpoint = tokens.get("token_endpoint") if tokens else None
        token_endpoint = (
            cached_endpoint
            if isinstance(cached_endpoint, str)
            else discover_endpoints(settings.ARENA_OIDC_ISSUER)["token_endpoint"]
        )
        try:
            refreshed = refresh_tokens(token_endpoint, settings.ARENA_OIDC_CLIENT_ID, refresh_token, now=now)
            save_tokens(refreshed)
            return _access_token(refreshed)
        except AuthError as exc:
            logger.debug("token refresh failed, falling back to browser login: %s", exc)

    fresh = login(now=now)
    save_tokens(fresh)
    return _access_token(fresh)
