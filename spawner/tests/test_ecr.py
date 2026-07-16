"""Tests for the ECR push backstop (arena.ecr)."""

from datetime import datetime, timezone

import pytest
from botocore.exceptions import ClientError

from arena import ecr
from arena.manifest import DockerArtifact, Manifest, TerraformSpec


ECR_TAG = "123456789012.dkr.ecr.us-west-2.amazonaws.com/arena/challenge:abc12345-deadbeef"


def test_is_ecr_distinguishes_remote_from_local() -> None:
    assert ecr._is_ecr(ECR_TAG) is True
    assert ecr._is_ecr("arena-local:abc12345-deadbeef") is False


def test_repo_and_tag_splits_on_host_and_final_colon() -> None:
    assert ecr._repo_and_tag(ECR_TAG) == ("arena/challenge", "abc12345-deadbeef")


def _manifest(image_tag: str) -> Manifest:
    return Manifest(
        spec_id="abc12345",
        name="t",
        artifacts=[DockerArtifact(role="backend", image_tag=image_tag, container_port=5000)],
        credentials=[],
        public_endpoints=["/"],
        goals=[],
        terraform=TerraformSpec(module="arena-monolithic", vars={}, expected_outputs=[]),
        workdir="/tmp/x",
        built_at=datetime.now(timezone.utc),
    )


class _FakeEcr:
    """describe_images succeeds once `present` flips true; counts push-or-not."""

    def __init__(self, present_after: int) -> None:
        self._calls = 0
        self._present_after = present_after

    def describe_images(self, **_kwargs):
        self._calls += 1
        if self._calls > self._present_after:
            return {"imageDetails": [{}]}
        raise ClientError({"Error": {"Code": "ImageNotFoundException"}}, "DescribeImages")


@pytest.fixture(autouse=True)
def _no_sleep(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(ecr.time, "sleep", lambda *_: None)


def test_local_only_image_is_skipped(monkeypatch: pytest.MonkeyPatch) -> None:
    called = False

    def _boom(*_a, **_k):
        nonlocal called
        called = True

    monkeypatch.setattr(ecr.boto3, "client", _boom)
    ecr.ensure_pushed(_manifest("arena-local:abc12345-deadbeef"))
    assert called is False  # never touches ECR for local runs


def test_already_pushed_needs_no_docker_push(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(ecr.boto3, "client", lambda *_a, **_k: _FakeEcr(present_after=0))
    pushes: list[list[str]] = []
    monkeypatch.setattr(ecr.subprocess, "run", lambda cmd, **_k: pushes.append(cmd))
    ecr.ensure_pushed(_manifest(ECR_TAG))
    assert pushes == []


def test_missing_then_pushed_succeeds(monkeypatch: pytest.MonkeyPatch) -> None:
    # Absent on first check, present after one push.
    monkeypatch.setattr(ecr.boto3, "client", lambda *_a, **_k: _FakeEcr(present_after=1))

    class _Ok:
        returncode = 0
        stderr = ""

    pushes: list[list[str]] = []
    monkeypatch.setattr(ecr.subprocess, "run", lambda cmd, **_k: (pushes.append(cmd), _Ok())[1])
    ecr.ensure_pushed(_manifest(ECR_TAG))
    assert pushes == [["docker", "push", ECR_TAG]]


def test_never_pushed_raises(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(ecr.boto3, "client", lambda *_a, **_k: _FakeEcr(present_after=99))

    class _Fail:
        returncode = 1
        stderr = "denied: requested access to the resource is denied"

    monkeypatch.setattr(ecr.subprocess, "run", lambda *_a, **_k: _Fail())
    with pytest.raises(RuntimeError, match="not in ECR after 3 push attempts"):
        ecr.ensure_pushed(_manifest(ECR_TAG), attempts=3)
