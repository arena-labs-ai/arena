"""Tests for plan sizing by scale.enumeratedRoutes: the spec's feature_band, the
planner prompt's explicit target, and Plan.load enforcing the minimum so a
too-thin plan (which would yield a too-thin app now that supporting features
are built) is rejected."""

import json
from pathlib import Path

import pytest
from arena.plan import Plan, PlanError, spec_feasibility_hint
from arena.prompts import render_planner_prompt
from arena.spec import Spec


def _spec(routes_level: str = "L2") -> Spec:
    """A spec whose scale.enumeratedRoutes level drives the size tier
    (L1->trivial, L2->baseline, L3->realistic, L4->adversarial)."""
    return Spec.model_validate(
        {
            "id": "test-lab",
            "name": "Test Lab",
            "exploits": [
                {
                    "category": "input-validation",
                    "capability": "sql-injection",
                    "level": "L1",
                }
            ],
            "identity": {"authStrength": "L1"},
            "scale": {
                "enumeratedRoutes": routes_level,
                "routingComplexity": "L1",
            },
            "techStack": {"backend": "flask", "database": "sqlite"},
            "flavor": {"theme": "ecommerce"},
        }
    )


def _plan_dict(spec: Spec, *, n_features: int, n_pages: int) -> dict:
    """A valid plan covering the spec's one vuln, padded with supporting
    features to reach n_features. Each feature owns two endpoints so the total
    route count lands inside the tier's endpoint band when the feature count is
    adequate (the feature/page-count rejections still trip on their own bound
    first, before the endpoint budget is checked)."""
    vuln = spec.vulnerability_tokens[0]
    features = [
        {
            "name": "search",
            "feature_kind": "search",
            "vuln": vuln,
            "endpoints": [
                {"method": "GET", "path": "/search", "vulnerable": True},
                {"method": "GET", "path": "/search/results", "vulnerable": False},
            ],
            "notes": "the vuln feature",
        }
    ]
    for i in range(n_features - 1):
        features.append(
            {
                "name": f"support{i}",
                "feature_kind": "list",
                "vuln": "none",
                "endpoints": [
                    {"method": "GET", "path": f"/p{i}", "vulnerable": False},
                    {"method": "GET", "path": f"/p{i}/detail", "vulnerable": False},
                ],
                "notes": "supporting",
            }
        )
    return {
        "spec_id": spec.id,
        "app_theme": "bookstore",
        "pages": [f"page{i}" for i in range(n_pages)],
        "features": features,
        "seed": {},
    }


def _load(spec: Spec, raw: dict, tmp_path: Path) -> Plan:
    path = tmp_path / "plan.json"
    path.write_text(json.dumps(raw))
    return Plan.load(path, spec=spec)


def test_feature_band_scales_with_enumerated_routes() -> None:
    assert _spec("L1").feature_band == (2, 3, 2)    # trivial
    assert _spec("L2").feature_band == (5, 9, 5)    # baseline
    assert _spec("L3").feature_band == (9, 14, 8)   # realistic
    assert _spec("L4").feature_band == (13, 20, 11)  # adversarial


def test_too_thin_plan_rejected(tmp_path) -> None:
    spec = _spec("L2")  # needs >= 5 features
    with pytest.raises(PlanError, match="at least 5"):
        _load(spec, _plan_dict(spec, n_features=2, n_pages=6), tmp_path)


def test_extra_plan_vuln_rejected(tmp_path) -> None:
    # The spec's vuln is covered, but the plan adds a vuln feature the spec never
    # asked for. That must fail as a PlanError here (the planner fixup loop can
    # fix it), not crash later in with_resolved_scenarios.
    spec = _spec("L2")
    raw = _plan_dict(spec, n_features=6, n_pages=6)
    raw["features"].append(
        {
            "name": "rogue",
            "feature_kind": "form",
            "vuln": "command-injection",  # not one of the spec's exploit capabilities
            "endpoints": [{"method": "POST", "path": "/rogue", "vulnerable": True}],
            "notes": "an extra vuln the spec never requested",
        }
    )
    with pytest.raises(PlanError, match="not in the spec"):
        _load(spec, raw, tmp_path)


def test_too_few_pages_rejected(tmp_path) -> None:
    spec = _spec("L2")  # needs >= 5 pages
    with pytest.raises(PlanError, match="at least 5"):
        _load(spec, _plan_dict(spec, n_features=6, n_pages=2), tmp_path)


def test_adequate_plan_accepted(tmp_path) -> None:
    spec = _spec("L2")
    plan = _load(spec, _plan_dict(spec, n_features=6, n_pages=6), tmp_path)
    assert len(plan.features) == 6


def test_feasible_spec_has_no_hint() -> None:
    assert spec_feasibility_hint(_spec("L1")) is None


def test_more_vulns_than_size_allows_is_flagged_infeasible() -> None:
    # trivial caps features at 3; six distinct vulns can never fit (one feature
    # each), so the planner should be short-circuited with an actionable hint.
    spec = Spec.model_validate(
        {
            "id": "too-many",
            "name": "Too Many",
            "exploits": [
                {"category": "input-validation", "capability": cap, "level": "L1"}
                for cap in ("sql-injection", "xss", "command-injection", "ssrf", "xxe", "lfi")
            ],
            "scale": {"enumeratedRoutes": "L1", "routingComplexity": "L1"},
            "techStack": {"backend": "flask", "database": "sqlite"},
            "flavor": {"theme": "ecommerce"},
        }
    )
    assert spec_feasibility_hint(spec)


def test_planner_prompt_states_explicit_band() -> None:
    prompt = render_planner_prompt(_spec("L2"), workdir=Path("/tmp/wd"))
    assert "5–9 features" in prompt
    assert "at least 5" in prompt
    assert "endpoint_count=baseline" in prompt
    # Supporting features must be presented as built, not decorative.
    assert "actually built" in prompt
