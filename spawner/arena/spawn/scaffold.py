"""Deterministic, spec-driven scaffolding the orchestrator owns (not the LLM).

The skeleton agent used to copy the stack template into the workdir as its very
first step, but the spec already determines that copy completely, so the spawner
lays the templates down *before* the skeleton stage runs — the agent opens to a
populated `app/` and goes straight to configuring it.

Beyond copying the backend template, it lays down the curated SPA stacks too:
the resolved `spec.stack` says which template trees to copy and which Dockerfile
to activate, mirroring `scaffold-vuln-app/references/frontend-bundling.md`:

- backend template            → ``app/``
- multi-stage SPA frontend     → ``app/frontend/`` (+ ``Dockerfile.spa`` → ``Dockerfile``)
- static (vanilla) frontend    → ``app/<static_serve_dir>/`` (served as-is, no build)
"""

import logging
import shutil
from pathlib import Path

from ..spec import Spec
from ..stacks import DockerfileStrategy

logger = logging.getLogger("arena.scaffold")


class ScaffoldError(Exception):
    """A spec-determined template could not be materialized — e.g. a template
    directory is missing, or `app/` is already populated. Raised before the
    skeleton agent starts so the run fails fast rather than handing the agent a
    broken workdir."""


def copy_stack_template(spec: Spec, workdir: Path, templates_dir: Path) -> None:
    """Copy the resolved stack's template trees from `templates_dir` into
    `workdir/app/` ahead of the skeleton stage, and select the Dockerfile.

    `templates_dir` is the per-run `$ARENA_TEMPLATES_DIR` — one subdir per backend
    template plus the SPA frontend shells. Raises `ScaffoldError` if a required
    template directory is missing or `app/` already exists and is non-empty.
    """
    stack = spec.stack
    app_dir = workdir / "app"

    if app_dir.exists() and any(app_dir.iterdir()):
        raise ScaffoldError(f"refusing to copy template into non-empty app dir {app_dir}")

    # 1. Backend template → app/
    backend_src = templates_dir / stack.backend_template
    if not backend_src.is_dir():
        raise ScaffoldError(
            f"backend template not found for {stack.backend_template!r} "
            f"(looked in {backend_src})"
        )
    shutil.copytree(backend_src, app_dir, dirs_exist_ok=True)
    logger.info("scaffold: copied %s backend into %s", stack.backend_template, app_dir)

    frontend = stack.frontend_template
    if frontend is not None:
        frontend_src = templates_dir / frontend
        if not frontend_src.is_dir():
            raise ScaffoldError(
                f"frontend template not found for {frontend!r} (looked in {frontend_src})"
            )
        if stack.dockerfile_strategy == DockerfileStrategy.MULTISTAGE_SPA:
            # 2a. Frontend source → app/frontend/ (compiled inside docker build).
            shutil.copytree(frontend_src, app_dir / "frontend", dirs_exist_ok=True)
            # 3a. Activate the multi-stage Dockerfile (overwrites the single one).
            spa_dockerfile = app_dir / "Dockerfile.spa"
            if not spa_dockerfile.exists():
                raise ScaffoldError(
                    f"stack {stack.id.value} expects a Dockerfile.spa in "
                    f"{stack.backend_template!r} but none was found"
                )
            shutil.move(str(spa_dockerfile), str(app_dir / "Dockerfile"))
            logger.info("scaffold: copied %s frontend + activated SPA build", frontend)
        else:
            # 2b. Static (vanilla) frontend → app/<static_serve_dir>/, served
            # as-is by the backend (no build step).
            static_dir = app_dir / (stack.static_serve_dir or "static_assets")
            shutil.copytree(frontend_src, static_dir, dirs_exist_ok=True)
            logger.info("scaffold: copied %s frontend into %s", frontend, static_dir)

    # Drop the multi-stage Dockerfile variant when this stack doesn't use it
    # (a backend template may ship one for its SPA pairing); `docker build`
    # ignores it, but leaving it would be misleading.
    if stack.dockerfile_strategy != DockerfileStrategy.MULTISTAGE_SPA:
        stray = app_dir / "Dockerfile.spa"
        if stray.exists():
            stray.unlink()
