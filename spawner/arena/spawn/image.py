import uuid
from pathlib import Path

from .. import config as cfg
from .. import verify as verifier
from ..budget import SpawnMeta
from ..spec import Spec
from .errors import DockerBuildError, DockerPushError, SpawnError, SpawnReason


def new_image_tag(spec: Spec) -> str:
    return f"{cfg.DOCKER_URI}:{spec.id}-{uuid.uuid4().hex[:8]}"


def is_remote_image(image_tag: str) -> bool:
    """A dotted registry host means we push to a registry; a bare name like
    `arena-local` stays on the local daemon (the `uv run arena` dev path)."""
    return "." in image_tag.split("/", 1)[0]


def build_and_push_image(workdir: Path, image_tag: str, *, meta: SpawnMeta) -> None:
    """Deterministically build the final image from the finalized app source and
    push it (registry-backed tags only). This — not the agent — is what
    guarantees the manifest's image_tag exists in the registry; the agent owning
    the push was the source of phantom-image 503s. The tag itself is pinned into
    the manifest by `Manifest.load`, so this and the manifest always agree."""
    ok, _out, err = verifier.docker_build(workdir / "app", image_tag)
    if not ok:
        raise SpawnError(
            SpawnReason.SANITY_FAILED, workdir=workdir, meta=meta
        ) from DockerBuildError(f"final docker build failed:\n{err[-2000:]}")
    if not is_remote_image(image_tag):
        return
    ok, _out, err = verifier.docker_push(image_tag)
    if not ok:
        raise SpawnError(
            SpawnReason.IMAGE_MISSING, workdir=workdir, meta=meta
        ) from DockerPushError(f"docker push failed for {image_tag}:\n{err[-2000:]}")
