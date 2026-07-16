"""Thin remote client for the hosted ARENA platform API. Stdlib only.

Drives the create → build → poll lifecycle against `ARENA_API_URL`, authenticating
each request with a bearer token from `auth.get_access_token()`. A 401 clears the
token cache and re-authenticates once before giving up.
"""

import json
import time
from collections.abc import Callable
from typing import TYPE_CHECKING
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen

from . import auth, settings

if TYPE_CHECKING:
    from ..spec import Spec

POLL_INTERVAL_SECONDS = 5
POLL_TIMEOUT_SECONDS = 1800
_TERMINAL_STATUSES = {"ready", "failed"}
_HTTP_TIMEOUT_SECONDS = 60
_API_PREFIX = "/api/v1"


class RemoteError(Exception):
    """A platform API call failed with a message fit to show the user."""


def _parse_body(raw: bytes) -> dict[str, object]:
    if not raw:
        return {}
    try:
        parsed = json.loads(raw.decode("utf-8"))
    except (json.JSONDecodeError, UnicodeDecodeError):
        return {}
    return parsed if isinstance(parsed, dict) else {}


def _send(method: str, url: str, token: str, body: dict[str, object] | None) -> tuple[int, dict[str, object]]:
    data = json.dumps(body).encode("utf-8") if body is not None else None
    headers = {"Authorization": f"Bearer {token}", "Accept": "application/json"}
    if data is not None:
        headers["Content-Type"] = "application/json"
    request = Request(url, data=data, method=method, headers=headers)
    try:
        with urlopen(request, timeout=_HTTP_TIMEOUT_SECONDS) as response:
            return response.status, _parse_body(response.read())
    except HTTPError as exc:
        return exc.code, _parse_body(exc.read())
    except URLError as exc:
        raise RemoteError(f"cannot reach {url}: {exc.reason}") from exc


def _raise_for_status(status: int, payload: dict[str, object]) -> None:
    if 200 <= status < 300:
        return
    if status == 401:
        raise RemoteError("authentication failed — run the command again to sign in")
    if status == 403 and payload.get("error") == "email_not_allowed":
        raise RemoteError(payload.get("message") or "Your email is not on the allowlist.")
    if status == 422:
        raise RemoteError(payload.get("message") or "the platform rejected the spec")
    if status >= 500:
        raise RemoteError(f"platform error (HTTP {status}); please retry later")
    raise RemoteError(payload.get("message") or payload.get("error") or f"request failed (HTTP {status})")


def _api(method: str, path: str, *, body: dict[str, object] | None = None) -> dict[str, object]:
    url = f"{settings.ARENA_API_URL}{_API_PREFIX}{path}"
    token = auth.get_access_token()
    status, payload = _send(method, url, token, body)
    if status == 401:
        auth.clear_cache()
        token = auth.get_access_token()
        status, payload = _send(method, url, token, body)
        if status == 401:
            auth.clear_cache()
    _raise_for_status(status, payload)
    return payload


def create_lab(spec: "Spec") -> dict[str, object]:
    """Create a draft lab from a validated `Spec`; returns the lab DTO."""
    return _api("POST", "/labs/from-spec", body=spec.model_dump(mode="json", by_alias=True))


def build_lab(lab_id: str) -> dict[str, object]:
    return _api("POST", f"/labs/{lab_id}/build")


def poll_lab(
    lab_id: str,
    *,
    interval: float = POLL_INTERVAL_SECONDS,
    timeout: float = POLL_TIMEOUT_SECONDS,
    report: Callable[[str], None] | None = None,
    sleep: Callable[[float], None] = time.sleep,
    monotonic: Callable[[], float] = time.monotonic,
) -> dict[str, object]:
    """Poll a lab until it reaches a terminal status. Returns the ready lab DTO;
    raises `RemoteError` with `lastBuildError` on failure or on timeout."""
    deadline = monotonic() + timeout
    last_reported: str | None = None
    while True:
        lab = _api("GET", f"/labs/{lab_id}")
        status = str(lab.get("status", ""))
        if report is not None and status != last_reported:
            report(status)
            last_reported = status
        if status in _TERMINAL_STATUSES:
            if status == "failed":
                raise RemoteError(lab.get("lastBuildError") or "lab build failed")
            return lab
        if monotonic() >= deadline:
            raise RemoteError(f"timed out after {timeout:.0f}s waiting for lab {lab_id} (last status: {status})")
        sleep(interval)
