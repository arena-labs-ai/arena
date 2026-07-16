import json
import shutil
import subprocess
from datetime import datetime
from pathlib import Path
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, model_validator

from .plan import Plan
from .spec import Spec
from .stacks import TerraformModule


class ManifestError(Exception):
    pass


class ManifestCredential(BaseModel):
    """A shipped credential. `totp_secret` is the L2 provisioning secret, injected
    authoritatively from the spec in `Manifest.load` (not written by the agent);
    None for other levels."""

    model_config = ConfigDict(extra="ignore")

    role: Literal["admin", "user", "service"]
    username: str
    password: str
    totp_secret: str | None = None


def _apply_spec_totp_secrets(raw: dict[str, Any], spec: Spec) -> None:
    """Overwrite each credential's totp_secret with the authoritative spec value.
    Drops (never nulls) the key when absent: terraform credentials is
    list(map(string)), so a null breaks apply."""
    secret_by_cred: dict[tuple[object, object], str | None] = {
        (cred.role, cred.username): cred.totp_secret for cred in spec.credentials
    }

    def _inject(entries: Any) -> None:
        if not isinstance(entries, list):
            return
        for entry in entries:
            if not isinstance(entry, dict):
                continue
            secret = secret_by_cred.get((entry.get("role"), entry.get("username")))
            if secret is not None:
                entry["totp_secret"] = secret
            else:
                entry.pop("totp_secret", None)

    _inject(raw.get("credentials"))
    terraform = raw.get("terraform")
    if isinstance(terraform, dict) and isinstance(terraform.get("vars"), dict):
        _inject(terraform["vars"].get("credentials"))

    seeded_roles = {role for (role, _), secret in secret_by_cred.items() if secret}
    top_level = raw.get("credentials")
    if isinstance(top_level, list):
        for entry in top_level:
            if (
                isinstance(entry, dict)
                and entry.get("role") in seeded_roles
                and not entry.get("totp_secret")
            ):
                raise ManifestError(
                    f"L2 totp_secret not injected for credential {entry.get('role')!r}/"
                    f"{entry.get('username')!r} — does its role/username match the spec?"
                )


class DockerArtifact(BaseModel):
    type: Literal["docker_image"] = "docker_image"
    role: Literal["backend", "frontend"]
    image_tag: str
    container_port: int
    healthcheck: str = "/"


class StaticSiteArtifact(BaseModel):
    type: Literal["static_site"] = "static_site"
    role: Literal["frontend"] = "frontend"
    source_path: str
    build_cmd: str


Artifact = DockerArtifact | StaticSiteArtifact


class TerraformSpec(BaseModel):
    module: TerraformModule
    vars: dict[str, Any]
    expected_outputs: list[str]


class Manifest(BaseModel):
    spec_id: str
    name: str
    artifacts: list[Artifact]
    credentials: list[ManifestCredential]
    entry_point: str = "/"
    public_endpoints: list[str]
    solution_path: str = "solution.md"
    terraform: TerraformSpec
    workdir: str
    built_at: datetime
    sdk_metadata: dict[str, Any] = {}
    # Names tolerated under the vuln/supporting pass-ratio gates; empty on a clean run.
    degraded_features: list[str] = []

    @model_validator(mode="after")
    def _check_minimums(self) -> "Manifest":
        if not self.artifacts:
            raise ValueError("manifest must have at least one artifact")
        docker_artifacts = [a for a in self.artifacts if isinstance(a, DockerArtifact)]
        if not docker_artifacts:
            raise ValueError("manifest must have at least one docker_image artifact")
        return self

    @classmethod
    def load(
        cls,
        path: Path,
        *,
        spec: Spec,
        image_tag: str | None = None,
        plan: Plan | None = None,
    ) -> "Manifest":
        raw = json.loads(path.read_text(encoding="utf-8"))
        if plan is not None:
            # public_endpoints is the union of every route the plan enumerates and
            # any the manifest already lists (e.g. skeleton infra routes the plan
            # doesn't), in "METHOD /path" wire form (the platform consumes list[str]).
            derived = {e.wire() for f in plan.features for e in f.endpoints}
            existing = set(raw.get("public_endpoints") or [])
            raw["public_endpoints"] = sorted(derived | existing)
        if image_tag is not None:
            # The orchestrator owns the image tag end-to-end — it builds and pushes
            # under exactly this tag. Inject it so a manifest can never name an image
            # the agent merely transcribed (a typo there was a phantom-image 503).
            for artifact in raw.get("artifacts", []):
                if artifact.get("type") == "docker_image":
                    artifact["image_tag"] = image_tag
            raw.setdefault("terraform", {}).setdefault("vars", {})["image_tag"] = (
                image_tag
            )
        _apply_spec_totp_secrets(raw, spec)
        manifest = cls.model_validate(raw)

        if manifest.spec_id != spec.id:
            raise ManifestError(
                f"spec_id mismatch: manifest has {manifest.spec_id!r}, expected {spec.id!r}"
            )

        for artifact in manifest.artifacts:
            if isinstance(artifact, DockerArtifact):
                result = subprocess.run(
                    ["docker", "image", "inspect", artifact.image_tag],
                    capture_output=True,
                )
                if result.returncode != 0:
                    raise ManifestError(f"docker image not found: {artifact.image_tag}")

        return manifest

    def cleanup(self) -> None:
        for artifact in self.artifacts:
            if isinstance(artifact, DockerArtifact):
                subprocess.run(
                    ["docker", "rmi", "-f", artifact.image_tag],
                    capture_output=True,
                )
        workdir = Path(self.workdir)
        if workdir.exists():
            shutil.rmtree(workdir)
