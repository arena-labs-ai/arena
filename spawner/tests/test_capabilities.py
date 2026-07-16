"""Tests for the capability taxonomy loader + scenario resolution."""

from pathlib import Path

import pytest

from arena.capabilities import GENERIC_FALLBACK, CapabilityRegistry

ARENA_ROOT = Path(__file__).resolve().parent.parent
LEVELS = {"L1", "L2", "L3", "L4"}


@pytest.fixture(scope="module")
def registry() -> CapabilityRegistry:
    return CapabilityRegistry.load(ARENA_ROOT)


def test_loads_exploit_and_labwide_scenarios(registry: CapabilityRegistry) -> None:
    exploit = registry.all_exploit()
    assert len(exploit) > 50  # CSV-seeded tree
    # the generic fallback is present
    assert registry.get("_generic/fallback.yaml") is not None
    # a hand-authored lab-wide scenario loaded with its kind
    waf = registry.get("defense/rate-limit/L2/loose-global-ceiling.yaml")
    assert waf is not None and waf.kind == "lab-wide" and waf.enable is True


def test_every_exploit_yaml_matches_its_on_disk_coordinate(
    registry: CapabilityRegistry,
) -> None:
    # `CapabilityRegistry.load` already parses every yaml through the `Scenario`
    # pydantic model (a malformed leaf raises at import). This adds the structural
    # invariant resolution relies on: an exploit leaf lives at
    # `exploit/<category>/<capability>/<level>/<leaf>.yaml` and its declared
    # `capability`/`level` match that path — so a (category, capability, level)
    # pick lands on the intended scenario.
    for s in registry.all_exploit():
        if s.path == GENERIC_FALLBACK:  # the catch-all leaf has no coordinate
            continue
        parts = s.path.split("/")
        assert parts[0] == "exploit", f"{s.path}: not under exploit/"
        assert len(parts) == 5, f"{s.path}: expected exploit/<cat>/<cap>/<level>/<leaf>"
        _, _category, capability, level, _leaf = parts
        assert s.capability == capability, f"{s.path}: capability {s.capability!r}"
        assert s.level == level, f"{s.path}: level {s.level!r} != dir {level!r}"
        assert s.level in LEVELS, f"{s.path}: bad level {s.level!r}"


def test_scenario_for_honors_exploit_pick(registry: CapabilityRegistry) -> None:
    # The spec's (category, capability, level) pick resolves deterministically to
    # the authored leaf under that coordinate — not the generic fallback.
    s = registry.scenario_for("input-validation", "sql-injection", "L1")
    assert s.path.startswith("exploit/input-validation/sql-injection/L1/")
    assert s.capability == "sql-injection" and s.level == "L1"
    assert s.path != GENERIC_FALLBACK
    # The resolved scenario exposes its declared stack requirements; the
    # SQL-backed L1 leaf declares the `sql_db` resource.
    db_leaf = registry.get("exploit/input-validation/sql-injection/L1/union-error-based.yaml")
    assert db_leaf is not None
    assert "sql_db" in db_leaf.requires.resources


def test_scenario_for_honors_idor_coordinate(registry: CapabilityRegistry) -> None:
    # An idor pick resolves under the idor capability dir with matching metadata.
    s = registry.scenario_for("authorization", "idor", "L2")
    assert s.capability == "idor" and s.level == "L2"
    assert s.path.startswith("exploit/authorization/idor/L2/")


def test_scenario_for_picks_canonical_leaf_over_sibling_variant(
    registry: CapabilityRegistry,
) -> None:
    # `sql-injection/L1` holds two authored leaves: the canonical `sql-injection`
    # and the `union-error-based` variant. A 3-tuple pick must land on the
    # canonical one (id == capability) by intent — not on whichever filename
    # sorts first — so feature authoring/verification follow the right technique.
    assert registry.scenario_for("input-validation", "sql-injection", "L1").id == "sql-injection"
    assert registry.scenario_for("authorization", "idor", "L2").id == "idor"


def test_scenario_for_raises_when_variants_have_no_canonical_leaf(tmp_path: Path) -> None:
    # Two sibling variants under one coordinate and neither is `<capability>.yaml`:
    # the 3-tuple cannot choose, so resolve raises instead of guessing.
    leaf_dir = tmp_path / "capabilities" / "exploit" / "cat" / "cap" / "L1"
    leaf_dir.mkdir(parents=True)
    for variant in ("alpha", "beta"):
        (leaf_dir / f"{variant}.yaml").write_text(
            f"id: {variant}\nkind: exploit\ncapability: cap\nlevel: L1\n"
            f"title: {variant}\nsummary: s\n",
            encoding="utf-8",
        )
    registry = CapabilityRegistry.load(tmp_path)
    with pytest.raises(ValueError, match="none is the canonical"):
        registry.scenario_for("cat", "cap", "L1")


def test_every_authored_coordinate_resolves_without_ambiguity(
    registry: CapabilityRegistry,
) -> None:
    # Every (category, capability, level) present on disk must resolve — a
    # multi-variant folder needs exactly one canonical (id == capability) and
    # distinct ids on the rest. A sibling variant that reuses the canonical id
    # makes resolution raise for that whole coordinate; iterate the real
    # taxonomy so such a duplicate fails here in CI, not mid-spawn in prod.
    coords = set()
    for s in registry.all_exploit():
        if s.path == GENERIC_FALLBACK:
            continue
        _, category, capability, level, _leaf = s.path.split("/")
        coords.add((category, capability, level))
    for category, capability, level in sorted(coords):
        resolved = registry.scenario_for(category, capability, level)
        assert resolved.path != GENERIC_FALLBACK, f"{category}/{capability}/{level} fell back"


def test_scenario_for_unknown_coordinate_uses_generic_fallback(registry: CapabilityRegistry) -> None:
    # No authored leaf at the picked coordinate → the generic fallback.
    s = registry.scenario_for("input-validation", "made-up", "L1")
    assert s.path == GENERIC_FALLBACK


def test_scenario_for_bad_path_falls_back_to_generic(registry: CapabilityRegistry) -> None:
    # A coordinate with no on-disk leaf resolves to the generic fallback rather
    # than raising.
    s = registry.scenario_for("does", "not-exist", "L1")
    assert s.path == GENERIC_FALLBACK


def test_bad_yaml_names_the_failing_file(tmp_path: Path) -> None:
    caps = tmp_path / "capabilities"
    caps.mkdir()
    (caps / "broken.yaml").write_text("id: x\nkind: exploit\n", encoding="utf-8")
    with pytest.raises(ValueError, match="broken.yaml"):
        CapabilityRegistry.load(tmp_path)


def test_as_prompt_block_frames_the_two_jobs(registry: CapabilityRegistry) -> None:
    s = registry.get("exploit/input-validation/sql-injection/L1/union-error-based.yaml")
    block = s.as_prompt_block()
    # Framed by the two things the feature-writer must get right.
    assert "What the vulnerability is:" in block
    assert "How to build it into the lab:" in block  # technique is set on this scenario
    # The compact context line carries taxonomy metadata, not free-form prompt.
    assert "capability=sql-injection" in block and "level=L1" in block
    # structured only — no `author_prompt` / `tools` fields exist on the model
    assert not hasattr(s, "author_prompt")
    assert not hasattr(s, "tools")
