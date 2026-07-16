"""Deterministic ECR backstop for the spawner runner.

Building, tagging, and pushing the challenge image is the sanity-check agent's
job (see skills/sanity-check-vuln-app). The agent is non-deterministic and has
shipped manifests naming an image_tag it built and tagged locally but never
pushed: `Manifest.load` only confirms the image exists *locally*, so the runner
wrote a `success` manifest for an image absent from ECR. The lab then provisions
fine but its ECS task dies with CannotPullContainerError → permanent 503.

This module is the trustworthy gate. After spawn() returns, the runner confirms
every ECR-backed image actually resolves in ECR, re-pushing the locally-built
image on a miss, and raises if it still can't be confirmed — so the task fails
loudly instead of reporting a success it didn't deliver.
"""

import logging
import subprocess
import time

import boto3
from botocore.exceptions import ClientError

from arena import config as cfg
from arena.manifest import DockerArtifact, Manifest

logger = logging.getLogger(__name__)


def _is_ecr(image_tag: str) -> bool:
    """ECR-backed tags carry a registry host (a dotted hostname). Local runs use
    a bare name like `arena-local` and are pushed nowhere — skip them."""
    registry = image_tag.split("/", 1)[0]
    return "." in registry


def _repo_and_tag(image_tag: str) -> tuple[str, str]:
    """`<host>/<repo>:<tag>` → (`<repo>`, `<tag>`)."""
    path = image_tag.split("/", 1)[1]
    repo, _, tag = path.rpartition(":")
    return repo, tag


def _in_ecr(ecr, repo: str, tag: str) -> bool:
    try:
        ecr.describe_images(repositoryName=repo, imageIds=[{"imageTag": tag}])
        return True
    except ClientError as err:
        if err.response["Error"]["Code"] == "ImageNotFoundException":
            return False
        raise


def ensure_pushed(manifest: Manifest, *, attempts: int = 3) -> None:
    """Confirm each ECR-backed image in the manifest resolves in ECR, re-pushing
    the locally-built image on a miss. Raises after `attempts` failed pushes — the
    agent's push silently no-op'd, or the local build is gone."""
    tags = [
        a.image_tag
        for a in manifest.artifacts
        if isinstance(a, DockerArtifact) and _is_ecr(a.image_tag)
    ]
    if not tags:
        return

    ecr = boto3.client("ecr", region_name=cfg.AWS_REGION)
    for image_tag in tags:
        repo, tag = _repo_and_tag(image_tag)
        pushed = _in_ecr(ecr, repo, tag)
        attempt = 0
        while not pushed and attempt < attempts:
            attempt += 1
            logger.warning(
                "%s absent from ECR (attempt %d/%d) — pushing locally-built image",
                image_tag, attempt, attempts,
            )
            push = subprocess.run(["docker", "push", image_tag], capture_output=True, text=True)
            if push.returncode != 0:
                logger.warning("docker push failed: %s", push.stderr.strip())
            time.sleep(min(2**attempt, 10))
            pushed = _in_ecr(ecr, repo, tag)
        if not pushed:
            raise RuntimeError(
                f"challenge image {image_tag} is not in ECR after {attempts} push "
                f"attempts — the build reported success but never pushed it"
            )
        logger.info("verified in ECR: %s", image_tag)
