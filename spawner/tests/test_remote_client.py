"""Unit tests for the thin remote client. The HTTP transport and token
provider are monkeypatched — no network."""

import pytest

from arena.remote import client


class _FakeSpec:
    def model_dump(self, **_kwargs):
        return {"name": "L", "exploits": [], "flavor": {"theme": "blog_cms"}}


class _Transport:
    """Scripted replacement for `client._send`: returns queued (status, payload)
    responses and records each call."""

    def __init__(self, responses):
        self.responses = list(responses)
        self.calls = []

    def __call__(self, method, url, token, body):
        self.calls.append((method, url, token, body))
        return self.responses.pop(0)


@pytest.fixture(autouse=True)
def _fixed_token(monkeypatch):
    monkeypatch.setattr(client.auth, "get_access_token", lambda: "tok")
    monkeypatch.setattr(client.auth, "clear_cache", lambda: None)


def _install(monkeypatch, responses):
    transport = _Transport(responses)
    monkeypatch.setattr(client, "_send", transport)
    return transport


def test_create_build_poll_to_ready(monkeypatch):
    transport = _install(
        monkeypatch,
        [
            (201, {"id": "lab1", "status": "draft"}),
            (202, {"id": "lab1", "status": "building"}),
            (200, {"id": "lab1", "status": "building"}),
            (200, {"id": "lab1", "status": "ready"}),
        ],
    )
    created = client.create_lab(_FakeSpec())
    assert created["id"] == "lab1"
    client.build_lab("lab1")
    final = client.poll_lab("lab1", interval=0, sleep=lambda _s: None, monotonic=lambda: 0.0)
    assert final["status"] == "ready"

    methods_paths = [(method, url) for method, url, _t, _b in transport.calls]
    assert methods_paths[0] == ("POST", f"{client.settings.ARENA_API_URL}/api/v1/labs/from-spec")
    assert methods_paths[1] == ("POST", f"{client.settings.ARENA_API_URL}/api/v1/labs/lab1/build")
    assert methods_paths[2][0] == "GET"


def test_poll_to_failed_surfaces_last_build_error(monkeypatch):
    _install(monkeypatch, [(200, {"status": "failed", "lastBuildError": "scaffold blew up"})])
    with pytest.raises(client.RemoteError, match="scaffold blew up"):
        client.poll_lab("lab1", sleep=lambda _s: None, monotonic=lambda: 0.0)


def test_poll_times_out(monkeypatch):
    _install(monkeypatch, [(200, {"status": "building"}), (200, {"status": "building"})])
    clock = iter([0.0, 0.0, 100.0])
    with pytest.raises(client.RemoteError, match="timed out"):
        client.poll_lab("lab1", timeout=10, sleep=lambda _s: None, monotonic=lambda: next(clock))


def test_401_clears_cache_and_reauths_once(monkeypatch):
    cleared = []
    monkeypatch.setattr(client.auth, "clear_cache", lambda: cleared.append(True))
    tokens = iter(["stale", "fresh"])
    monkeypatch.setattr(client.auth, "get_access_token", lambda: next(tokens))
    transport = _install(monkeypatch, [(401, {}), (201, {"id": "lab1", "status": "draft"})])

    created = client.create_lab(_FakeSpec())
    assert created["id"] == "lab1"
    assert cleared == [True]
    assert [token for _m, _u, token, _b in transport.calls] == ["stale", "fresh"]


def test_401_twice_raises_and_clears_the_rejected_token(monkeypatch):
    cleared = []
    monkeypatch.setattr(client.auth, "clear_cache", lambda: cleared.append(True))
    monkeypatch.setattr(client.auth, "get_access_token", lambda: "tok")
    _install(monkeypatch, [(401, {}), (401, {})])
    with pytest.raises(client.RemoteError, match="authentication failed"):
        client.build_lab("lab1")
    assert cleared == [True, True]


def test_422_surfaces_server_message(monkeypatch):
    _install(monkeypatch, [(422, {"error": "invalid_config", "message": "sql-injection L4 is not available yet."})])
    with pytest.raises(client.RemoteError, match="not available yet"):
        client.create_lab(_FakeSpec())


def test_403_email_not_allowed_message(monkeypatch):
    _install(monkeypatch, [(403, {"error": "email_not_allowed", "message": "Your email is not on the allowlist."})])
    with pytest.raises(client.RemoteError, match="allowlist"):
        client.create_lab(_FakeSpec())


def test_5xx_clear_error(monkeypatch):
    _install(monkeypatch, [(503, {})])
    with pytest.raises(client.RemoteError, match="platform error"):
        client.build_lab("lab1")
