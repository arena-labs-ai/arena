"""Tests for the build ledger (realized-state record) and its prompt threading."""

from pathlib import Path

from arena.build_ledger import (
    BuildLedger,
    LedgerComponent,
    LedgerDataShape,
    LedgerNavEntry,
)


def _populated() -> BuildLedger:
    return BuildLedger(
        style_tokens={"primary": "#2563eb", "font": "Inter"},
        shared_layout="render_page",
        pages=["home", "catalog"],
        nav=[LedgerNavEntry(label="Catalog", href="/catalog", feature="catalog")],
        components=[
            LedgerComponent(name="render_card", kind="partial", summary="product card")
        ],
        data_shapes=[
            LedgerDataShape(table="products", columns=["id", "title"], owner="catalog")
        ],
        features_done=["catalog"],
    )


def test_round_trip(tmp_path: Path) -> None:
    path = tmp_path / "build_ledger.json"
    path.write_text(_populated().model_dump_json())
    loaded = BuildLedger.load_or_empty(path)
    assert loaded.shared_layout == "render_page"
    assert loaded.nav[0].label == "Catalog"
    assert loaded.data_shapes[0].columns == ["id", "title"]


def test_load_malformed_file_degrades_to_empty(tmp_path: Path) -> None:
    # The file is agent-authored, so a missing/malformed one must degrade to empty,
    # not crash the run.
    assert BuildLedger.load_or_empty(tmp_path / "nope.json").is_empty()
    path = tmp_path / "build_ledger.json"
    path.write_text("{not valid json")
    assert BuildLedger.load_or_empty(path).is_empty()


def test_render_prompt_block_lists_realized_state() -> None:
    assert BuildLedger().render_prompt_block() == ""  # empty -> no section
    block = _populated().render_prompt_block()
    assert "render_page" in block
    assert "Catalog" in block and "/catalog" in block
    assert "render_card" in block
    assert "products(id, title)" in block
    assert "primary=#2563eb" in block


def test_feature_prompt_includes_ledger_block_when_present() -> None:
    from arena.plan import Endpoint, PlanFeature
    from arena.prompts import render_feature_prompt
    from arena.spec import Spec

    spec = Spec.model_validate(
        {
            "id": "t", "name": "T",
            "exploits": [
                {"category": "input-validation", "capability": "sql-injection", "level": "L1"}
            ],
            "identity": {"authStrength": "L1"},
            "scale": {"enumeratedRoutes": "L1", "routingComplexity": "L1"},
            "techStack": {"backend": "flask", "frontend": "vanilla", "database": "sqlite"},
            "flavor": {"theme": "ecommerce"},
        }
    )
    feature = PlanFeature(
        name="search", feature_kind="search", vuln="sql-injection",
        endpoints=[Endpoint(method="GET", path="/search", vulnerable=True)],
    )

    without = render_feature_prompt(
        spec, feature, workdir=Path("/tmp/wd"),
        scenario="S",
    )
    assert "What already exists in this lab" not in without

    with_ledger = render_feature_prompt(
        spec, feature, workdir=Path("/tmp/wd"),
        scenario="S", ledger=_populated(),
    )
    assert "What already exists in this lab" in with_ledger
    assert "render_page" in with_ledger
