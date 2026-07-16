"""On-disk fragment presence: `_feature_present` (a route exists iff its fragment
is on disk and non-empty) and `_visible_endpoints`, which drops absent features'
endpoints from the manifest so the lab never advertises a 404."""

from __future__ import annotations

from collections.abc import Sequence
from pathlib import Path

from arena import config as cfg
from arena.feature_contract import FeatureContracts
from arena.plan import Plan, PlanFeature
from arena.spawn import pipeline as pipeline_mod
from arena.spawn.errors import SpawnReason
from tests.conftest import (
    always_timeout,
    contract,
    feature_plan,
    supporting_feature,
    vuln_feature,
)

# fragment_paths are workdir-relative and already carry the `app/` prefix, as a
# real feature_contracts.json does.
_CONTRACTS = FeatureContracts(
    spec_id="spec1",
    contracts=[
        contract("alpha", fragment_paths=["app/routes/alpha.py"]),
        contract(
            "gamma", fragment_paths=["app/routes/gamma.py", "app/schema/gamma.sql"]
        ),
    ],
)


def _lay_app(
    workdir: Path, present: Sequence[str] = (), empty: Sequence[str] = ()
) -> None:
    for rel in (*present, *empty):
        path = workdir / rel
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text("" if rel in empty else "code")


def _present(name: str, workdir: Path) -> bool:
    return pipeline_mod._feature_present(name, _CONTRACTS, workdir)


def test_present_when_all_fragments_on_disk(tmp_path):
    _lay_app(tmp_path, present=["app/routes/alpha.py"])
    assert _present("alpha", tmp_path)


def test_absent_when_fragment_missing(tmp_path):
    assert not _present("alpha", tmp_path)


def test_partial_fragments_is_absent(tmp_path):
    _lay_app(tmp_path, present=["app/routes/gamma.py"])  # app/schema/gamma.sql missing
    assert not _present("gamma", tmp_path)


def test_empty_file_counts_as_absent(tmp_path):
    _lay_app(tmp_path, empty=["app/routes/alpha.py"])
    assert not _present("alpha", tmp_path)


def test_unknown_contract_is_absent(tmp_path):
    assert not _present("ghost", tmp_path)


def _endpoint_contracts(names: list[str]) -> FeatureContracts:
    return FeatureContracts(
        spec_id="spec1",
        contracts=[
            contract(name, fragment_paths=[f"app/routes/{name}.py"]) for name in names
        ],
    )


def test_visible_endpoints_drops_absent_keeps_present(tmp_path):
    plan = Plan(
        spec_id="spec1",
        app_theme="shop",
        pages=["home"],
        features=[vuln_feature("kept"), supporting_feature("gone")],
    )
    contracts = _endpoint_contracts(["kept", "gone"])
    _lay_app(tmp_path, present=["app/routes/kept.py"])  # "gone" has no fragment
    endpoints = ["/", "GET /kept", "GET /gone"]

    visible = pipeline_mod._visible_endpoints(plan, endpoints, contracts, tmp_path)

    assert visible == ["/", "GET /kept"]  # absent feature's route dropped; "/" kept


def test_visible_endpoints_keeps_route_a_present_feature_also_serves(tmp_path):
    # "shared" is absent but "live" (present) serves the same wire → keep it.
    shared = PlanFeature(
        name="shared",
        feature_kind="catalog",
        vuln="none",
        endpoints=[{"method": "GET", "path": "/live"}],
    )
    plan = Plan(
        spec_id="spec1",
        app_theme="shop",
        pages=["home"],
        features=[supporting_feature("live"), shared],
    )
    contracts = _endpoint_contracts(["live", "shared"])
    _lay_app(tmp_path, present=["app/routes/live.py"])  # "shared" absent
    visible = pipeline_mod._visible_endpoints(plan, ["GET /live"], contracts, tmp_path)
    assert visible == ["GET /live"]  # shared route kept because "live" serves it


def test_degraded_feature_present_on_disk_keeps_its_endpoints(
    run_loop, tmp_path, monkeypatch
):
    # A timed-out feature is over-reported as degraded (conservative, pre-sanity),
    # but if its fragments exist on disk its routes are still served — the intended
    # asymmetry: degraded stays listed, endpoints kept.
    monkeypatch.setattr(cfg, "MIN_VULN_PASS_RATIO", 0.0)
    plan, contracts = feature_plan([("search", True)])
    behaviors = {"search": always_timeout(SpawnReason.FEATURE_WALLCLOCK)}
    degraded, _authors = run_loop(plan, contracts, behaviors)
    assert degraded == ["search"]  # over-reported even though present on disk below

    # Simulate sanity having produced the fragment after the timeout.
    frag = tmp_path / "routes" / "search.py"
    frag.parent.mkdir(parents=True, exist_ok=True)
    frag.write_text("code")
    visible = pipeline_mod._visible_endpoints(
        plan, ["GET /search"], contracts, tmp_path
    )
    assert visible == ["GET /search"]  # kept: present on disk
