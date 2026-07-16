"""Unit tests for the remote CLI auth (PKCE, token cache, refresh/reuse). No
network: the token endpoint and browser flow are monkeypatched."""

import io
import stat

import pytest

from arena.remote import auth, settings


@pytest.fixture(autouse=True)
def _config_home(tmp_path, monkeypatch):
    monkeypatch.setenv("XDG_CONFIG_HOME", str(tmp_path))
    return tmp_path


def test_pkce_challenge_matches_rfc7636_vector():
    verifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"
    assert auth.pkce_challenge(verifier) == "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM"


def test_generate_pkce_roundtrips_and_is_url_safe():
    verifier, challenge = auth.generate_pkce()
    assert auth.pkce_challenge(verifier) == challenge
    assert "=" not in challenge and "+" not in challenge and "/" not in challenge


def test_token_cache_roundtrip_and_0600_perms():
    tokens = {"access_token": "abc", "refresh_token": "r", "expires_at": 123.0}
    auth.save_tokens(tokens)
    assert auth.load_tokens() == tokens
    mode = stat.S_IMODE(settings.tokens_path().stat().st_mode)
    assert mode == 0o600


def test_load_tokens_missing_returns_none():
    assert auth.load_tokens() is None


def test_clear_cache_removes_file():
    auth.save_tokens({"access_token": "abc", "expires_at": 1.0})
    auth.clear_cache()
    assert auth.load_tokens() is None


def test_is_expired_honors_skew_buffer():
    now = 1000.0
    assert auth.is_expired({"expires_at": now - 1}, now) is True
    assert auth.is_expired({"expires_at": now + auth.EXPIRY_SKEW_SECONDS - 1}, now) is True
    assert auth.is_expired({"expires_at": now + auth.EXPIRY_SKEW_SECONDS + 5}, now) is False
    assert auth.is_expired({}, now) is True


def test_get_access_token_reuses_unexpired_cache(monkeypatch):
    now = 1000.0
    auth.save_tokens({"access_token": "cached", "expires_at": now + 3600})
    monkeypatch.setattr(auth, "login", lambda **_: pytest.fail("login should not run"))
    monkeypatch.setattr(auth, "refresh_tokens", lambda *a, **k: pytest.fail("refresh should not run"))
    assert auth.get_access_token(now=now) == "cached"


def test_get_access_token_refreshes_when_expired(monkeypatch):
    now = 1000.0
    auth.save_tokens(
        {"access_token": "old", "refresh_token": "r1", "expires_at": now - 10, "token_endpoint": "https://kc/token"}
    )
    monkeypatch.setattr(auth, "login", lambda **_: pytest.fail("login should not run"))

    def fake_refresh(token_endpoint, client_id, refresh_token, *, now):
        assert (token_endpoint, refresh_token) == ("https://kc/token", "r1")
        return {"access_token": "fresh", "refresh_token": "r2", "expires_at": now + 300}

    monkeypatch.setattr(auth, "refresh_tokens", fake_refresh)
    assert auth.get_access_token(now=now) == "fresh"
    assert auth.load_tokens()["access_token"] == "fresh"


def test_get_access_token_falls_back_to_login_when_refresh_fails(monkeypatch):
    now = 1000.0
    auth.save_tokens(
        {"access_token": "old", "refresh_token": "bad", "expires_at": now - 10, "token_endpoint": "https://kc/token"}
    )

    def failing_refresh(*_a, **_k):
        raise auth.AuthError("refresh rejected")

    monkeypatch.setattr(auth, "refresh_tokens", failing_refresh)
    monkeypatch.setattr(auth, "login", lambda **_: {"access_token": "browser", "expires_at": now + 300})
    assert auth.get_access_token(now=now) == "browser"
    assert auth.load_tokens()["access_token"] == "browser"


def test_get_access_token_logs_in_when_no_cache(monkeypatch):
    now = 1000.0
    monkeypatch.setattr(auth, "login", lambda **_: {"access_token": "first", "expires_at": now + 300})
    assert auth.get_access_token(now=now) == "first"


def test_refresh_carries_over_refresh_token_when_omitted(monkeypatch):
    monkeypatch.setattr(auth, "_post_form", lambda *_a, **_k: {"access_token": "new", "expires_in": 300})
    tokens = auth.refresh_tokens("https://kc/token", "arena-cli", "keep-me", now=1000.0)
    assert tokens["access_token"] == "new"
    assert tokens["refresh_token"] == "keep-me"


def test_non_object_json_from_endpoint_raises_auth_error():
    with pytest.raises(auth.AuthError, match="expected an object"):
        auth._require_json_object(["not", "an", "object"], "https://kc/token")
    assert auth._require_json_object({"ok": True}, "https://kc/token") == {"ok": True}


def test_refresh_uses_new_refresh_token_when_present(monkeypatch):
    monkeypatch.setattr(
        auth, "_post_form", lambda *_a, **_k: {"access_token": "new", "refresh_token": "rotated", "expires_in": 300}
    )
    tokens = auth.refresh_tokens("https://kc/token", "arena-cli", "old", now=1000.0)
    assert tokens["refresh_token"] == "rotated"


class _FakeServer:
    """Stands in for the loopback HTTPServer: each handle_request applies the
    next scripted action to mutate callback_query / timed_out."""

    def __init__(self, actions):
        self.timeout = None
        self.callback_query = None
        self.timed_out = False
        self._actions = list(actions)

    def handle_request(self):
        self._actions.pop(0)(self)


def test_await_callback_ignores_stray_hit_then_returns_callback():
    def stray(server):
        server.callback_query = None

    def callback(server):
        server.callback_query = {"code": "the-code", "state": "s"}

    server = _FakeServer([stray, callback])
    clock = iter([0.0, 0.0, 1.0]).__next__
    assert auth._await_callback(server, timeout=5, monotonic=clock) == {"code": "the-code", "state": "s"}


def test_await_callback_times_out():
    def timeout(server):
        server.timed_out = True

    with pytest.raises(auth.AuthError, match="login timed out"):
        auth._await_callback(_FakeServer([timeout]), timeout=5)


def test_await_callback_hard_bounds_total_wait():
    windows = []

    def stray(server):
        windows.append(server.timeout)
        server.callback_query = None

    clock = iter([0.0, 0.0, 3.0, 6.0, 9.0, 12.0]).__next__
    with pytest.raises(auth.AuthError, match="login timed out"):
        auth._await_callback(_FakeServer([stray, stray, stray, stray]), timeout=10, monotonic=clock)
    assert windows == [10, 7, 4, 1]


def test_callback_succeeded_requires_code_and_no_error():
    assert auth.callback_succeeded({"code": "abc", "state": "s"}) is True
    assert auth.callback_succeeded({"error": "access_denied"}) is False
    assert auth.callback_succeeded({"code": "abc", "error": "weird"}) is False
    assert auth.callback_succeeded({"state": "s"}) is False


def _drive_callback(path: str) -> tuple[dict | None, bytes]:
    """Run _CallbackHandler.do_GET against an in-memory wfile without a socket."""
    handler = auth._CallbackHandler.__new__(auth._CallbackHandler)
    handler.path = path
    handler.requestline = f"GET {path} HTTP/1.1"
    handler.request_version = "HTTP/1.1"
    handler.command = "GET"
    handler.wfile = io.BytesIO()
    server = auth._LoopbackServer.__new__(auth._LoopbackServer)
    server.callback_query = None
    handler.server = server
    handler.do_GET()
    return server.callback_query, handler.wfile.getvalue()


def test_handler_renders_success_page_for_code_callback():
    query, body = _drive_callback("/callback?code=the-code&state=s")
    assert query == {"code": "the-code", "state": "s"}
    assert auth._SUCCESS_PAGE in body


def test_handler_renders_failure_page_for_error_callback():
    query, body = _drive_callback("/callback?error=access_denied&state=s")
    assert query == {"error": "access_denied", "state": "s"}
    assert auth._FAILURE_PAGE in body


def test_handler_ignores_bare_callback_probe():
    query, _body = _drive_callback("/callback")
    assert query is None
