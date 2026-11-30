"""Author-error handling in `_author_and_validate_features`: a wallclock timeout
spends one retry and is cold re-authored; every other SpawnError aborts; killed
authors' fragments are discarded; and build/validation feedback reaches the
in-flight (errored) features that need it."""

from __future__ import annotations

import asyncio
import itertools
from pathlib import Path

import pytest

from arena import config as cfg
from arena.spawn.errors import SpawnError, SpawnReason
from tests.conftest import (
    always_ok,
    always_timeout,
    feature_plan,
    ok_then_raise_runtime,
    ok_then_raise_spawn,
    ok_then_timeout,
    ok_timeout_ok,
    raise_spawn,
    sessionless_then_ok,
    timeout_then_ok,
)


def test_phase_a_timeout_then_successful_cold_reauthor(run_loop) -> None:
    plan, contracts = feature_plan([("search", True), ("catalog", False)])
    behaviors = {
        "search": always_ok(),
        "catalog": timeout_then_ok(SpawnReason.SUPPORTING_WALLCLOCK),
    }
    result, authors = run_loop(plan, contracts, behaviors)

    assert result == []
    assert len(authors.calls["catalog"]) == 2
    reauthor = authors.calls["catalog"][1]
    assert reauthor["resume"] is None  # cold re-author
    assert reauthor["prior_diff"] is None  # timeout reason isn't fed back as feedback


def test_fix_round_timeout_consumes_a_retry(run_loop, monkeypatch) -> None:
    plan, contracts = feature_plan(
        [("search", True), ("blog", False), ("shop", False), ("catalog", False)]
    )
    behaviors = {
        "search": ok_then_timeout(SpawnReason.FEATURE_WALLCLOCK),
        "blog": always_ok(),
        "shop": always_ok(),
        "catalog": always_ok(),
    }
    monkeypatch.setattr(cfg, "MIN_VULN_PASS_RATIO", 0.0)  # isolate retry mechanics

    def feedback_for(dirty: set[str]) -> dict[str, str]:
        return {"search": "bad"} if "search" in dirty else {}

    result, authors = run_loop(plan, contracts, behaviors, feedback_for)

    assert result == ["search"]  # degraded but shipped (vuln gate pinned open)
    assert len(authors.calls["search"]) == 1 + cfg.FEATURE_MAX_RETRIES
    warm_fix = authors.calls["search"][1]  # first fix: validation feedback, warm
    assert warm_fix["resume"] == "sid"
    assert warm_fix["prior_diff"] == "bad"


def _raise_runtime(_call_index: int) -> str:
    raise RuntimeError("author crashed")


def test_non_spawn_error_in_phase_a_propagates(run_loop) -> None:
    plan, contracts = feature_plan([("search", True), ("catalog", False)])
    behaviors = {"search": always_ok(), "catalog": _raise_runtime}
    with pytest.raises(RuntimeError):
        run_loop(plan, contracts, behaviors)


def test_non_spawn_error_in_fix_step_propagates(run_loop) -> None:
    plan, contracts = feature_plan([("search", True), ("catalog", False)])
    # search authors OK in Phase A, fails validation, then crashes on re-author:
    # the fix step's `except SpawnError` must not swallow the RuntimeError.
    behaviors = {"search": ok_then_raise_runtime(), "catalog": always_ok()}

    def feedback_for(dirty: set[str]) -> dict[str, str]:
        return {"search": "bad"} if "search" in dirty else {}

    with pytest.raises(RuntimeError):
        run_loop(plan, contracts, behaviors, feedback_for)


_NON_RETRYABLE = [SpawnReason.FEATURE_MAX_TURNS, SpawnReason.FEATURE_FAILED]


@pytest.mark.parametrize("reason", _NON_RETRYABLE)
def test_non_retryable_author_error_in_phase_a_aborts(run_loop, reason) -> None:
    # Only wallclock author errors degrade; every other SpawnError aborts the spawn.
    plan, contracts = feature_plan([("search", True), ("catalog", False)])
    behaviors = {"search": raise_spawn(reason), "catalog": always_ok()}
    with pytest.raises(SpawnError) as exc:
        run_loop(plan, contracts, behaviors)
    assert exc.value.reason == reason


@pytest.mark.parametrize("reason", _NON_RETRYABLE)
def test_non_retryable_author_error_in_fix_step_aborts(run_loop, reason) -> None:
    plan, contracts = feature_plan([("search", True), ("catalog", False)])
    behaviors = {"search": ok_then_raise_spawn(reason), "catalog": always_ok()}

    def feedback_for(dirty: set[str]) -> dict[str, str]:
        return {"search": "bad"} if "search" in dirty else {}

    with pytest.raises(SpawnError) as exc:
        run_loop(plan, contracts, behaviors, feedback_for)
    assert exc.value.reason == reason


def test_wallclock_author_error_degrades_not_aborts(run_loop, monkeypatch) -> None:
    # Contrast to the abort cases: a wallclock timeout is retryable → degrade + ship.
    monkeypatch.setattr(cfg, "MIN_VULN_PASS_RATIO", 0.0)
    plan, contracts = feature_plan([("search", True)])
    behaviors = {"search": always_timeout(SpawnReason.FEATURE_WALLCLOCK)}
    result, _authors = run_loop(plan, contracts, behaviors)
    assert result == ["search"]


def test_warm_reauthor_of_sessionless_feature_keeps_feedback(run_loop) -> None:
    # A successful author can yield no session id; the resulting warm re-author
    # (resume=None) must still get the real validation diff, not a nulled one.
    plan, contracts = feature_plan([("search", True), ("catalog", False)])
    behaviors = {"search": sessionless_then_ok(), "catalog": always_ok()}
    flagged = {"once": False}

    def feedback_for(dirty: set[str]) -> dict[str, str]:
        if "search" in dirty and not flagged["once"]:
            flagged["once"] = True
            return {"search": "bad"}
        return {}

    result, authors = run_loop(plan, contracts, behaviors, feedback_for)

    assert result == []  # fixed on the warm re-author
    warm_fix = authors.calls["search"][1]
    assert warm_fix["resume"] is None  # sessionless: nothing to resume
    assert warm_fix["prior_diff"] == "bad"  # real feedback preserved


def test_validation_diff_survives_a_fix_round_timeout(run_loop) -> None:
    # search fails validation (diff "bad"), the warm fix re-author times out, and
    # the next cold re-author must still see "bad" — not lose it to the timeout.
    plan, contracts = feature_plan([("search", True), ("catalog", False)])
    behaviors = {
        "search": ok_timeout_ok(SpawnReason.FEATURE_WALLCLOCK),
        "catalog": always_ok(),
    }
    flagged = {"once": False}

    def feedback_for(dirty: set[str]) -> dict[str, str]:
        if "search" in dirty and not flagged["once"]:
            flagged["once"] = True
            return {"search": "bad"}
        return {}

    result, authors = run_loop(plan, contracts, behaviors, feedback_for)

    assert result == []  # fixed on the cold retry
    cold_retry = authors.calls["search"][2]  # 0=Phase A, 1=warm fix (timeout), 2=cold
    assert cold_retry["resume"] is None
    assert cold_retry["prior_diff"] == "bad"  # validation diff preserved across timeout


def test_build_failure_reaches_pending_feature_through_caller(run_loop) -> None:
    # catalog is pending (Phase-A timeout) when round 0 hits a build failure. The
    # caller must pass the full dirty so the build diff reaches catalog's cold retry.
    plan, contracts = feature_plan([("search", True), ("catalog", False)])
    behaviors = {
        "search": always_ok(),
        "catalog": timeout_then_ok(SpawnReason.SUPPORTING_WALLCLOCK),
    }
    rounds = itertools.count()

    def feedback_for(dirty: set[str]) -> dict[str, str]:
        return {name: "build failed" for name in dirty} if next(rounds) == 0 else {}

    _result, authors = run_loop(plan, contracts, behaviors, feedback_for)

    cold_retry = authors.calls["catalog"][1]  # 0=Phase-A timeout, 1=cold re-author
    assert cold_retry["resume"] is None
    assert cold_retry["prior_diff"] == "build failed"


def test_fix_round_errored_feature_blamed_in_next_round(run_loop, monkeypatch) -> None:
    # A fix-round timeout must stay in next round's dirty (blamed) and skip (unbuilt).
    monkeypatch.setattr(cfg, "MIN_VULN_PASS_RATIO", 0.0)
    plan, contracts = feature_plan([("search", True), ("catalog", False)])
    behaviors = {
        "search": ok_timeout_ok(SpawnReason.FEATURE_WALLCLOCK),  # fix0 times out
        "catalog": always_ok(),
    }
    seen: list[tuple[set[str], set[str]]] = []
    rounds = itertools.count()

    async def _recording_validate(
        spec,
        plan,
        workdir,
        sink,
        meta,
        *,
        image_tag,
        dirty,
        skip,
        exploit_only=False,
    ):
        seen.append((set(dirty), set(skip)))
        return {"search": "bad"} if next(rounds) == 0 else {}

    run_loop(plan, contracts, behaviors, validate=_recording_validate)

    round1_dirty, round1_skip = seen[1]
    assert "search" in round1_dirty  # blamed for a build failure
    assert "search" in round1_skip  # but excluded from usability/exploit


def _seed_fragment(tmp_path, name: str) -> Path:
    frag = tmp_path / "routes" / f"{name}.py"
    frag.parent.mkdir(parents=True, exist_ok=True)
    frag.write_text("half-written")
    return frag


def test_phase_a_timeout_discards_fragments(run_loop, tmp_path) -> None:
    plan, contracts = feature_plan([("search", True), ("catalog", False)])
    frag = _seed_fragment(tmp_path, "catalog")
    behaviors = {
        "search": always_ok(),
        "catalog": timeout_then_ok(SpawnReason.SUPPORTING_WALLCLOCK),
    }
    run_loop(plan, contracts, behaviors)
    assert not frag.exists()  # killed author's debris removed before the next build


def test_fix_step_timeout_discards_fragments(run_loop, tmp_path, monkeypatch) -> None:
    monkeypatch.setattr(cfg, "MIN_VULN_PASS_RATIO", 0.0)
    plan, contracts = feature_plan([("search", True), ("catalog", False)])
    frag = _seed_fragment(tmp_path, "search")
    behaviors = {
        "search": ok_then_timeout(SpawnReason.FEATURE_WALLCLOCK),
        "catalog": always_ok(),
    }

    def feedback_for(dirty: set[str]) -> dict[str, str]:
        return {"search": "bad"} if "search" in dirty else {}

    run_loop(plan, contracts, behaviors, feedback_for)
    assert not frag.exists()


def test_dependent_deferred_when_producer_errors_in_phase_a(run_loop) -> None:
    # A dependent of an errored producer isn't authored in Phase A (its tables/routes
    # don't exist yet); it's deferred and cold-authored after the producer recovers.
    plan, contracts = feature_plan(
        [("producer", True), ("dependent", False)],
        depends_on={"dependent": ["producer"]},
    )
    behaviors = {
        "producer": timeout_then_ok(SpawnReason.FEATURE_WALLCLOCK),
        "dependent": always_ok(),
    }
    result, authors = run_loop(plan, contracts, behaviors)

    assert result == []  # both built once the producer recovered
    first_dependent = authors.calls["dependent"][0]
    assert "author" not in first_dependent["stage"]  # not Phase A
    assert "fix" in first_dependent["stage"]  # deferred to a fix round
    # the dependent's first author runs only after the producer's re-author lands
    producer_reauthor = (
        len(authors.sequence) - 1 - authors.sequence[::-1].index("producer")
    )
    assert authors.sequence.index("dependent") > producer_reauthor


def test_dependent_and_producer_both_degrade_when_producer_never_succeeds(
    run_loop, monkeypatch
) -> None:
    # Producer never recovers: it degrades and the deferred dependent spends its own
    # retries and degrades too — no deadlock, the run terminates.
    monkeypatch.setattr(cfg, "MIN_VULN_PASS_RATIO", 0.0)
    plan, contracts = feature_plan(
        [("producer", True), ("dependent", False)],
        depends_on={"dependent": ["producer"]},
    )
    behaviors = {
        "producer": always_timeout(SpawnReason.FEATURE_WALLCLOCK),
        "dependent": always_timeout(SpawnReason.SUPPORTING_WALLCLOCK),
    }
    result, _authors = run_loop(plan, contracts, behaviors)
    assert result == ["dependent", "producer"]


def test_transitive_defer_chain(run_loop) -> None:
    # a → b → c: a errors in Phase A, so b defers, and c defers transitively; both
    # are cold-authored in a fix round after a recovers.
    plan, contracts = feature_plan(
        [("a", True), ("b", False), ("c", False)],
        depends_on={"b": ["a"], "c": ["b"]},
    )
    behaviors = {
        "a": timeout_then_ok(SpawnReason.FEATURE_WALLCLOCK),
        "b": always_ok(),
        "c": always_ok(),
    }
    result, authors = run_loop(plan, contracts, behaviors)

    assert result == []
    assert "fix" in authors.calls["b"][0]["stage"]  # deferred
    assert "fix" in authors.calls["c"][0]["stage"]  # deferred transitively
    a_reauthor = len(authors.sequence) - 1 - authors.sequence[::-1].index("a")
    assert authors.sequence.index("b") > a_reauthor
    assert authors.sequence.index("c") > a_reauthor


def test_defer_when_one_of_several_producers_errors(run_loop) -> None:
    # dep depends on p1 (ok) and p2 (errors) → dep defers because a producer errored.
    plan, contracts = feature_plan(
        [("p1", False), ("p2", True), ("dep", False)],
        depends_on={"dep": ["p1", "p2"]},
    )
    behaviors = {
        "p1": always_ok(),
        "p2": timeout_then_ok(SpawnReason.FEATURE_WALLCLOCK),
        "dep": always_ok(),
    }
    result, authors = run_loop(plan, contracts, behaviors)

    assert result == []
    assert "fix" in authors.calls["dep"][0]["stage"]  # deferred


def test_dependent_not_deferred_when_producer_succeeds(run_loop) -> None:
    # producer succeeds in wave 0 → the dependent is authored normally in Phase A.
    plan, contracts = feature_plan(
        [("producer", True), ("dependent", False)],
        depends_on={"dependent": ["producer"]},
    )
    behaviors = {"producer": always_ok(), "dependent": always_ok()}
    result, authors = run_loop(plan, contracts, behaviors)

    assert result == []
    assert authors.calls["dependent"][0]["stage"].endswith("author")  # Phase A


def test_cancelled_error_in_fix_step_propagates(run_loop) -> None:
    # A non-SpawnError BaseException from a fix-round author must abort, not degrade.
    def _cancel_on_fix(call_index: int) -> str:
        if call_index == 0:
            return "sid"
        raise asyncio.CancelledError()

    plan, contracts = feature_plan([("search", True), ("catalog", False)])
    behaviors = {"search": _cancel_on_fix, "catalog": always_ok()}

    def feedback_for(dirty: set[str]) -> dict[str, str]:
        return {"search": "bad"} if "search" in dirty else {}

    with pytest.raises(asyncio.CancelledError):
        run_loop(plan, contracts, behaviors, feedback_for)
