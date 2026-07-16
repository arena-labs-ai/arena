"""Drift guard: every ThemePreset value must have a `theme-<preset>` skill.

The theme skills live in the arena-spawner plugin and are enabled via the Skill
tool (see `prompts.theme_skill_name` and `test_prompts.py` for the wiring). This
test only guards the enum↔skill correspondence: a new ThemePreset without a
matching skill — or a skill whose name doesn't match its directory — fails here.
"""

from pathlib import Path
from typing import get_args

import pytest

from arena.spec import ThemePreset

REPO_ROOT = Path(__file__).resolve().parent.parent
SKILLS_DIR = REPO_ROOT / "plugin" / "skills"

THEME_PRESETS = list(get_args(ThemePreset))


def _frontmatter(text: str) -> dict[str, str]:
    """Parse the leading ``---`` YAML frontmatter into a flat dict (top-level keys)."""
    assert text.startswith("---"), "SKILL.md must open with a --- frontmatter block"
    end = text.find("\n---", 3)
    assert end != -1, "SKILL.md frontmatter is not terminated by a --- line"
    fields: dict[str, str] = {}
    key: str | None = None
    for line in text[3:end].splitlines():
        if line and not line[0].isspace() and ":" in line:
            key, _, rest = line.partition(":")
            key, fields[key.strip()] = key.strip(), rest.strip()
        elif key and line.strip():
            fields[key] = (fields[key] + " " + line.strip()).strip()
    return fields


@pytest.mark.parametrize("preset", THEME_PRESETS)
def test_theme_preset_has_matching_skill(preset: str) -> None:
    skill = SKILLS_DIR / f"theme-{preset}" / "SKILL.md"
    assert skill.is_file(), f"no theme skill for preset {preset!r}"
    fields = _frontmatter(skill.read_text(encoding="utf-8"))
    # name must equal the directory so `arena-spawner:theme-<preset>` resolves.
    assert fields.get("name") == f"theme-{preset}"
    assert fields.get("description"), f"{preset} skill is missing a description"


def test_generic_theme_skill_exists() -> None:
    # The free-form fallback enabled for specs without a theme_preset.
    skill = SKILLS_DIR / "theme-generic" / "SKILL.md"
    assert skill.is_file(), "missing theme-generic skill"
    fields = _frontmatter(skill.read_text(encoding="utf-8"))
    assert fields.get("name") == "theme-generic"
    assert fields.get("description"), "theme-generic skill is missing a description"
