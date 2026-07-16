"""The ship gate: vuln and supporting features gate independently on
`MIN_VULN_PASS_RATIO` / `MIN_SUPPORTING_PASS_RATIO`. A lab is defined by its
vulns, so supporting features never block by default."""

from __future__ import annotations

import pytest

from arena import config as cfg
from arena.spawn.errors import SpawnError, SpawnReason
from tests.conftest import always_ok, always_timeout, feature_plan


def test_phase_a_timeout_exhausts_budget_but_lab_ships(run_loop) -> None:
    plan, contracts = feature_plan(
        [("search", True), ("blog", True), ("shop", True), ("catalog", False)]
    )
    behaviors = {
        "search": always_ok(),
        "blog": always_ok(),
        "shop": always_ok(),
        "catalog": always_timeout(SpawnReason.SUPPORTING_WALLCLOCK),
    }
    result, authors = run_loop(plan, contracts, behaviors)

    assert result == ["catalog"]  # supporting failure never blocks; degraded recorded
    assert len(authors.calls["catalog"]) == 1 + cfg.SUPPORTING_MAX_RETRIES


def test_vuln_below_ratio_aborts(run_loop) -> None:
    # The only vuln fails (0/1 < MIN_VULN_PASS_RATIO); the passing supporting
    # features can't rescue the ship — a lab is defined by its vulns.
    plan, contracts = feature_plan([("search", True), ("blog", False), ("shop", False)])
    behaviors = {
        "search": always_timeout(SpawnReason.FEATURE_WALLCLOCK),
        "blog": always_ok(),
        "shop": always_ok(),
    }
    with pytest.raises(SpawnError) as exc:
        run_loop(plan, contracts, behaviors)
    assert exc.value.reason == SpawnReason.FEATURES_FAILED


def test_all_supporting_fail_but_vulns_pass_ships(run_loop) -> None:
    # Every supporting feature fails; the vuln passes → ships (supporting gate is
    # 0.0 by default), with all failed supporting names recorded as degraded.
    plan, contracts = feature_plan([("search", True), ("blog", False), ("shop", False)])
    behaviors = {
        "search": always_ok(),
        "blog": always_timeout(SpawnReason.SUPPORTING_WALLCLOCK),
        "shop": always_timeout(SpawnReason.SUPPORTING_WALLCLOCK),
    }
    result, _authors = run_loop(plan, contracts, behaviors)
    assert result == ["blog", "shop"]


def test_supporting_gate_ships_by_default_but_can_block(run_loop, monkeypatch) -> None:
    features = [("search", True), ("blog", False), ("shop", False), ("catalog", False)]
    behaviors = {
        "search": always_ok(),
        "blog": always_ok(),
        "shop": always_ok(),
        "catalog": always_timeout(SpawnReason.SUPPORTING_WALLCLOCK),
    }
    plan, contracts = feature_plan(features)
    result, _authors = run_loop(plan, contracts, behaviors)
    assert result == ["catalog"]  # default 0.0 gate → supporting never blocks

    # Raising the supporting gate makes the same failure block the ship.
    monkeypatch.setattr(cfg, "MIN_SUPPORTING_PASS_RATIO", 1.0)
    plan, contracts = feature_plan(features)
    with pytest.raises(SpawnError) as exc:
        run_loop(plan, contracts, behaviors)
    assert exc.value.reason == SpawnReason.FEATURES_FAILED


def test_vuln_ratio_at_boundary_ships(run_loop) -> None:
    # 3/4 vulns pass == 0.75 ≥ 0.7 → ships with the one degraded recorded.
    plan, contracts = feature_plan([("a", True), ("b", True), ("c", True), ("d", True)])
    behaviors = {
        "a": always_ok(),
        "b": always_ok(),
        "c": always_ok(),
        "d": always_timeout(SpawnReason.FEATURE_WALLCLOCK),
    }
    result, _authors = run_loop(plan, contracts, behaviors)
    assert result == ["d"]


def test_vuln_ratio_just_below_boundary_aborts(run_loop) -> None:
    # 2/3 vulns pass ≈ 0.667 < 0.7 → aborts.
    plan, contracts = feature_plan([("a", True), ("b", True), ("c", True)])
    behaviors = {
        "a": always_ok(),
        "b": always_ok(),
        "c": always_timeout(SpawnReason.FEATURE_WALLCLOCK),
    }
    with pytest.raises(SpawnError) as exc:
        run_loop(plan, contracts, behaviors)
    assert exc.value.reason == SpawnReason.FEATURES_FAILED
