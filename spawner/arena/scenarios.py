"""Resolve the capability scenario for a planned feature.

Scenarios live in the `capabilities/` taxonomy (see `arena/capabilities.py`).
The spec's exploit pick fixes the exact `(category, capability, level)`, so the
scenario is resolved deterministically from the feature's capability — the
planner does not choose it. `with_resolved_scenarios` returns a copy of the plan
with the resolved path recorded on each vuln feature, so authoring and
exploit-verification share the same one.
"""

from pathlib import Path

from .capabilities import CapabilityRegistry, Scenario
from .plan import Plan, PlanFeature
from .spec import Spec

REGISTRY = CapabilityRegistry.load(Path(__file__).resolve().parent.parent)


class ScenarioMissingError(Exception):
    """No capability scenario resolved and no generic fallback present."""


def auth_strength_scenario(spec: Spec) -> Scenario | None:
    """The lab-wide auth-strength scenario for the spec's identity level, resolved
    from `capabilities/identity/auth-strength/<level>/`, or None when the lab has
    no auth (`auth_strength` is None). Raises when a set level has no YAML on disk
    — a missing technique block would silently ship an auth-less lab."""
    level = spec.identity.auth_strength
    if level is None:
        return None
    scenario = REGISTRY.lab_wide_for("identity", "auth-strength", level)
    if scenario is None:
        raise ScenarioMissingError(
            f"auth_strength={level} but no lab-wide scenario under "
            f"capabilities/identity/auth-strength/{level}/"
        )
    return scenario


def with_resolved_scenarios(plan: Plan, spec: Spec) -> Plan:
    """Return a copy of `plan` with each vuln feature's `scenario` resolved from
    the spec's exploit pick for that feature's capability. Recording the path lets
    every later stage (authoring, exploit verification) read the same scenario.

    The input plan is not mutated. The spec is authoritative: any `scenario` the
    planner agent left on plan.json is overwritten, and the resolution is
    deterministic, so calling this again (e.g. on resume) yields the same plan."""
    resolved = plan.model_copy(deep=True)
    for feature in resolved.features:
        if feature.vuln == "none":
            continue
        exploit = spec.exploit_for(feature.vuln)
        if exploit is None:
            raise ScenarioMissingError(
                f"feature {feature.name!r} hosts vuln {feature.vuln!r} but the spec "
                f"has no matching exploit"
            )
        try:
            scenario = REGISTRY.scenario_for(
                exploit.category, exploit.capability, exploit.level
            )
        except (FileNotFoundError, ValueError) as exc:
            raise ScenarioMissingError(str(exc)) from exc
        feature.scenario = scenario.path
    return resolved


def load_scenario(feature: PlanFeature) -> tuple[str, Scenario]:
    """Return the composed prompt block + typed `Scenario` for `feature`, looked
    up by the capability-scenario path recorded on it (`with_resolved_scenarios`
    sets this from the spec, so the spec is not needed here). Raises if the feature
    has no resolved scenario or its path is gone from disk."""
    scenario = REGISTRY.get(feature.scenario) if feature.scenario else None
    if scenario is None:
        raise ScenarioMissingError(
            f"feature {feature.name!r} has no resolved scenario "
            f"(scenario={feature.scenario!r}); with_resolved_scenarios must run first"
        )
    return scenario.as_prompt_block(), scenario
