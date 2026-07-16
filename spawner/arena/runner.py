"""ECS task entrypoint for the ARENA spawner.

Reads a spec from S3, runs the spawn loop, then writes the manifest (or an
error envelope) back to S3.  For SPA challenges, also packages the built
frontend assets into a tarball and uploads them so the terraform-runner can
later pick them up.  The task exits non-zero on failure so ECS marks it as
FAILED.

Required env vars:
    ARENA_S3_BUCKET  — S3 bucket used for control-plane data
    ARENA_SPEC_KEY   — S3 key of the spec JSON object (e.g. runs/<run_id>/spec.json)
    ARENA_RUN_ID     — opaque run identifier used to derive output keys
"""

import asyncio
import json
import logging
import subprocess
import sys
import tempfile
import traceback
from pathlib import Path

import boto3

from arena import config as cfg
from arena.ecr import ensure_pushed
from arena.logging_config import configure_logging
from arena.observability import configure_observability
from arena.spawn.errors import user_facing_message
from arena.spawn.pipeline import spawn
from arena.spec import Spec

logger = logging.getLogger(__name__)


def _s3():
    return boto3.client("s3", region_name=cfg.AWS_REGION)


def _upload_frontend_tarball(s3, *, bucket: str, run_id: str, workdir: str, frontend_dist: str) -> str:
    """Tar `<workdir>/<frontend_dist>` contents and upload to S3. Returns the key."""
    src = Path(workdir) / frontend_dist
    if not src.is_dir():
        raise RuntimeError(f"frontend_dist not found or not a directory: {src}")

    with tempfile.NamedTemporaryFile(suffix=".tar.gz", delete=False) as tmp:
        tarball = Path(tmp.name)
    subprocess.check_call(["tar", "-czf", str(tarball), "-C", str(src), "."])

    key = f"runs/{run_id}/frontend.tar.gz"
    with tarball.open("rb") as f:
        s3.put_object(Bucket=bucket, Key=key, Body=f, ContentType="application/gzip")
    tarball.unlink(missing_ok=True)
    return key


def _upload_solution(s3, *, bucket: str, run_id: str, workdir: str, solution_path: str) -> tuple[str, list[str]]:
    """Upload the run's solution to S3: solution.md (the scorer reads it) plus the
    structured solution.json the platform UI renders. Returns the solution.md key
    and the feature names that got a section."""
    src = Path(workdir) / solution_path
    key = f"runs/{run_id}/{src.name}"
    s3.put_object(
        Bucket=bucket,
        Key=key,
        Body=src.read_bytes(),
        ContentType="text/markdown",
    )
    features = _upload_solution_sections(s3, bucket=bucket, run_id=run_id, workdir=workdir)
    if features:
        logger.info("uploaded solution.json with %d section(s)", len(features))
    return key, features


def _strip_leading_heading(text: str, feature: str) -> str:
    """Drop a leading markdown heading that just repeats the feature name (the
    per-feature writeup opens with `## <feature.name>`, which would duplicate the
    accordion's own label). Cosmetic normalization, not structural parsing — a
    no-op when the first line isn't such a heading."""
    lines = text.split("\n")
    if lines and lines[0].lstrip("#").strip().casefold() == feature.casefold():
        lines = lines[1:]
        while lines and not lines[0].strip():
            lines.pop(0)
    return "\n".join(lines)


def _upload_solution_sections(s3, *, bucket: str, run_id: str, workdir: str) -> list[str]:
    """Upload a structured `solution.json` built from the discrete
    `solutions/<feature>.md` writeups, one entry per vuln feature:

        {"sections": [{"feature": "<name>", "markdown": "<writeup>"}, ...]}

    The platform renders one accordion per section directly — no parsing of the
    concatenated solution.md, whose layout is LLM-authored and arbitrary (see
    arena/cli.py). Returns the feature names included."""
    solutions_dir = Path(workdir) / "solutions"
    if not solutions_dir.is_dir():
        return []
    sections = []
    for md in sorted(solutions_dir.glob("*.md")):
        text = _strip_leading_heading(md.read_text(encoding="utf-8").strip(), md.stem).strip()
        if text:
            sections.append({"feature": md.stem, "markdown": text})
    if not sections:
        return []
    s3.put_object(
        Bucket=bucket,
        Key=f"runs/{run_id}/solution.json",
        Body=json.dumps({"sections": sections}, indent=2),
        ContentType="application/json",
    )
    return [s["feature"] for s in sections]


def _upload_screenshots(s3, *, bucket: str, run_id: str, workdir: str, valid_features: set[str]) -> list[str]:
    """Upload the usability judge's per-feature verification screenshots.

    The judge saves `<workdir>/usability/<feature>.png` while browsing each
    feature; we upload them to `runs/<run_id>/screenshots/<feature>.png` so the
    platform can show the shot beside that feature's solution section (matched by
    filename stem). Only screenshots whose stem is a real solution feature are
    uploaded — a stray or non-vuln-feature image has no section to attach to.
    Best-effort: a build may produce no usability screenshots (the UI judge can
    be skipped), so an absent dir is normal — we just return an empty list."""
    usability_dir = Path(workdir) / "usability"
    if not usability_dir.is_dir():
        return []
    keys: list[str] = []
    for png in sorted(usability_dir.glob("*.png")):
        if png.stat().st_size == 0:
            continue
        if png.stem not in valid_features:
            logger.warning(
                "skipping screenshot %s: not a solution feature (%s)",
                png.name,
                sorted(valid_features),
            )
            continue
        key = f"runs/{run_id}/screenshots/{png.name}"
        s3.put_object(
            Bucket=bucket,
            Key=key,
            Body=png.read_bytes(),
            ContentType="image/png",
        )
        keys.append(key)
    return keys


async def main() -> None:
    configure_logging()
    configure_observability()
    bucket = cfg.require("ARENA_S3_BUCKET", cfg.S3_BUCKET)
    spec_key = cfg.require("ARENA_SPEC_KEY", cfg.SPEC_KEY)
    run_id = cfg.require("ARENA_RUN_ID", cfg.RUN_ID)
    manifest_key = f"runs/{run_id}/manifest.json"

    s3 = _s3()

    logger.info("downloading spec from s3://%s/%s", bucket, spec_key)
    raw = s3.get_object(Bucket=bucket, Key=spec_key)["Body"].read()
    spec_data = json.loads(raw)
    spec = Spec.model_validate(spec_data)
    logger.info("spec loaded: %s (%s)", spec.id, spec.framework)

    arena_root = Path(__file__).parent.parent  # /arena inside the container
    wallclock = cfg.SPAWN_WALLCLOCK_SECONDS

    try:
        manifest = await spawn(
            spec,
            arena_root=arena_root,
            wallclock_seconds=wallclock,
        )
        await asyncio.to_thread(ensure_pushed, manifest)
        solution_task = asyncio.to_thread(
            _upload_solution,
            s3, bucket=bucket, run_id=run_id,
            workdir=manifest.workdir, solution_path=manifest.solution_path,
        )
        if manifest.terraform.module == "arena-api-spa":
            frontend_dist = manifest.terraform.vars.get("frontend_dist", "frontend/dist")
            frontend_task = asyncio.to_thread(
                _upload_frontend_tarball,
                s3, bucket=bucket, run_id=run_id,
                workdir=manifest.workdir, frontend_dist=frontend_dist,
            )
            frontend_key, (solution_key, features) = await asyncio.gather(frontend_task, solution_task)
            logger.info("uploaded frontend tarball to s3://%s/%s", bucket, frontend_key)
        else:
            solution_key, features = await solution_task
        logger.info("uploaded solution to s3://%s/%s", bucket, solution_key)
        # Verification screenshots are best-effort — never fail the run over them
        # (a build may produce none). Validated against the solution feature set
        # so only real features get an image.
        try:
            screenshot_keys = await asyncio.to_thread(
                _upload_screenshots,
                s3, bucket=bucket, run_id=run_id, workdir=manifest.workdir,
                valid_features=set(features),
            )
            if screenshot_keys:
                logger.info("uploaded %d verification screenshot(s)", len(screenshot_keys))
        except Exception as exc:  # noqa: BLE001
            logger.warning("screenshot upload failed (non-fatal): %s", exc)
        result = {
            "status": "success",
            "manifest": manifest.model_dump(mode="json"),
            "solution_key": solution_key,
        }
        logger.info("spawn succeeded, uploading manifest to s3://%s/%s", bucket, manifest_key)
    except Exception as exc:  # noqa: BLE001
        # `error`/`traceback` stay in S3 for diagnostics; `user_message` is the
        # translated, user-safe reason the pipeline surfaces to the UI.
        result = {
            "status": "error",
            "error": str(exc),
            "traceback": traceback.format_exc(),
            "user_message": user_facing_message(exc),
        }
        logger.error("spawn failed: %s", exc)

    s3.put_object(
        Bucket=bucket,
        Key=manifest_key,
        Body=json.dumps(result, indent=2),
        ContentType="application/json",
    )
    logger.info("result written to s3://%s/%s", bucket, manifest_key)

    if result["status"] == "error":
        sys.exit(1)


if __name__ == "__main__":
    asyncio.run(main())
