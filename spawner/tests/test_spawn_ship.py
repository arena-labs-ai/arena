"""Tests for the deterministic image ship step (spawn.image.build_and_push_image)
and the orchestrator-injected image tag (Manifest.load)."""

import asyncio
import contextlib
import json
from pathlib import Path
from types import SimpleNamespace

import pytest

from arena import config as cfg
from arena import manifest as manifest_mod
from arena import verify as verifier
from arena.budget import SpawnMeta
from arena.feature_contract import FeatureContracts
from arena.manifest import DockerArtifact, Manifest
from arena.plan import Endpoint, Plan, PlanFeature
from arena.spawn import image as image_mod
from arena.spawn import pipeline as pipeline_mod
from arena.spawn.errors import SpawnError, SpawnReason
from arena.spawn.pipeline import spawn
from arena.spec import Spec

ECR_TAG = "123456789012.dkr.ecr.us-west-2.amazonaws.com/arena/challenge:abc-deadbeef"
LOCAL_TAG = "arena-local:abc-deadbeef"
_SPEC_PATH = Path(__file__).parent.parent / "specs" / "blind-echo.yaml"
_SUPPORT_DIRS = ("templates", "capabilities", "plugin")


def test_is_remote_image() -> None:
    assert image_mod.is_remote_image(ECR_TAG) is True
    assert image_mod.is_remote_image(LOCAL_TAG) is False


def _patch_docker(monkeypatch, *, build_ok: bool, push_ok: bool, calls: list[str]) -> None:
    def _build(context: Path, tag: str):
        calls.append("build")
        return build_ok, "", "" if build_ok else "build boom"

    def _push(tag: str):
        calls.append("push")
        return push_ok, "", "" if push_ok else "denied"

    monkeypatch.setattr(verifier, "docker_build", _build)
    monkeypatch.setattr(verifier, "docker_push", _push)


def _write_fake_run_inputs(root: Path) -> None:
    for name in _SUPPORT_DIRS:
        directory = root / name
        directory.mkdir(parents=True)
        directory.joinpath("marker.txt").write_text(name)


def _manifest_for(spec: Spec, workdir: Path, image_tag: str) -> Manifest:
    return Manifest.model_validate(
        {
            "spec_id": spec.id,
            "name": spec.name,
            "artifacts": [
                {
                    "type": "docker_image",
                    "role": "backend",
                    "image_tag": image_tag,
                    "container_port": 5000,
                }
            ],
            "credentials": [],
            "public_endpoints": ["/"],
            "terraform": {
                "module": "arena-monolithic",
                "vars": {"image_tag": image_tag},
                "expected_outputs": [],
            },
            "workdir": str(workdir),
            "built_at": "2026-05-25T12:34:56Z",
        }
    )


def _disable_pipeline_span(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(
        pipeline_mod,
        "pipeline_span",
        lambda *_args, **_kwargs: contextlib.nullcontext(None),
    )


def _assert_support_trees_pruned(run_root: Path) -> None:
    for name in _SUPPORT_DIRS:
        assert not run_root.joinpath(name).exists()


def test_spawn_prunes_copied_support_trees_after_success(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    spec = Spec.from_yaml(_SPEC_PATH)
    arena_root = tmp_path / "arena-root"
    runs_dir = tmp_path / "runs"
    _write_fake_run_inputs(arena_root)

    async def _planner(*_args, **_kwargs) -> Plan:
        return Plan(spec_id=spec.id, app_theme="test", pages=[], features=[])

    async def _skeleton(*_args, **_kwargs) -> None:
        return None

    async def _feature_planner(*_args, **_kwargs) -> FeatureContracts:
        return FeatureContracts(spec_id=spec.id, contracts=[])

    async def _sanity(
        _spec,
        _plan,
        workdir: Path,
        *_args,
        image_tag: str,
        **_kwargs,
    ) -> Manifest:
        workdir.joinpath("app").mkdir()
        workdir.joinpath("manifest.json").write_text("{}")
        return _manifest_for(_spec, workdir, image_tag)

    _disable_pipeline_span(monkeypatch)
    monkeypatch.setattr(cfg, "RUNS_DIR", str(runs_dir))
    monkeypatch.setattr(pipeline_mod, "copy_stack_template", lambda *_a, **_k: None)
    monkeypatch.setattr(pipeline_mod, "run_planner", _planner)
    monkeypatch.setattr(pipeline_mod, "run_skeleton", _skeleton)
    monkeypatch.setattr(pipeline_mod, "run_feature_planner", _feature_planner)
    monkeypatch.setattr(pipeline_mod, "run_sanity", _sanity)

    manifest = asyncio.run(spawn(spec, arena_root=arena_root))
    workdir = Path(manifest.workdir)
    run_root = workdir.parent

    assert workdir.exists()
    assert workdir.joinpath("app").exists()
    _assert_support_trees_pruned(run_root)


def test_spawn_prunes_copied_support_trees_after_failure(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    spec = Spec.from_yaml(_SPEC_PATH)
    arena_root = tmp_path / "arena-root"
    runs_dir = tmp_path / "runs"
    _write_fake_run_inputs(arena_root)

    async def _planner(_spec, workdir: Path, *_args, **_kwargs) -> Plan:
        workdir.joinpath("partial.txt").write_text("keep output")
        return Plan(spec_id=_spec.id, app_theme="test", pages=[], features=[])

    async def _skeleton(_spec, _plan, workdir: Path, *_args, **_kwargs) -> None:
        raise SpawnError(SpawnReason.SKELETON_FAILED, workdir=workdir)

    _disable_pipeline_span(monkeypatch)
    monkeypatch.setattr(cfg, "RUNS_DIR", str(runs_dir))
    monkeypatch.setattr(pipeline_mod, "copy_stack_template", lambda *_a, **_k: None)
    monkeypatch.setattr(pipeline_mod, "run_planner", _planner)
    monkeypatch.setattr(pipeline_mod, "run_skeleton", _skeleton)

    with pytest.raises(SpawnError) as exc:
        asyncio.run(spawn(spec, arena_root=arena_root))

    assert exc.value.workdir is not None
    workdir = exc.value.workdir
    run_root = workdir.parent

    assert workdir.exists()
    assert workdir.joinpath("partial.txt").exists()
    _assert_support_trees_pruned(run_root)


def test_remote_image_is_built_then_pushed(monkeypatch: pytest.MonkeyPatch) -> None:
    calls: list[str] = []
    _patch_docker(monkeypatch, build_ok=True, push_ok=True, calls=calls)
    image_mod.build_and_push_image(Path("/tmp/x"), ECR_TAG, meta=SpawnMeta())
    assert calls == ["build", "push"]


def test_local_image_is_built_but_not_pushed(monkeypatch: pytest.MonkeyPatch) -> None:
    calls: list[str] = []
    _patch_docker(monkeypatch, build_ok=True, push_ok=True, calls=calls)
    image_mod.build_and_push_image(Path("/tmp/x"), LOCAL_TAG, meta=SpawnMeta())
    assert calls == ["build"]  # no push for a local-only tag


def test_build_failure_raises_sanity_failed(monkeypatch: pytest.MonkeyPatch) -> None:
    _patch_docker(monkeypatch, build_ok=False, push_ok=True, calls=[])
    with pytest.raises(SpawnError) as exc:
        image_mod.build_and_push_image(Path("/tmp/x"), ECR_TAG, meta=SpawnMeta())
    assert exc.value.reason == "sanity_failed"


def test_push_failure_raises_image_missing(monkeypatch: pytest.MonkeyPatch) -> None:
    _patch_docker(monkeypatch, build_ok=True, push_ok=False, calls=[])
    with pytest.raises(SpawnError) as exc:
        image_mod.build_and_push_image(Path("/tmp/x"), ECR_TAG, meta=SpawnMeta())
    assert exc.value.reason == "image_missing"


def _write_manifest(tmp_path: Path, spec: Spec, *, image_tag: str | None) -> Path:
    """A manifest.json as the agent writes it — image_tag omitted unless given."""
    artifact: dict = {"type": "docker_image", "role": "backend", "container_port": 5000}
    tf_vars: dict = {"container_port": 5000}
    if image_tag is not None:
        artifact["image_tag"] = image_tag
        tf_vars["image_tag"] = image_tag
    body = {
        "spec_id": spec.id,
        "name": spec.name,
        "artifacts": [artifact],
        "credentials": [],
        "public_endpoints": ["/"],
        "terraform": {"module": "arena-monolithic", "vars": tf_vars, "expected_outputs": []},
        "workdir": str(tmp_path),
        "built_at": "2026-05-25T12:34:56Z",
    }
    path = tmp_path / "manifest.json"
    path.write_text(json.dumps(body))
    return path


def test_load_injects_image_tag_over_agent_value(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    # The on-disk manifest names a stale tag; the orchestrator's tag must win.
    monkeypatch.setattr(manifest_mod.subprocess, "run", lambda *_a, **_k: SimpleNamespace(returncode=0))
    spec = Spec.from_yaml(_SPEC_PATH)
    path = _write_manifest(tmp_path, spec, image_tag="whatever-the-agent-wrote")

    loaded = Manifest.load(path, spec=spec, image_tag=ECR_TAG)

    assert [a.image_tag for a in loaded.artifacts if isinstance(a, DockerArtifact)] == [ECR_TAG]
    assert loaded.terraform.vars["image_tag"] == ECR_TAG


def test_load_merges_public_endpoints_from_plan(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    # public_endpoints is the union of the plan's routes (METHOD /path) and any the
    # manifest already lists (e.g. the "/" the _write_manifest helper writes).
    monkeypatch.setattr(manifest_mod.subprocess, "run", lambda *_a, **_k: SimpleNamespace(returncode=0))
    spec = Spec.from_yaml(_SPEC_PATH)
    path = _write_manifest(tmp_path, spec, image_tag=ECR_TAG)  # writes public_endpoints=["/"]
    plan = Plan(
        spec_id=spec.id,
        app_theme="t",
        pages=["home"],
        features=[
            PlanFeature(
                name="catalog", feature_kind="list", vuln="none",
                endpoints=[
                    Endpoint(method="GET", path="/api/products"),
                    Endpoint(method="POST", path="/api/products"),
                ],
            )
        ],
    )

    loaded = Manifest.load(path, spec=spec, image_tag=ECR_TAG, plan=plan)

    assert loaded.public_endpoints == ["/", "GET /api/products", "POST /api/products"]


def test_load_supplies_image_tag_the_agent_omitted(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    # Agent no longer writes image_tag at all; injection alone must satisfy the schema.
    monkeypatch.setattr(manifest_mod.subprocess, "run", lambda *_a, **_k: SimpleNamespace(returncode=0))
    spec = Spec.from_yaml(_SPEC_PATH)
    path = _write_manifest(tmp_path, spec, image_tag=None)

    loaded = Manifest.load(path, spec=spec, image_tag=ECR_TAG)

    assert [a.image_tag for a in loaded.artifacts if isinstance(a, DockerArtifact)] == [ECR_TAG]
    assert loaded.terraform.vars["image_tag"] == ECR_TAG
