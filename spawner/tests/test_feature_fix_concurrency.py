"""Fix rounds in `_author_and_validate_features` run concurrently under
`FEATURE_MAX_PARALLEL`, and one failing fix doesn't cancel its siblings."""

from __future__ import annotations

import asyncio
import itertools
from collections import Counter
from types import SimpleNamespace
from typing import Awaitable, Callable

import pytest

from arena import config as cfg
from arena.budget import SpawnMeta
from arena.progress import LoggingSink
from arena.spawn import pipeline as pipeline_mod
from arena.spawn.errors import SpawnError, SpawnReason
from tests.conftest import feature_plan

Fix = Callable[[str, int], Awaitable[str]]


@pytest.fixture
def fix_round(seams, tmp_path, monkeypatch):
    """Run the loop over `features` (`(name, is_vuln)`): round 0 flags every
    feature, later rounds pass. `fix(name, call_index)` drives each fix session."""
    monkeypatch.setattr(cfg, "GLOBAL_RETRY_RATIO", 5.0)

    def run(features: list[tuple[str, bool]], fix: Fix) -> list[str]:
        plan, contracts = feature_plan(features)
        fix_calls: Counter[str] = Counter()

        async def _author(name: str, stage_name: str) -> str:
            if ":fix" not in stage_name:
                return "sid"
            call_index = fix_calls[name]
            fix_calls[name] += 1
            return await fix(name, call_index)

        async def _vuln(spec, feature, scenario, workdir, sink, meta, *, stage_name, **_kw):
            return await _author(feature.name, stage_name)

        async def _supporting(
            spec, plan, feature, workdir, sink, meta, *, stage_name, **_kw
        ):
            return await _author(feature.name, stage_name)

        rounds = itertools.count()

        async def _validate(spec, _plan, workdir, sink, meta, *, image_tag, dirty, skip):
            if next(rounds) == 0:
                return {name: "bad" for name, _ in features}
            return {}

        seams(author_feature=_vuln, author_supporting=_supporting, validate=_validate)
        return asyncio.run(
            pipeline_mod._author_and_validate_features(
                SimpleNamespace(id="spec1"),
                plan,
                contracts,
                tmp_path,
                LoggingSink(),
                SpawnMeta(),
                image_tag="tag",
            )
        )

    return run


def test_fixes_overlap_up_to_feature_max_parallel(fix_round, monkeypatch):
    monkeypatch.setattr(cfg, "FEATURE_MAX_PARALLEL", 2)
    intervals: dict[str, tuple[float, float]] = {}
    in_flight = 0
    peak = 0

    async def fix(name: str, _call_index: int) -> str:
        nonlocal in_flight, peak
        loop = asyncio.get_running_loop()
        start = loop.time()
        in_flight += 1
        peak = max(peak, in_flight)
        await asyncio.sleep(0.02)
        in_flight -= 1
        intervals[name] = (start, loop.time())
        return "sid"

    degraded = fix_round(
        [("search", True), ("login", True), ("catalog", False), ("blog", False)], fix
    )

    assert degraded == []
    assert set(intervals) == {"search", "login", "catalog", "blog"}
    (first_start, first_end), (second_start, second_end) = (
        intervals["search"],
        intervals["login"],
    )
    assert second_start < first_end and first_start < second_end
    assert peak == 2


def test_failing_fix_does_not_cancel_sibling_fixes(fix_round):
    finished: list[str] = []

    async def fix(name: str, _call_index: int) -> str:
        if name == "search":
            raise SpawnError(SpawnReason.FEATURE_FAILED)
        await asyncio.sleep(0.02)
        finished.append(name)
        return "sid"

    with pytest.raises(SpawnError) as excinfo:
        fix_round([("search", True), ("catalog", False), ("blog", False)], fix)

    assert excinfo.value.reason is SpawnReason.FEATURE_FAILED
    assert sorted(finished) == ["blog", "catalog"]


def test_timed_out_fix_is_cold_retried_while_siblings_succeed(fix_round):
    fixes: Counter[str] = Counter()

    async def fix(name: str, call_index: int) -> str:
        fixes[name] += 1
        if name == "catalog" and call_index == 0:
            raise SpawnError(SpawnReason.SUPPORTING_WALLCLOCK)
        await asyncio.sleep(0.01)
        return "sid"

    degraded = fix_round([("search", True), ("catalog", False)], fix)

    assert degraded == []
    assert fixes == {"search": 1, "catalog": 2}
