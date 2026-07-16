"""Per-stage error classification: `SpawnReason.for_stage` and
`classify_stage_error` resolve a real reason for every stage/kind, including a
non-max-turns vuln author failure."""

from __future__ import annotations

from arena.agent import AgentError
from arena.spawn.errors import SpawnReason
from arena.spawn.stage import classify_stage_error


def test_for_stage_resolves_feature_failed() -> None:
    assert SpawnReason.for_stage("feature", "failed") is SpawnReason.FEATURE_FAILED
    assert (
        SpawnReason.for_stage("feature", "max_turns") is SpawnReason.FEATURE_MAX_TURNS
    )


def test_classify_vuln_author_failure_is_feature_failed() -> None:
    exc = AgentError("error_during_execution")
    assert classify_stage_error(exc, prefix="feature") is SpawnReason.FEATURE_FAILED


def test_classify_vuln_author_max_turns() -> None:
    exc = AgentError("error_max_turns")
    assert classify_stage_error(exc, prefix="feature") is SpawnReason.FEATURE_MAX_TURNS


def test_for_stage_resolves_supporting() -> None:
    assert (
        SpawnReason.for_stage("supporting", "failed") is SpawnReason.SUPPORTING_FAILED
    )
    assert (
        SpawnReason.for_stage("supporting", "max_turns")
        is SpawnReason.SUPPORTING_MAX_TURNS
    )


def test_classify_supporting_author_failure_is_supporting_failed() -> None:
    exc = AgentError("error_during_execution")
    assert (
        classify_stage_error(exc, prefix="supporting") is SpawnReason.SUPPORTING_FAILED
    )
