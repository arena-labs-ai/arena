"""Verification engine: deterministic checks the orchestrator runs between
agent stages. The package is split by concern:

- `docker`  — `subprocess.run` wrappers for the docker CLI.
- `engine`  — high-level `verify_skeleton` build/health check plus
  `build_and_run` / `prelogin_cookie_jar`, which the feature loop uses to stand
  up one shared container and pre-authenticate the agentic usability judge.

This `__init__.py` re-exports the public surface so existing callers can keep
doing `from arena import verify as verifier`.
"""
from .docker import (
    docker_build,
    docker_exec_capture,
    docker_push,
    docker_rm,
    docker_run_detached,
    wait_for_healthy_base,
)
from .engine import (
    Lab,
    PreloginOutcome,
    VerifyResult,
    attempt_prelogin,
    browser_available,
    build_and_run,
    prelogin_cookie_jar,
    totp,
    verify_skeleton,
)

__all__ = [
    "docker_build",
    "docker_push",
    "docker_run_detached",
    "docker_rm",
    "docker_exec_capture",
    "wait_for_healthy_base",
    "verify_skeleton",
    "build_and_run",
    "browser_available",
    "prelogin_cookie_jar",
    "attempt_prelogin",
    "totp",
    "Lab",
    "PreloginOutcome",
    "VerifyResult",
]
