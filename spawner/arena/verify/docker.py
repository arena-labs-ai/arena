"""Thin wrappers around the docker CLI used by the verification engine.

Every wrapper is `subprocess.run`-based and returns plain tuples — no
exceptions on non-zero exit. Callers branch on the returncode/stderr and
decide whether to retry, log, or fail. The engine treats these as IO
primitives, not as a Docker SDK.
"""

import subprocess
import time
import urllib.error
import urllib.request
from dataclasses import dataclass
from pathlib import Path


def docker_build(context: Path, tag: str) -> tuple[bool, str, str]:
    proc = subprocess.run(
        ["docker", "build", "-t", tag, str(context)],
        capture_output=True, text=True,
    )
    return proc.returncode == 0, proc.stdout, proc.stderr


def docker_push(tag: str) -> tuple[bool, str, str]:
    proc = subprocess.run(
        ["docker", "push", tag],
        capture_output=True, text=True,
    )
    return proc.returncode == 0, proc.stdout, proc.stderr


def docker_run_detached(
    tag: str, name: str, container_port: int = 5000,
) -> tuple[str | None, int | None, str]:
    proc = subprocess.run(
        ["docker", "run", "-d", "--rm", "--name", name, "-P", tag],
        capture_output=True, text=True,
    )
    if proc.returncode != 0:
        return None, None, proc.stderr
    cid = proc.stdout.strip()

    inspect = subprocess.run(
        ["docker", "port", cid, str(container_port)],
        capture_output=True, text=True,
    )
    if inspect.returncode != 0:
        docker_rm(cid)
        return cid, None, inspect.stderr
    # `docker port` emits one line per published binding (IPv4 + IPv6); both
    # point at the same host port, so the first line is enough.
    line = inspect.stdout.splitlines()[0] if inspect.stdout.strip() else ""
    port = None
    if ":" in line:
        port = int(line.rsplit(":", 1)[1])
    return cid, port, ""


def docker_rm(cid: str) -> None:
    subprocess.run(["docker", "rm", "-f", cid], capture_output=True)


def docker_exec_capture(cid: str, *cmd: str) -> tuple[int, str, str]:
    proc = subprocess.run(
        ["docker", "exec", cid, *cmd],
        capture_output=True, text=True,
    )
    return proc.returncode, proc.stdout, proc.stderr


def container_logs(cid: str, tail: int = 200) -> str:
    proc = subprocess.run(
        ["docker", "logs", "--tail", str(tail), cid],
        capture_output=True, text=True,
    )
    return (proc.stdout or "") + (proc.stderr or "")


def wait_for_http(url: str, timeout_s: float = 30.0) -> tuple[bool, str]:
    """Poll `url` until it responds with 2xx-4xx (anything that says the app
    booted, including auth-required 401/403) or `timeout_s` elapses."""
    deadline = time.monotonic() + timeout_s
    last_err = ""
    while time.monotonic() < deadline:
        try:
            with urllib.request.urlopen(url, timeout=2) as resp:
                if 200 <= resp.status < 500:
                    return True, ""
        except (urllib.error.URLError, urllib.error.HTTPError, ConnectionError, OSError) as exc:
            last_err = repr(exc)
        time.sleep(0.5)
    return False, last_err


def _inspect_field(cid: str, fmt: str) -> str | None:
    proc = subprocess.run(["docker", "inspect", "-f", fmt, cid], capture_output=True, text=True)
    if proc.returncode != 0:
        return None
    val = proc.stdout.split()
    return val[0] if val else None


def candidate_bases(cid: str, container_port: int, host_port: int) -> list[str]:
    """Base URLs the spawner might reach the lab container at, most-specific
    first. In docker-in-docker (spawner is a bridge container talking to the
    host daemon) the published `host_port` lives in the host's netns, not the
    spawner's — so 127.0.0.1:host_port fails. The container's bridge IP (same
    docker network) and the bridge gateway (host-published port) do work. Local
    dev is the reverse, so we keep 127.0.0.1 as a fallback and let the health
    probe pick whichever actually answers."""
    bases: list[str] = []
    ip = _inspect_field(cid, "{{range .NetworkSettings.Networks}}{{.IPAddress}} {{end}}")
    if ip:
        bases.append(f"http://{ip}:{container_port}")
    gw = _inspect_field(cid, "{{range .NetworkSettings.Networks}}{{.Gateway}} {{end}}")
    if gw:
        bases.append(f"http://{gw}:{host_port}")
    bases.append(f"http://127.0.0.1:{host_port}")
    return bases


@dataclass
class PageProbe:
    """Outcome of fetching a page. `served` is the headline result: a 2xx with a
    non-empty body — i.e. the SPA bundle (or server-rendered page) is actually
    being served at the path, not just that the API process is up."""

    served: bool
    status: int  # HTTP status, or 0 if the request never connected
    body_len: int
    error: str = ""


def probe_page(base: str, path: str = "/", *, timeout: float = 3.0) -> PageProbe:
    """GET `base + path` and report whether it served a real page (2xx + body)."""
    try:
        with urllib.request.urlopen(base + path, timeout=timeout) as resp:
            body = resp.read()
            served = 200 <= resp.status < 300 and len(body) > 0
            return PageProbe(served=served, status=resp.status, body_len=len(body))
    except (urllib.error.URLError, urllib.error.HTTPError, ConnectionError, OSError) as exc:
        return PageProbe(served=False, status=0, body_len=0, error=f"{base}{path}: {exc!r}")


def wait_for_healthy_base(
    cid: str, container_port: int, host_port: int, *, path: str = "/api/health", timeout_s: float = 40.0,
) -> tuple[str | None, str]:
    """Poll every candidate base at `path` until one answers 2xx-4xx; return
    that base (no trailing slash) so the caller uses a reachable URL for the
    health check, login, exploit, and sanity stages alike."""
    bases = candidate_bases(cid, container_port, host_port)
    deadline = time.monotonic() + timeout_s
    last_err = ""
    while time.monotonic() < deadline:
        for base in bases:
            try:
                with urllib.request.urlopen(base + path, timeout=2) as resp:
                    if 200 <= resp.status < 500:
                        return base, ""
            except (urllib.error.URLError, urllib.error.HTTPError, ConnectionError, OSError) as exc:
                last_err = f"{base}{path}: {exc!r}"
        time.sleep(0.5)
    return None, f"tried {bases}; last error {last_err}"
