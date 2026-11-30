"""`run_metrics.json`: true pipeline wall-clock (not the stage-duration sum),
per-round validation counts, stage roles + known cost on failed stages, and the
file written on success and on `SpawnError` alike."""

from __future__ import annotations

import asyncio
import contextlib
from pathlib import Path
from types import SimpleNamespace

import pytest
from claude_agent_sdk import ClaudeAgentOptions, ResultMessage

from arena import budget as budget_mod
from arena import config as cfg
from arena.agent import AgentError
from arena.budget import (
    RUN_METRICS_FILE,
    RunMetrics,
    SpawnMeta,
    StageRecord,
    StageRole,
    role_for_stage,
)
from arena.plan import Plan
from arena.spawn import pipeline as pipeline_mod
from arena.spawn import stage as stage_mod
from arena.spawn.errors import SpawnError, SpawnReason
from arena.spec import Spec
from arena.verify import Lab
from tests.conftest import feature_plan

_SPEC_PATH = Path(__file__).parent.parent / "specs" / "blind-echo.yaml"


class FakeClock:
    def __init__(self) -> None:
        self.now = 0.0

    def __call__(self) -> float:
        return self.now


def _read_metrics(workdir: Path) -> RunMetrics:
    return RunMetrics.model_validate_json(
        (workdir / RUN_METRICS_FILE).read_text(encoding="utf-8")
    )


@pytest.fixture
def spawn_seams(monkeypatch, tmp_path):
    """Make `spawn()` runnable without agents, Docker, or logfire; returns the workdir."""
    workdir = tmp_path / "work"
    workdir.mkdir()
    monkeypatch.setattr(
        pipeline_mod, "prepare_run_root", lambda *_a, **_k: (tmp_path, workdir)
    )
    monkeypatch.setattr(
        pipeline_mod, "pipeline_span", lambda *_a, **_k: contextlib.nullcontext(None)
    )
    monkeypatch.setattr(
        pipeline_mod, "phase_span", lambda *_a, **_k: contextlib.nullcontext()
    )
    monkeypatch.setattr(pipeline_mod, "copy_stack_template", lambda *_a, **_k: None)
    monkeypatch.setattr(pipeline_mod, "apply_dependencies", lambda *_a, **_k: None)
    monkeypatch.setattr(pipeline_mod, "_best_effort_cleanup", lambda: None)
    return workdir


@pytest.mark.parametrize(
    ("stage", "role"),
    [
        ("planner", StageRole.DESIGN),
        ("feature_planner", StageRole.DESIGN),
        ("skeleton", StageRole.IMPLEMENT),
        ("feature:sqli_classic:author", StageRole.IMPLEMENT),
        ("feature:sqli_classic:fix0", StageRole.IMPLEMENT),
        ("supporting:catalog:fix1", StageRole.IMPLEMENT),
        ("usability:none", StageRole.VERIFY),
        ("exploit:sqli_classic", StageRole.VERIFY),
        ("sanity", StageRole.VERIFY),
    ],
)
def test_role_for_stage(stage: str, role: StageRole) -> None:
    assert role_for_stage(stage) is role


def test_parallel_stages_report_wall_clock_not_sum(
    monkeypatch, spawn_seams: Path
) -> None:
    clock = FakeClock()
    monkeypatch.setattr(budget_mod, "monotonic", clock)
    monkeypatch.setattr(cfg, "FEATURE_MAX_PARALLEL", 2)
    spec = Spec.from_yaml(_SPEC_PATH)
    plan, contracts = feature_plan([("a", True), ("b", True)])

    async def _planner(*_a, **_k) -> Plan:
        return plan

    async def _skeleton(*_a, **_k) -> None:
        return None

    async def _feature_planner(*_a, **_k):
        return contracts

    async def _author(_spec, _feature, _scenario, _workdir, _sink, meta, *, stage_name, **_k):
        started = clock.now
        await asyncio.sleep(0)  # let the sibling author start before this one ends
        clock.now = max(clock.now, started + 10)
        meta.record(
            StageRecord(
                stage=stage_name, role=role_for_stage(stage_name), duration_ms=10_000
            )
        )
        return "sid"

    async def _validate(*_a, **_k) -> dict[str, str]:
        return {}

    async def _sanity(*_a, **_k):
        return SimpleNamespace(public_endpoints=[])

    monkeypatch.setattr(pipeline_mod, "run_planner", _planner)
    monkeypatch.setattr(pipeline_mod, "run_skeleton", _skeleton)
    monkeypatch.setattr(pipeline_mod, "run_feature_planner", _feature_planner)
    monkeypatch.setattr(pipeline_mod, "load_scenario", lambda _f: ("s", None))
    monkeypatch.setattr(
        pipeline_mod.BuildLedger, "load_merged", lambda *_a, **_k: object()
    )
    monkeypatch.setattr(pipeline_mod, "author_feature", _author)
    monkeypatch.setattr(pipeline_mod, "_validate_round", _validate)
    monkeypatch.setattr(pipeline_mod, "run_sanity", _sanity)

    manifest = asyncio.run(pipeline_mod.spawn(spec))

    metrics = _read_metrics(spawn_seams)
    assert metrics.outcome == "ok"
    assert metrics.total_duration_ms == 20_000
    assert metrics.pipeline_wall_clock_ms == 10_000
    authoring = next(p for p in metrics.phases if p.name == "authoring")
    assert authoring.duration_ms == 10_000
    assert metrics.cost_usd_by_role.keys() == set(StageRole)
    assert manifest.sdk_metadata["total_duration_ms"] == 20_000
    assert manifest.sdk_metadata["pipeline_wall_clock_ms"] == 10_000


def test_one_failing_feature_and_one_fix_counts_rounds(monkeypatch, seams, tmp_path) -> None:
    plan, contracts = feature_plan([("a", True), ("b", True)])
    exploit_calls: dict[str, int] = {"a": 0, "b": 0}

    async def _author(*_a, **_k) -> str:
        return "sid"

    async def _judge(_spec, _feature, *_a, **_k):
        return SimpleNamespace(ok=True)

    async def _exploit(_spec, feature, *_a, **_k):
        exploit_calls[feature.name] += 1
        fails_first = feature.name == "a" and exploit_calls["a"] == 1
        return SimpleNamespace(passed=not fails_first, as_feedback=lambda: "no fire")

    seams(
        author_feature=_author,
        author_supporting=_author,
        validate=pipeline_mod._validate_round,
    )
    monkeypatch.setattr(
        pipeline_mod.verifier,
        "build_and_run",
        lambda *_a: Lab(ok=True, base="http://x", cid="cid", host_port=1),
    )
    monkeypatch.setattr(pipeline_mod.verifier, "docker_rm", lambda _cid: None)
    monkeypatch.setattr(pipeline_mod, "judge_usability", _judge)
    monkeypatch.setattr(pipeline_mod, "verify_exploit", _exploit)
    meta = SpawnMeta()

    degraded = asyncio.run(
        pipeline_mod._author_and_validate_features(
            SimpleNamespace(id="spec1", identity=SimpleNamespace(auth_strength=None)),
            plan,
            contracts,
            tmp_path,
            SimpleNamespace(),
            meta,
            image_tag="tag",
        )
    )

    metrics = meta.run_metrics(outcome="ok")
    assert degraded == []
    assert metrics.features == 2
    assert metrics.validation_rounds == 2
    assert metrics.fix_sessions == 1
    assert metrics.first_pass_validation_rate == 0.5
    first, second = metrics.rounds
    assert (first.checked, first.passed_usability) == (2, 2)
    assert (first.exploit_checked, first.passed_exploit) == (2, 1)
    assert (first.failed, first.sent_to_fix) == (1, 1)
    assert (second.checked, second.passed_usability) == (1, 1)
    assert (second.exploit_checked, second.passed_exploit) == (2, 2)
    assert (second.failed, second.sent_to_fix) == (0, 0)
    assert [p.name for p in metrics.phases] == [
        "authoring",
        "validation_round_0",
        "fix_batch_0",
        "validation_round_1",
    ]


def test_spawn_error_still_writes_run_metrics(monkeypatch, spawn_seams: Path) -> None:
    spec = Spec.from_yaml(_SPEC_PATH)

    async def _planner(_spec, _workdir, _sink, meta) -> Plan:
        meta.record(
            StageRecord(stage="planner", role=StageRole.DESIGN, cost_usd=0.75, turns=4)
        )
        return Plan(spec_id=_spec.id, app_theme="test", pages=[], features=[])

    async def _skeleton(_spec, _plan, workdir: Path, *_a, **_k) -> None:
        raise SpawnError(SpawnReason.SKELETON_FAILED, workdir=workdir, detail="boom")

    monkeypatch.setattr(pipeline_mod, "run_planner", _planner)
    monkeypatch.setattr(pipeline_mod, "run_skeleton", _skeleton)

    with pytest.raises(SpawnError):
        asyncio.run(pipeline_mod.spawn(spec))

    metrics = _read_metrics(spawn_seams)
    assert metrics.schema_version == 1
    assert metrics.outcome == SpawnReason.SKELETON_FAILED
    assert metrics.failure_detail == "boom"
    assert [(s.stage, s.cost_usd) for s in metrics.stages] == [("planner", 0.75)]
    assert metrics.cost_usd_by_role[StageRole.DESIGN] == 0.75
    assert [(p.name, p.completed) for p in metrics.phases] == [
        ("planner", True),
        ("skeleton", False),
    ]


def test_failed_stage_records_known_cost_and_tokens(monkeypatch, tmp_path) -> None:
    last_result = ResultMessage(
        subtype="error_max_turns",
        duration_ms=1,
        duration_api_ms=1,
        is_error=True,
        num_turns=7,
        session_id="s",
        total_cost_usd=1.5,
        usage={"input_tokens": 100, "output_tokens": 20, "cache_read_input_tokens": 5},
    )

    async def _run_with_validation(**_k):
        raise AgentError("error_max_turns", last_result=last_result)

    monkeypatch.setattr(stage_mod, "run_with_validation", _run_with_validation)
    monkeypatch.setattr(
        stage_mod, "agent_stage_span", lambda **_k: contextlib.nullcontext(None)
    )
    meta = SpawnMeta()

    with pytest.raises(SpawnError):
        asyncio.run(
            stage_mod.run_agent_stage(
                spec_id="spec1",
                stage_name="feature:sqli_classic:author",
                options=ClaudeAgentOptions(),
                initial_prompt="go",
                validate=lambda: None,
                sink=SimpleNamespace(),
                max_fixups=0,
                wallclock_seconds=60,
                workdir=tmp_path,
                meta=meta,
                classify_error=lambda exc: stage_mod.classify_stage_error(
                    exc, prefix="feature"
                ),
                wallclock_reason=SpawnReason.FEATURE_WALLCLOCK,
            )
        )

    (record,) = meta.stages
    assert record.role is StageRole.IMPLEMENT
    assert record.outcome == SpawnReason.FEATURE_MAX_TURNS
    assert (record.turns, record.cost_usd) == (7, 1.5)
    assert (record.input_tokens, record.output_tokens) == (100, 20)
    assert record.cache_read_input_tokens == 5
    assert record.cache_creation_input_tokens is None


def test_metrics_write_failure_keeps_spawn_error_and_prunes(
    monkeypatch, spawn_seams: Path, tmp_path: Path
) -> None:
    spec = Spec.from_yaml(_SPEC_PATH)
    pruned: list[Path] = []

    async def _planner(_spec, *_a, **_k) -> Plan:
        return Plan(spec_id=_spec.id, app_theme="test", pages=[], features=[])

    async def _skeleton(_spec, _plan, workdir: Path, *_a, **_k) -> None:
        raise SpawnError(SpawnReason.SKELETON_FAILED, workdir=workdir)

    def _write_fails(*_a, **_k) -> None:
        raise OSError("disk full")

    monkeypatch.setattr(pipeline_mod, "run_planner", _planner)
    monkeypatch.setattr(pipeline_mod, "run_skeleton", _skeleton)
    monkeypatch.setattr(SpawnMeta, "write_run_metrics", _write_fails)
    monkeypatch.setattr(pipeline_mod, "prune_run_support_trees", pruned.append)

    with pytest.raises(SpawnError) as exc:
        asyncio.run(pipeline_mod.spawn(spec))

    assert exc.value.reason is SpawnReason.SKELETON_FAILED
    assert pruned == [tmp_path]


def test_unexpected_error_records_its_type_in_failure_detail(
    monkeypatch, spawn_seams: Path
) -> None:
    spec = Spec.from_yaml(_SPEC_PATH)

    async def _planner(*_a, **_k) -> Plan:
        raise RuntimeError("docker gone")

    monkeypatch.setattr(pipeline_mod, "run_planner", _planner)

    with pytest.raises(RuntimeError):
        asyncio.run(pipeline_mod.spawn(spec))

    metrics = _read_metrics(spawn_seams)
    assert metrics.outcome == "aborted"
    assert metrics.failure_detail == "RuntimeError: docker gone"


def test_round_zero_that_raises_has_no_first_pass_rate(
    monkeypatch, seams, tmp_path
) -> None:
    plan, contracts = feature_plan([("a", True), ("b", True)])

    async def _author(*_a, **_k) -> str:
        return "sid"

    def _build_crashes(*_a):
        raise RuntimeError("daemon gone")

    seams(
        author_feature=_author,
        author_supporting=_author,
        validate=pipeline_mod._validate_round,
    )
    monkeypatch.setattr(pipeline_mod.verifier, "build_and_run", _build_crashes)
    meta = SpawnMeta()

    with pytest.raises(RuntimeError):
        asyncio.run(
            pipeline_mod._author_and_validate_features(
                SimpleNamespace(
                    id="spec1", identity=SimpleNamespace(auth_strength=None)
                ),
                plan,
                contracts,
                tmp_path,
                SimpleNamespace(),
                meta,
                image_tag="tag",
            )
        )

    metrics = meta.run_metrics(outcome="aborted")
    assert metrics.validation_rounds == 1
    assert metrics.rounds[0].failed is None
    assert metrics.first_pass_validation_rate is None
