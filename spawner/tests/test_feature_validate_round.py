"""`_validate_round` attribution: a build failure blames the whole in-flight
`dirty` set (including skipped/errored features, so the build diff isn't dropped),
while a good build only judges built features (`dirty` minus `skip`)."""

from __future__ import annotations

import asyncio
from types import SimpleNamespace

from arena.spawn import pipeline as pipeline_mod
from arena.verify import Lab
from tests.conftest import feature_plan


def _validate(tmp_path, plan, *, dirty, skip) -> dict[str, str]:
    return asyncio.run(
        pipeline_mod._validate_round(
            SimpleNamespace(id="spec1", identity=SimpleNamespace(auth_strength=None)),
            plan,
            tmp_path,
            SimpleNamespace(),
            pipeline_mod.SpawnMeta(),
            image_tag="tag",
            dirty=dirty,
            skip=skip,
        )
    )


def test_validate_round_build_failure_blames_pending_features(
    monkeypatch, tmp_path
) -> None:
    # A build failure must be attributed to every in-flight feature, including the
    # skipped one, so the build diff reaches its next round — not dropped.
    plan, _contracts = feature_plan([("a", False), ("b", False)])
    monkeypatch.setattr(
        pipeline_mod.verifier,
        "build_and_run",
        lambda workdir, spec, image_tag: Lab(
            ok=False, base=None, cid=None, diff="build boom"
        ),
    )
    result = _validate(tmp_path, plan, dirty={"a", "b"}, skip=frozenset({"b"}))
    assert result == {"a": "build boom", "b": "build boom"}


def test_validate_round_build_ok_skips_unbuilt_features(monkeypatch, tmp_path) -> None:
    # On a good build, a skipped (errored/retired) feature is not judged.
    plan, _contracts = feature_plan([("a", False), ("b", False)])
    judged: list[str] = []

    async def _judge(spec, feature, *args, **kwargs):
        judged.append(feature.name)
        return SimpleNamespace(ok=True)

    monkeypatch.setattr(
        pipeline_mod.verifier,
        "build_and_run",
        lambda workdir, spec, image_tag: Lab(
            ok=True, base="http://x", cid="cid", host_port=1
        ),
    )
    monkeypatch.setattr(pipeline_mod.verifier, "docker_rm", lambda cid: None)
    monkeypatch.setattr(pipeline_mod, "judge_usability", _judge)

    result = _validate(tmp_path, plan, dirty={"a", "b"}, skip=frozenset({"b"}))
    assert result == {}
    assert judged == ["a"]
