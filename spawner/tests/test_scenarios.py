"""Tests for capability-scenario resolution + lookup: the orchestrator resolves one
concrete scenario per vuln feature from the spec's exploit pick (returning a new
plan), and `load_scenario` reads that path without needing the spec."""

import pytest

from arena.plan import Endpoint, Plan, PlanFeature
from arena.scenarios import ScenarioMissingError, load_scenario, with_resolved_scenarios
from arena.spec import Spec

_CANONICAL_SQLI_L1 = "exploit/input-validation/sql-injection/L1/sql-injection.yaml"


def _spec() -> Spec:
    return Spec.model_validate(
        {
            "id": "scn-test",
            "name": "Scn",
            "exploits": [
                {"category": "input-validation", "capability": "sql-injection", "level": "L1"},
            ],
            "scale": {"enumeratedRoutes": "L1", "routingComplexity": "L1"},
            "techStack": {"backend": "flask", "database": "sqlite", "frontend": "none"},
            "flavor": {"theme": "ecommerce"},
        }
    )


def _plan(vuln: str = "sql-injection") -> Plan:
    return Plan(
        spec_id="scn-test",
        app_theme="store",
        pages=["home"],
        features=[
            PlanFeature(
                name="search",
                feature_kind="search",
                vuln=vuln,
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


def test_records_canonical_path_on_vuln_features() -> None:
    resolved = with_resolved_scenarios(_plan(), _spec())
    # The vuln feature gets the canonical sql-injection L1 leaf (not the
    # union-error-based sibling), recorded for every later stage to reuse.
    assert resolved.features[0].scenario == _CANONICAL_SQLI_L1
    # A supporting feature hosts no vuln, so it is never resolved.
    assert resolved.features[1].scenario is None


def test_does_not_mutate_the_input_plan() -> None:
    plan = _plan()
    resolved = with_resolved_scenarios(plan, _spec())
    # Functional: the original plan is untouched; the returned copy carries the pin.
    assert plan.features[0].scenario is None
    assert resolved.features[0].scenario == _CANONICAL_SQLI_L1
    assert resolved is not plan


def test_is_deterministic_on_repeat() -> None:
    spec = _spec()
    first = with_resolved_scenarios(_plan(), spec).features[0].scenario
    second = with_resolved_scenarios(_plan(), spec).features[0].scenario  # e.g. on resume
    assert first == second == _CANONICAL_SQLI_L1


def test_overrides_a_planner_supplied_scenario() -> None:
    # The spec is authoritative: a `scenario` the planner agent left on plan.json
    # must not drive authoring/verification — it is overwritten with the spec's
    # (category, capability, level) pick.
    plan = _plan()
    plan.features[0].scenario = "exploit/authorization/idor/L2/idor.yaml"  # wrong, planner-set
    resolved = with_resolved_scenarios(plan, _spec())
    assert resolved.features[0].scenario == _CANONICAL_SQLI_L1


def test_load_scenario_reads_the_path_without_a_spec() -> None:
    resolved = with_resolved_scenarios(_plan(), _spec())
    block, scenario = load_scenario(resolved.features[0])  # no spec argument
    assert scenario.capability == "sql-injection" and scenario.level == "L1"
    assert "What the vulnerability is:" in block


def test_load_scenario_raises_when_feature_unresolved() -> None:
    feature = PlanFeature(
        name="x",
        feature_kind="search",
        vuln="sql-injection",
        endpoints=[Endpoint(method="GET", path="/s", vulnerable=True)],
    )
    with pytest.raises(ScenarioMissingError):
        load_scenario(feature)


def test_raises_when_spec_lacks_the_capability() -> None:
    # A vuln feature whose capability the spec never picked is a planning bug.
    with pytest.raises(ScenarioMissingError):
        with_resolved_scenarios(_plan(vuln="made-up-capability"), _spec())
