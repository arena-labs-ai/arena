"""The overall spawn wallclock: past the limit, `spawn()` fails with
`spawn_timeout`, keeps the workdir and the stage records gathered so far, and
tears down in-flight agent sessions and the validation container."""

import asyncio
import contextlib
import importlib
from collections.abc import AsyncIterator
from pathlib import Path
from types import SimpleNamespace

import dotenv
import pytest

from arena import agent as agent_mod
from arena import config as cfg
from arena.budget import StageRecord
from arena.feature_contract import FeatureContracts
from arena.plan import Plan
from arena.spawn import pipeline as pipeline_mod
from arena.spawn.errors import Category, SpawnError, SpawnReason
from arena.spec import Spec
from arena.verify import Lab
from tests.conftest import feature_plan

_SPEC_PATH = Path(__file__).parent.parent / "specs" / "blind-echo.yaml"
_TINY_LIMIT = 1


@pytest.fixture
def spec() -> Spec:
    return Spec.from_yaml(_SPEC_PATH)


@pytest.fixture
def cleanups(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> list[str]:
    """Stub the run-root/span/docker seams around `spawn()`; returns the record
    of `_best_effort_cleanup` calls."""
    calls: list[str] = []
    arena_root = tmp_path / "arena-root"
    for name in ("templates", "capabilities", "plugin"):
        (arena_root / name).mkdir(parents=True)
    monkeypatch.setattr(cfg, "RUNS_DIR", str(tmp_path / "runs"))
    monkeypatch.setattr(
        pipeline_mod, "pipeline_span", lambda *_a, **_k: contextlib.nullcontext(None)
    )
    monkeypatch.setattr(
        pipeline_mod, "phase_span", lambda *_a, **_k: contextlib.nullcontext()
    )
    monkeypatch.setattr(pipeline_mod, "copy_stack_template", lambda *_a, **_k: None)
    monkeypatch.setattr(
        pipeline_mod, "_best_effort_cleanup", lambda: calls.append("cleanup")
    )
    return calls


def _spawn(spec: Spec, tmp_path: Path, wallclock_seconds: int | None) -> SpawnError:
    with pytest.raises(SpawnError) as exc:
        asyncio.run(
            pipeline_mod.spawn(
                spec,
                arena_root=tmp_path / "arena-root",
                wallclock_seconds=wallclock_seconds,
            )
        )
    return exc.value


def test_default_limit_is_three_hours_and_env_overrides(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.delenv("ARENA_WALLCLOCK_SECONDS", raising=False)
    monkeypatch.setattr(dotenv, "load_dotenv", lambda *_a, **_k: False)
    try:
        assert importlib.reload(cfg).SPAWN_WALLCLOCK_SECONDS == 10800
        monkeypatch.setenv("ARENA_WALLCLOCK_SECONDS", "42")
        assert importlib.reload(cfg).SPAWN_WALLCLOCK_SECONDS == 42
    finally:
        monkeypatch.undo()
        importlib.reload(cfg)


def test_slow_stage_hits_spawn_timeout_with_partial_records(
    spec: Spec,
    cleanups: list[str],
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    async def _planner(_spec, workdir: Path, _sink, meta, *_a, **_k) -> Plan:
        meta.record(StageRecord(stage="planner", turns=3, cost_usd=0.5))
        workdir.joinpath("plan.json").write_text("{}")
        return Plan(spec_id=_spec.id, app_theme="test", pages=[], features=[])

    async def _slow_skeleton(*_a, **_k) -> None:
        await asyncio.sleep(60)

    monkeypatch.setattr(pipeline_mod, "run_planner", _planner)
    monkeypatch.setattr(pipeline_mod, "run_skeleton", _slow_skeleton)
    monkeypatch.setattr(cfg, "SPAWN_WALLCLOCK_SECONDS", _TINY_LIMIT)

    error = _spawn(spec, tmp_path, None)

    assert error.reason is SpawnReason.SPAWN_TIMEOUT
    assert error.reason.category is Category.LIMIT
    assert error.meta is not None
    assert [record.stage for record in error.meta.stages] == ["planner"]
    assert error.workdir is not None
    assert error.workdir.joinpath("plan.json").exists()
    assert cleanups == ["cleanup"]


class _HangingClient:
    """A `ClaudeSDKClient` stand-in whose session never finishes; records when the
    session is closed."""

    closed: list[str] = []

    def __init__(self, options: object) -> None:
        self.options = options

    async def __aenter__(self) -> "_HangingClient":
        return self

    async def __aexit__(self, *_exc: object) -> None:
        _HangingClient.closed.append("session")

    async def query(self, _prompt: str) -> None:
        return None

    async def receive_response(self) -> AsyncIterator[None]:
        await asyncio.sleep(60)
        yield None


def test_timeout_mid_validation_stops_sessions_and_removes_container(
    spec: Spec,
    cleanups: list[str],
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    plan, contracts = feature_plan([("search", True)])
    removed: list[str] = []
    _HangingClient.closed = []

    async def _planner(*_a, **_k) -> Plan:
        return plan

    async def _skeleton(*_a, **_k) -> None:
        return None

    async def _feature_planner(*_a, **_k) -> FeatureContracts:
        return contracts

    async def _author(*_a, **_k) -> str:
        return "sid"

    async def _hanging_judge(spec_, feature, workdir, sink, meta, **_k) -> None:
        await agent_mod.run_with_validation(
            spec_id=spec_.id,
            options=SimpleNamespace(),
            initial_prompt="judge",
            validate=lambda: None,
            sink=sink,
        )

    monkeypatch.setattr(pipeline_mod, "run_planner", _planner)
    monkeypatch.setattr(pipeline_mod, "run_skeleton", _skeleton)
    monkeypatch.setattr(pipeline_mod, "run_feature_planner", _feature_planner)
    monkeypatch.setattr(pipeline_mod, "apply_dependencies", lambda *_a: None)
    monkeypatch.setattr(pipeline_mod, "load_scenario", lambda _f: ("s", None))
    monkeypatch.setattr(
        pipeline_mod.BuildLedger, "load_merged", lambda *_a, **_k: object()
    )
    monkeypatch.setattr(pipeline_mod, "author_feature", _author)
    monkeypatch.setattr(pipeline_mod, "judge_usability", _hanging_judge)
    monkeypatch.setattr(
        pipeline_mod.verifier,
        "build_and_run",
        lambda *_a: Lab(ok=True, base="http://x", cid="cid-1", host_port=1),
    )
    monkeypatch.setattr(
        pipeline_mod.verifier,
        "attempt_prelogin",
        lambda *_a: SimpleNamespace(ok=True, jar=None),
    )
    monkeypatch.setattr(pipeline_mod.verifier, "docker_rm", removed.append)
    monkeypatch.setattr(agent_mod, "ClaudeSDKClient", _HangingClient)

    error = _spawn(spec, tmp_path, _TINY_LIMIT)

    assert error.reason is SpawnReason.SPAWN_TIMEOUT
    assert _HangingClient.closed == ["session"]
    assert removed == ["cid-1"]
    assert cleanups == ["cleanup"]
