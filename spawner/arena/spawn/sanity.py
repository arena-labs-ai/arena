import asyncio
import time
from pathlib import Path

from .. import config as cfg
from .. import verify as verifier
from ..budget import SpawnMeta
from ..manifest import DockerArtifact, Manifest
from ..plan import Plan
from ..progress import ProgressSink
from ..prompts import _SANITY_SYSTEM_APPEND, render_sanity_prompt
from ..spec import Spec
from .errors import DockerBuildError, DockerRunError, SpawnError, SpawnReason
from .image import build_and_push_image
from .stage import classify_stage_error, run_agent_stage, stage_options
from .usability import gather_out_of_scope


async def run_sanity(
    spec: Spec,
    plan: Plan,
    workdir: Path,
    sink: ProgressSink,
    meta: SpawnMeta,
    *,
    image_tag: str,
    sanity_pass: int = 0,
    prior_pass_notes: str | None = None,
) -> Manifest:
    # Start a container the sanity agent can curl.
    ok, _build_out, build_err = verifier.docker_build(workdir / "app", image_tag)
    if not ok:
        raise SpawnError(
            SpawnReason.SANITY_FAILED, workdir=workdir, meta=meta
        ) from DockerBuildError(
            f"docker build failed before sanity:\n{build_err[-2000:]}"
        )

    name = f"arena-sanity-{spec.id[:20]}-{int(time.time())}"
    cid, port, run_err = verifier.docker_run_detached(
        image_tag, name, container_port=spec.port
    )
    if cid is None or port is None:
        if cid:
            verifier.docker_rm(cid)
        raise SpawnError(
            SpawnReason.SANITY_FAILED, workdir=workdir, meta=meta
        ) from DockerRunError(f"docker run failed before sanity: {run_err}")

    lab_url, base_err = verifier.wait_for_healthy_base(
        cid, spec.port, port, timeout_s=40.0
    )
    if lab_url is None:
        verifier.docker_rm(cid)
        raise SpawnError(
            SpawnReason.SANITY_FAILED, workdir=workdir, meta=meta
        ) from DockerRunError(
            f"lab container did not become reachable before sanity: {base_err}"
        )

    # L2's TOTP can't be hand-driven in a browser; L1/anon sign in through the UI.
    extra_env = {"ARENA_LAB_URL": lab_url, "ARENA_IMAGE_TAG": image_tag}
    if spec.identity.auth_strength == "L2":
        role = plan.primary_auth_role() or "user"
        outcome = await asyncio.to_thread(verifier.attempt_prelogin, lab_url, spec, role)
        # Fail loudly here rather than let the sanity agent hand-drive an uncompletable TOTP.
        if not outcome.ok or not outcome.jar:
            raise SpawnError(
                SpawnReason.SANITY_FAILED,
                workdir=workdir,
                meta=meta,
                detail=f"L2 sanity pre-auth as {role!r} failed: {outcome.diff}",
            )
        extra_env["ARENA_COOKIE_JAR"] = outcome.jar

    options = stage_options(
        workdir=workdir,
        spec=spec,
        stage_skill="sanity-check-vuln-app",
        extra_skills=["verify-browser"],
        allowed_tools=["Read", "Write", "Edit", "Bash", "Glob", "Grep"],
        disallowed_tools=["WebFetch", "WebSearch"],
        max_turns=cfg.SANITY_MAX_TURNS,
        system_append=_SANITY_SYSTEM_APPEND,
        extra_env=extra_env,
    )

    manifest_path = workdir / "manifest.json"

    def _validate() -> Manifest:
        return Manifest.load(
            manifest_path, spec=spec, image_tag=image_tag, plan=plan
        )

    try:
        manifest, _ = await run_agent_stage(
            spec_id=spec.id,
            stage_name="sanity",
            options=options,
            initial_prompt=render_sanity_prompt(
                spec,
                plan,
                workdir=workdir,
                lab_url=lab_url,
                image_tag=image_tag,
                usability_notes=gather_out_of_scope(workdir),
                sanity_pass=sanity_pass,
                prior_pass_notes=prior_pass_notes,
            ),
            validate=_validate,
            sink=sink,
            max_fixups=cfg.SANITY_MAX_FIXUPS,
            wallclock_seconds=cfg.SANITY_WALLCLOCK_SECONDS,
            workdir=workdir,
            meta=meta,
            classify_error=lambda exc: classify_stage_error(exc, prefix="sanity"),
            wallclock_reason=SpawnReason.SANITY_WALLCLOCK,
        )
    finally:
        verifier.docker_rm(cid)

    docker_artifacts = [a for a in manifest.artifacts if isinstance(a, DockerArtifact)]
    if len(docker_artifacts) != 1:
        raise SpawnError(SpawnReason.SANITY_FAILED, workdir=workdir, meta=meta) from ValueError(
            f"deterministic ship expects exactly one docker image, got {len(docker_artifacts)} "
            "(multi-image modules like arena-api-ssr aren't supported)"
        )
    with meta.phase("image"):
        build_and_push_image(workdir, image_tag, meta=meta)
    return manifest
