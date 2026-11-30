"""Retry budgets in the fix loop (`_author_and_validate_features`).

Each feature spends its own budget; a run-wide cap bounds the total; and a run
ships once at least `MIN_VULN_PASS_RATIO` of vuln features and
`MIN_SUPPORTING_PASS_RATIO` of supporting features pass.
"""

from __future__ import annotations

import asyncio
import collections
import itertools
from types import SimpleNamespace

import pytest

from arena import config as cfg
from arena.budget import SpawnMeta
from arena.progress import LoggingSink
from arena.spawn import pipeline as pipeline_mod
from arena.spawn.errors import SpawnError, SpawnReason
from tests.conftest import always_timeout, feature_plan


@pytest.fixture
def fix_loop(seams, tmp_path):
    """Run the fix loop over `(name, vuln)` features. `validate(skip, fixes)` returns
    one round's `{name: feedback}`. Exposes the per-feature fix counter as `.fixes`."""
    fixes: collections.Counter[str] = collections.Counter()

    def _bump(feature, stage_name):
        if ":fix" in stage_name:
            fixes[feature.name] += 1
        return "s"

    async def _vuln(spec, feature, scenario, workdir, sink, meta, *, stage_name, **kw):
        return _bump(feature, stage_name)

    async def _supporting(
        spec, plan, feature, workdir, sink, meta, *, stage_name, **kw
    ):
        return _bump(feature, stage_name)

    def run(features, validate):
        plan, contracts = feature_plan(
            [(name, vuln != "none") for name, vuln in features]
        )

        async def _validate(
            spec,
            _plan,
            workdir,
            sink,
            meta,
            *,
            image_tag,
            dirty,
            skip=frozenset(),
            **_kw,
        ):
            return validate(skip, fixes)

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

    run.fixes = fixes
    return run


def test_exhausted_feature_does_not_rob_a_sibling(fix_loop, monkeypatch):
    """`support` (limit 2) fails forever; `vuln_a` (limit 3) passes on its 3rd fix.
    Each spends its own budget, so `vuln_a` still gets all 3 retries and only
    `support` fails — the old shared-fate loop aborted before `vuln_a`'s 3rd retry."""
    monkeypatch.setattr(cfg, "FEATURE_MAX_RETRIES", 3)
    monkeypatch.setattr(cfg, "SUPPORTING_MAX_RETRIES", 2)
    monkeypatch.setattr(cfg, "GLOBAL_RETRY_RATIO", 5.0)  # don't let the global cap bind
    monkeypatch.setattr(
        cfg, "MIN_SUPPORTING_PASS_RATIO", 1.0
    )  # a failed support gates here

    def validate(skip, fixes):
        return {
            name: "x"
            for name, broken in (("support", True), ("vuln_a", fixes["vuln_a"] < 3))
            if broken and name not in skip
        }

    with pytest.raises(SpawnError) as excinfo:
        fix_loop([("vuln_a", "sqli_classic"), ("support", "none")], validate)

    assert excinfo.value.reason is SpawnReason.FEATURES_FAILED
    assert excinfo.value.detail == "support"
    assert fix_loop.fixes["vuln_a"] == 3 and fix_loop.fixes["support"] == 2


def test_global_cap_bounds_total_fixups(fix_loop, monkeypatch):
    """4 features fail forever, ratio 1.3 -> cap ceil(4 * 1.3) == 6. The run stops at
    exactly 6 fix-ups — round 0 spends 4, round 1 stops mid-round after 2 — not the 8
    the per-feature budgets alone would allow."""
    monkeypatch.setattr(cfg, "GLOBAL_RETRY_RATIO", 1.3)
    monkeypatch.setattr(
        cfg, "MIN_SUPPORTING_PASS_RATIO", 1.0
    )  # failed support gates here

    with pytest.raises(SpawnError) as excinfo:
        fix_loop(
            [(name, "none") for name in "abcd"],
            lambda skip, fixes: {name: "x" for name in "abcd" if name not in skip},
        )

    assert sum(fix_loop.fixes.values()) == 6
    assert excinfo.value.detail == "a, b, c, d"


def test_unverified_final_round_fix_counts_as_failed(fix_loop, monkeypatch):
    """`regressor` passes until the final round then regresses, so its one fix there
    is never re-validated. An unverified fix can't count as passing — it fails
    alongside `keeper` and `late`, which drove the loop to the last round. The fake
    validate ignores `dirty`, so this reaches the defensive for-else net via a path
    production can't produce."""
    monkeypatch.setattr(cfg, "FEATURE_MAX_RETRIES", 1)  # last round index == 3
    monkeypatch.setattr(cfg, "GLOBAL_RETRY_RATIO", 5.0)  # don't let the global cap bind

    rounds = itertools.count()
    broken_by_round = {
        0: {"keeper"},
        1: {"keeper", "late"},
        2: {"late"},
        3: {"regressor"},
    }

    def validate(skip, fixes):
        broken = broken_by_round.get(next(rounds), set())
        return {name: "x" for name in broken if name not in skip}

    with pytest.raises(SpawnError) as excinfo:
        fix_loop(
            [
                ("keeper", "sqli_classic"),
                ("late", "sqli_classic"),
                ("regressor", "sqli_classic"),
            ],
            validate,
        )

    assert excinfo.value.detail == "keeper, late, regressor"


def test_ships_degraded_lab_when_pass_ratio_met(fix_loop, monkeypatch):
    """Only `d` fails; 3/4 == 0.75 >= MIN_SUPPORTING_PASS_RATIO, so the run ships and
    returns the degraded feature instead of raising."""
    monkeypatch.setattr(cfg, "MIN_SUPPORTING_PASS_RATIO", 0.7)

    degraded = fix_loop(
        [(name, "none") for name in "abcd"],
        lambda skip, fixes: {} if "d" in skip else {"d": "x"},
    )

    assert degraded == ["d"]
    assert (
        fix_loop.fixes["d"] == cfg.SUPPORTING_MAX_RETRIES
    )  # spent its budget then retired


def test_all_features_pass_does_not_raise(fix_loop):
    """Clean run: every feature passes round 0, no fixes, no raise."""
    assert (
        fix_loop(
            [("vuln_a", "sqli_classic"), ("support", "none")], lambda skip, fixes: {}
        )
        == []
    )
    assert not fix_loop.fixes


def test_global_cap_never_starves_a_single_vuln_budget(run_loop, monkeypatch):
    """The run-wide cap ceil(1*1.3)=2 would cut a lone vuln to 2 fixes, but its own
    budget is FEATURE_MAX_RETRIES=3; the floor lets it spend all 3 (4 authors)."""
    monkeypatch.setattr(
        cfg, "MIN_VULN_PASS_RATIO", 0.0
    )  # observe the count, not the gate
    plan, contracts = feature_plan([("search", True)])
    behaviors = {"search": always_timeout(SpawnReason.FEATURE_WALLCLOCK)}
    result, authors = run_loop(plan, contracts, behaviors)

    assert result == ["search"]
    assert len(authors.calls["search"]) == 1 + cfg.FEATURE_MAX_RETRIES
