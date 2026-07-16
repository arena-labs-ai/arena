"""Behavioural contract of user_facing_message(): every failure maps to some
message, only a curated plan hint is ever surfaced, and unrelated detail never
leaks. Copy wording is deliberately not asserted."""

from __future__ import annotations

from arena.spawn.errors import (
    _MESSAGES,
    Category,
    DockerBuildError,
    DockerPushError,
    DockerRunError,
    SpawnError,
    SpawnReason,
    user_facing_message,
)

_HINT = "increase the lab size or reduce the number of vulnerabilities"


def test_every_reason_has_a_category_and_message() -> None:
    # The reason enum is the single source of truth and every member carries a
    # Category, so the message mapping is total — a new reason can't slip through
    # without a user-facing message.
    for reason in SpawnReason:
        assert reason.category in _MESSAGES
        assert user_facing_message(SpawnError(reason)).strip()


def test_docker_and_unknown_errors_map() -> None:
    for exc in (DockerBuildError(), DockerRunError(), DockerPushError(), RuntimeError("x")):
        assert user_facing_message(exc).strip()


def test_plan_invalid_surfaces_its_curated_hint() -> None:
    assert _HINT in user_facing_message(SpawnError(SpawnReason.PLAN_INVALID, detail=_HINT))


def test_detail_is_not_surfaced_for_non_plan_reasons() -> None:
    # A verifier/docker diff can ride along as detail on other stages; it must
    # never reach the user.
    msg = user_facing_message(SpawnError(SpawnReason.SANITY_FAILED, detail=_HINT))
    assert _HINT not in msg
    assert SpawnReason.SANITY_FAILED.category is Category.BUILD
