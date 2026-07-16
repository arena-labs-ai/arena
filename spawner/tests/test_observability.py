"""Tests for `_optional_span`: an exception raised by the wrapped body must
propagate cleanly (the real error), while logfire's own setup failing degrades
to a no-op span — telemetry never breaks a spawn, and never masks a SpawnError
with `RuntimeError: generator didn't stop after throw()`."""

import sys
import types
from contextlib import contextmanager
from types import SimpleNamespace

import pytest

from arena import observability


def _fake_logfire(events: list) -> types.ModuleType:
    mod = types.ModuleType("logfire")

    @contextmanager
    def span(message, **_attrs):
        events.append(("enter", message))
        try:
            yield SimpleNamespace(set_attribute=lambda *a, **k: None)
        except BaseException:
            events.append(("exit-error", message))
            raise
        else:
            events.append(("exit-ok", message))

    mod.span = span  # type: ignore[attr-defined]
    return mod


def test_body_exception_propagates_not_masked(monkeypatch):
    events: list = []
    monkeypatch.setitem(sys.modules, "logfire", _fake_logfire(events))

    # The body's ValueError must come out as itself — not a RuntimeError about
    # the generator, and the span must see the exception on exit.
    with pytest.raises(ValueError, match="boom"):
        with observability._optional_span("m", {}):
            raise ValueError("boom")

    assert ("enter", "m") in events
    assert ("exit-error", "m") in events


def test_success_path_closes_span(monkeypatch):
    events: list = []
    monkeypatch.setitem(sys.modules, "logfire", _fake_logfire(events))

    with observability._optional_span("m", {}) as span:
        assert span is not None

    assert ("exit-ok", "m") in events


def test_logfire_setup_failure_degrades_to_none(monkeypatch):
    mod = types.ModuleType("logfire")

    def _boom(*_a, **_k):
        raise RuntimeError("logfire is down")

    mod.span = _boom  # type: ignore[attr-defined]
    monkeypatch.setitem(sys.modules, "logfire", mod)

    # A logfire failure degrades to a no-op span; the body still runs.
    ran = False
    with observability._optional_span("m", {}) as span:
        assert span is None
        ran = True
    assert ran


def test_missing_logfire_yields_none(monkeypatch):
    monkeypatch.setitem(sys.modules, "logfire", None)  # `import logfire` → ImportError
    with observability._optional_span("m", {}) as span:
        assert span is None
