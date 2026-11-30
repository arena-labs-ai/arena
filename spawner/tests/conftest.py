"""Shared feature-loop test harness: plan/contract builders, an author-call
recorder, per-feature author behaviors, and the six pipeline seams the
timeout-retry, pass-ratio, and budget suites monkeypatch (three inert + the
three authors/validate ones), exposed as the `seams` and `run_loop` fixtures."""

from __future__ import annotations

import asyncio
import contextlib
from collections import defaultdict
from types import SimpleNamespace
from typing import Callable

import pytest

from arena.feature_contract import FeatureContract, FeatureContracts, PlanStep
from arena.plan import Plan, PlanFeature
from arena.spawn import pipeline as pipeline_mod
from arena.spawn.errors import SpawnError, SpawnReason

# (call_index) -> session_id | None (a success may have no id) | raises.
Behavior = Callable[[int], "str | None"]


def vuln_feature(name: str) -> PlanFeature:
    return PlanFeature(
        name=name,
        feature_kind="search",
        vuln="sqli_classic",
        endpoints=[{"method": "GET", "path": f"/{name}", "vulnerable": True}],
    )


def supporting_feature(name: str) -> PlanFeature:
    return PlanFeature(
        name=name,
        feature_kind="catalog",
        vuln="none",
        endpoints=[{"method": "GET", "path": f"/{name}"}],
    )


def contract(
    name: str,
    vuln: bool = False,
    fragment_paths: list[str] | None = None,
    depends_on: list[str] | None = None,
) -> FeatureContract:
    return FeatureContract(
        feature=name,
        route_prefix=f"/{name}",
        impl_steps=[PlanStep(title="build", detail="the feature")],
        fragment_paths=fragment_paths or [f"routes/{name}.py"],
        depends_on=depends_on or [],
        exploit_plan="send ' OR 1=1--" if vuln else None,
    )


def feature_plan(
    feature_specs: list[tuple[str, bool]],
    depends_on: dict[str, list[str]] | None = None,
) -> tuple[Plan, FeatureContracts]:
    """Build a plan + contracts from (name, is_vuln) pairs; `depends_on` maps a
    feature to its producers (which splits it into a later wave)."""
    deps = depends_on or {}
    features = [
        vuln_feature(name) if vuln else supporting_feature(name)
        for name, vuln in feature_specs
    ]
    contracts = [
        contract(name, vuln, depends_on=deps.get(name)) for name, vuln in feature_specs
    ]
    plan = Plan(spec_id="spec1", app_theme="shop", pages=["home"], features=features)
    return plan, FeatureContracts(spec_id="spec1", contracts=contracts)


class Authors:
    """Records author calls per feature and drives each call's outcome from a
    per-feature behavior `(call_index) -> session_id | raises`."""

    def __init__(self, behaviors: dict[str, Behavior]) -> None:
        self.behaviors = behaviors
        self.calls: dict[str, list[dict]] = defaultdict(list)
        self.sequence: list[str] = []  # feature names in global call order

    def run(
        self,
        feature: PlanFeature,
        resume: str | None,
        stage: str,
        prior_diff: str | None,
    ) -> str | None:
        call_index = len(self.calls[feature.name])
        self.calls[feature.name].append(
            {"resume": resume, "stage": stage, "prior_diff": prior_diff}
        )
        self.sequence.append(feature.name)
        return self.behaviors[feature.name](call_index)


def always_ok(session_id: str = "sid") -> Behavior:
    return lambda _call_index: session_id


def raise_spawn(reason: SpawnReason) -> Behavior:
    def behavior(_call_index: int) -> str:
        raise SpawnError(reason)

    return behavior


def always_timeout(reason: SpawnReason) -> Behavior:
    return raise_spawn(reason)  # a wallclock reason reads as a timeout


def timeout_then_ok(reason: SpawnReason, session_id: str = "sid") -> Behavior:
    def behavior(call_index: int) -> str:
        if call_index == 0:
            raise SpawnError(reason)
        return session_id

    return behavior


def ok_then_raise_spawn(reason: SpawnReason, session_id: str = "sid") -> Behavior:
    def behavior(call_index: int) -> str:
        if call_index == 0:
            return session_id
        raise SpawnError(reason)

    return behavior


def ok_then_timeout(reason: SpawnReason, session_id: str = "sid") -> Behavior:
    return ok_then_raise_spawn(reason, session_id)


def ok_then_raise_runtime(session_id: str = "sid") -> Behavior:
    def behavior(call_index: int) -> str:
        if call_index == 0:
            return session_id
        raise RuntimeError("author crashed")

    return behavior


def sessionless_then_ok(session_id: str = "sid") -> Behavior:
    """Authors successfully but yields no session id first (str | None → None)."""

    def behavior(call_index: int) -> str | None:
        return None if call_index == 0 else session_id

    return behavior


def ok_timeout_ok(
    reason: SpawnReason, first: str = "sid", last: str = "sid2"
) -> Behavior:
    """Authors OK, times out on the warm fix, then succeeds on the cold retry."""

    def behavior(call_index: int) -> str:
        if call_index == 0:
            return first
        if call_index == 1:
            raise SpawnError(reason)
        return last

    return behavior


@pytest.fixture
def seams(monkeypatch):
    """Install the six pipeline seams: three inert (phase_span, load_scenario,
    BuildLedger.load_merged) plus the caller-supplied author/validate ones."""

    def install(*, author_feature, author_supporting, validate):
        monkeypatch.setattr(
            pipeline_mod, "phase_span", lambda *_a, **_k: contextlib.nullcontext()
        )
        monkeypatch.setattr(pipeline_mod, "load_scenario", lambda _f: ("s", None))
        monkeypatch.setattr(
            pipeline_mod.BuildLedger, "load_merged", lambda *_a, **_k: object()
        )
        monkeypatch.setattr(pipeline_mod, "author_feature", author_feature)
        monkeypatch.setattr(
            pipeline_mod, "author_supporting_feature", author_supporting
        )
        monkeypatch.setattr(pipeline_mod, "_validate_round", validate)

    return install


@pytest.fixture
def run_loop(seams, tmp_path):
    """Drive `_author_and_validate_features` with fake authors from `behaviors`.
    Returns `(degraded_list, Authors)`; `feedback_for(dirty)` or a full `validate`
    override controls each round's validation result."""

    def run(plan, contracts, behaviors, feedback_for=lambda _dirty: {}, validate=None):
        authors = Authors(behaviors)

        async def _author_feature(
            spec,
            feature,
            scenario_text,
            workdir,
            sink,
            meta,
            *,
            stage_name,
            resume=None,
            prior_diff=None,
            **_kw,
        ):
            return authors.run(feature, resume, stage_name, prior_diff)

        async def _author_supporting(
            spec,
            plan,
            feature,
            workdir,
            sink,
            meta,
            *,
            stage_name,
            resume=None,
            prior_diff=None,
            **_kw,
        ):
            return authors.run(feature, resume, stage_name, prior_diff)

        async def _fake_validate(
            spec, plan, workdir, sink, meta, *, image_tag, dirty, skip
        ):
            return feedback_for(set(dirty))

        seams(
            author_feature=_author_feature,
            author_supporting=_author_supporting,
            validate=validate or _fake_validate,
        )
        result = asyncio.run(
            pipeline_mod._author_and_validate_features(
                SimpleNamespace(id="spec1"),
                plan,
                contracts,
                tmp_path,
                SimpleNamespace(),
                pipeline_mod.SpawnMeta(),
                image_tag="tag",
            )
        )
        return result, authors

    return run


@pytest.fixture(autouse=True)
def _no_host_docker_sweep(monkeypatch: pytest.MonkeyPatch) -> None:
    """The real `_best_effort_cleanup` force-removes every `arena-*` container and
    agent-browser session on the host, killing a concurrent run's labs."""
    monkeypatch.setattr(pipeline_mod, "_best_effort_cleanup", lambda: None)
