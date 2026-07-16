"""Tests for FeatureContract validation + dependency-wave computation."""

from __future__ import annotations

import pytest

from arena.feature_contract import (
    ContractNav,
    FeatureContract,
    FeatureContractError,
    FeatureContracts,
    PlanStep,
)
from arena.plan import Plan, PlanFeature


def _plan(*features: PlanFeature, spec_id: str = "spec1") -> Plan:
    return Plan(
        spec_id=spec_id,
        app_theme="shop",
        pages=["home"],
        features=list(features),
    )


def _vuln_feature(name: str, vuln: str = "sqli_classic") -> PlanFeature:
    return PlanFeature(
        name=name,
        feature_kind="search",
        vuln=vuln,
        endpoints=[{"method": "GET", "path": f"/{name}", "vulnerable": True}],
    )


def _supporting_feature(name: str) -> PlanFeature:
    return PlanFeature(
        name=name,
        feature_kind="catalog",
        vuln="none",
        endpoints=[{"method": "GET", "path": f"/{name}"}],
    )


def _contract(name: str, **kw) -> FeatureContract:
    kw.setdefault("route_prefix", f"/{name}")
    kw.setdefault("impl_steps", [PlanStep(title="build", detail="the feature")])
    kw.setdefault("fragment_paths", [f"routes/{name}.py"])
    return FeatureContract(feature=name, **kw)


def _vuln_contract(name: str, **kw) -> FeatureContract:
    kw.setdefault("exploit_plan", "send ' OR 1=1-- to /search?q=")
    return _contract(name, **kw)


def test_valid_contracts_pass_and_expose_by_feature() -> None:
    plan = _plan(_vuln_feature("search"), _supporting_feature("catalog"))
    fc = FeatureContracts(
        spec_id="spec1",
        contracts=[
            _vuln_contract("search", table_names=["products"], nav=ContractNav(label="Search", slot=10)),
            _contract("catalog", table_names=["catalog_items"]),
        ],
    )
    fc.validate_against_plan(plan)  # no raise
    assert set(fc.by_feature()) == {"search", "catalog"}


def test_missing_contract_for_plan_feature_raises() -> None:
    plan = _plan(_vuln_feature("search"), _supporting_feature("catalog"))
    fc = FeatureContracts(spec_id="spec1", contracts=[_vuln_contract("search")])
    with pytest.raises(FeatureContractError, match="no contract for plan features.*catalog"):
        fc.validate_against_plan(plan)


def test_contract_for_unknown_feature_raises() -> None:
    plan = _plan(_vuln_feature("search"))
    fc = FeatureContracts(
        spec_id="spec1",
        contracts=[_vuln_contract("search"), _contract("ghost")],
    )
    with pytest.raises(FeatureContractError, match="unknown features.*ghost"):
        fc.validate_against_plan(plan)


def test_duplicate_route_prefix_raises() -> None:
    plan = _plan(_vuln_feature("search"), _supporting_feature("catalog"))
    fc = FeatureContracts(
        spec_id="spec1",
        contracts=[
            _vuln_contract("search", route_prefix="/x"),
            _contract("catalog", route_prefix="/x"),
        ],
    )
    with pytest.raises(FeatureContractError, match="route_prefix '/x'"):
        fc.validate_against_plan(plan)


def test_route_prefix_must_start_with_slash() -> None:
    plan = _plan(_vuln_feature("search"))
    fc = FeatureContracts(spec_id="spec1", contracts=[_vuln_contract("search", route_prefix="search")])
    with pytest.raises(FeatureContractError, match="must start with '/'"):
        fc.validate_against_plan(plan)


def test_shared_table_ownership_raises() -> None:
    plan = _plan(_vuln_feature("search"), _supporting_feature("catalog"))
    fc = FeatureContracts(
        spec_id="spec1",
        contracts=[
            _vuln_contract("search", table_names=["items"]),
            _contract("catalog", table_names=["items"]),
        ],
    )
    with pytest.raises(FeatureContractError, match="table 'items' owned by both"):
        fc.validate_against_plan(plan)


def test_overlapping_fragment_paths_raises() -> None:
    plan = _plan(_vuln_feature("search"), _supporting_feature("catalog"))
    fc = FeatureContracts(
        spec_id="spec1",
        contracts=[
            _vuln_contract("search", fragment_paths=["routes/x.py"]),
            _contract("catalog", fragment_paths=["routes/x.py"]),
        ],
    )
    with pytest.raises(FeatureContractError, match="fragment path 'routes/x.py'"):
        fc.validate_against_plan(plan)


def test_vuln_feature_without_exploit_plan_raises() -> None:
    plan = _plan(_vuln_feature("search"))
    fc = FeatureContracts(
        spec_id="spec1",
        contracts=[_contract("search", exploit_plan=None)],
    )
    with pytest.raises(FeatureContractError, match="no exploit_plan"):
        fc.validate_against_plan(plan)


def test_unknown_dependency_raises() -> None:
    plan = _plan(_vuln_feature("search"))
    fc = FeatureContracts(
        spec_id="spec1",
        contracts=[_vuln_contract("search", depends_on=["ghost"])],
    )
    with pytest.raises(FeatureContractError, match="depends on unknown feature 'ghost'"):
        fc.validate_against_plan(plan)


def test_empty_impl_steps_raises() -> None:
    plan = _plan(_supporting_feature("catalog"))
    fc = FeatureContracts(
        spec_id="spec1",
        contracts=[
            FeatureContract(
                feature="catalog",
                route_prefix="/catalog",
                fragment_paths=["routes/catalog.py"],
                impl_steps=[],
            )
        ],
    )
    with pytest.raises(FeatureContractError, match="no impl_steps"):
        fc.validate_against_plan(plan)


def test_empty_fragment_paths_raises() -> None:
    plan = _plan(_supporting_feature("catalog"))
    fc = FeatureContracts(
        spec_id="spec1",
        contracts=[
            FeatureContract(
                feature="catalog",
                route_prefix="/catalog",
                fragment_paths=[],
                impl_steps=[PlanStep(title="build", detail="the feature")],
            )
        ],
    )
    with pytest.raises(FeatureContractError, match="no fragment_paths"):
        fc.validate_against_plan(plan)


def test_uses_table_owned_by_same_wave_feature_raises() -> None:
    # search reads catalog's table but doesn't depend on it → same wave → rejected.
    plan = _plan(_vuln_feature("search"), _supporting_feature("catalog"))
    fc = FeatureContracts(
        spec_id="spec1",
        contracts=[
            _vuln_contract("search", uses_tables=["products"]),
            _contract("catalog", table_names=["products"]),
        ],
    )
    with pytest.raises(FeatureContractError, match="reads table 'products' owned by 'catalog'"):
        fc.validate_against_plan(plan)


def test_uses_table_with_dependency_ok() -> None:
    plan = _plan(_vuln_feature("search"), _supporting_feature("catalog"))
    fc = FeatureContracts(
        spec_id="spec1",
        contracts=[
            _vuln_contract("search", uses_tables=["products"], depends_on=["catalog"]),
            _contract("catalog", table_names=["products"]),
        ],
    )
    fc.validate_against_plan(plan)  # producer is in an earlier wave → ok


def test_uses_skeleton_base_table_needs_no_dependency() -> None:
    # `users` is owned by no contract (skeleton-seeded) → readable without a dep.
    plan = _plan(_vuln_feature("search"))
    fc = FeatureContracts(
        spec_id="spec1",
        contracts=[_vuln_contract("search", uses_tables=["users"])],
    )
    fc.validate_against_plan(plan)


def test_links_to_unknown_feature_raises() -> None:
    plan = _plan(_vuln_feature("search"))
    fc = FeatureContracts(
        spec_id="spec1", contracts=[_vuln_contract("search", links_to=["ghost"])]
    )
    with pytest.raises(FeatureContractError, match="links_to unknown feature 'ghost'"):
        fc.validate_against_plan(plan)


def test_links_to_same_wave_raises() -> None:
    # search links into catalog's page but doesn't depend on it → same wave → rejected.
    plan = _plan(_vuln_feature("search"), _supporting_feature("catalog"))
    fc = FeatureContracts(
        spec_id="spec1",
        contracts=[_vuln_contract("search", links_to=["catalog"]), _contract("catalog")],
    )
    with pytest.raises(FeatureContractError, match="links into the page of 'catalog'"):
        fc.validate_against_plan(plan)


def test_links_to_with_dependency_ok() -> None:
    plan = _plan(_vuln_feature("search"), _supporting_feature("catalog"))
    fc = FeatureContracts(
        spec_id="spec1",
        contracts=[
            _vuln_contract("search", links_to=["catalog"], depends_on=["catalog"]),
            _contract("catalog"),
        ],
    )
    fc.validate_against_plan(plan)  # catalog is an earlier wave → ok


def test_waves_group_independent_features_and_respect_deps() -> None:
    plan = _plan(
        _supporting_feature("auth"),
        _supporting_feature("catalog"),
        _vuln_feature("checkout"),
        _supporting_feature("profile"),
    )
    fc = FeatureContracts(
        spec_id="spec1",
        contracts=[
            _contract("auth"),
            _contract("catalog", depends_on=["auth"]),
            _vuln_contract("checkout", depends_on=["catalog", "auth"]),
            _contract("profile", depends_on=["auth"]),
        ],
    )
    fc.validate_against_plan(plan)
    waves = fc.waves()
    assert waves == [["auth"], ["catalog", "profile"], ["checkout"]]


def test_no_dependencies_is_one_parallel_wave() -> None:
    fc = FeatureContracts(
        spec_id="spec1",
        contracts=[_contract("a"), _contract("b"), _contract("c")],
    )
    assert fc.waves() == [["a", "b", "c"]]


def test_dependency_cycle_raises() -> None:
    fc = FeatureContracts(
        spec_id="spec1",
        contracts=[_contract("a", depends_on=["b"]), _contract("b", depends_on=["a"])],
    )
    with pytest.raises(FeatureContractError, match="dependency cycle"):
        fc.waves()


def test_load_round_trip(tmp_path) -> None:
    plan = _plan(_vuln_feature("search"))
    contracts = FeatureContracts(
        spec_id="spec1",
        contracts=[
            _vuln_contract(
                "search",
                impl_steps=[PlanStep(title="route", detail="GET /search")],
                table_names=["products"],
            )
        ],
    )
    path = tmp_path / "feature_contracts.json"
    path.write_text(contracts.model_dump_json(indent=2))
    loaded = FeatureContracts.load(path, plan=plan)
    assert loaded.by_feature()["search"].impl_steps[0].title == "route"
