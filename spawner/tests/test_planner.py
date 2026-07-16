"""Tests for the planner stage's post-processing: it resolves each vuln feature's
scenario from the spec and persists the resolved plan, so the plan.json on disk
matches the in-memory plan threaded through the rest of the pipeline."""

import asyncio
import json

from arena.budget import SpawnMeta
from arena.plan import Endpoint, Plan, PlanFeature
from arena.progress import LoggingSink
from arena.spawn import planner as planner_mod
from arena.spec import Spec

_CANONICAL_SQLI_L1 = "exploit/input-validation/sql-injection/L1/sql-injection.yaml"


def _spec() -> Spec:
    return Spec.model_validate(
        {
            "id": "plan-test",
            "name": "Plan",
            "exploits": [
                {"category": "input-validation", "capability": "sql-injection", "level": "L1"},
            ],
            "scale": {"enumeratedRoutes": "L1", "routingComplexity": "L1"},
            "techStack": {"backend": "flask", "database": "sqlite", "frontend": "none"},
            "flavor": {"theme": "ecommerce"},
        }
    )


def _unresolved_plan() -> Plan:
    # What the planner agent produces: a vuln feature with no scenario pinned.
    return Plan(
        spec_id="plan-test",
        app_theme="store",
        pages=["home"],
        features=[
            PlanFeature(
                name="search",
                feature_kind="search",
                vuln="sql-injection",
                endpoints=[Endpoint(method="GET", path="/s", vulnerable=True)],
            ),
            PlanFeature(
                name="catalog",
                feature_kind="list",
                vuln="none",
                endpoints=[Endpoint(method="GET", path="/c")],
            ),
        ],
    )


def test_run_planner_resolves_and_persists_scenarios(tmp_path, monkeypatch) -> None:
    spec = _spec()

    async def _fake_stage(*a, **k):  # stand in for the planner agent run
        return _unresolved_plan(), None

    monkeypatch.setattr(planner_mod, "stage_options", lambda **k: object())
    monkeypatch.setattr(planner_mod, "run_agent_stage", _fake_stage)

    plan = asyncio.run(planner_mod.run_planner(spec, tmp_path, LoggingSink(), SpawnMeta()))

    # The returned in-memory plan carries the resolved scenario...
    assert plan.features[0].scenario == _CANONICAL_SQLI_L1
    # ...and plan.json on disk now matches it (no disk/memory disagreement).
    on_disk = json.loads((tmp_path / "plan.json").read_text(encoding="utf-8"))
    by_name = {f["name"]: f for f in on_disk["features"]}
    assert by_name["search"]["scenario"] == _CANONICAL_SQLI_L1
    assert by_name["catalog"]["scenario"] is None  # supporting feature, never resolved
