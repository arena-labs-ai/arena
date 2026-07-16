"""The capability taxonomy on disk: `capabilities/<axis>/<capability>/<Ln>/*.yaml`.

Each leaf yaml is one `Scenario`. The spec's exploit pick fixes the exact
`(category, capability, level)`, so `scenario_for` resolves the scenario
deterministically — the planner does not choose it. The feature-writer consumes
the resolved scenario as structured guidance (no free-form prompt blob). An
`exploit` scenario is stackable vuln-design guidance; a `lab-wide` one is a
per-lab singleton carrying infra-enable instructions.
"""

from pathlib import Path
from typing import Literal

import yaml
from pydantic import BaseModel, ConfigDict, Field, ValidationError

ScenarioKind = Literal["exploit", "lab-wide"]

CAPABILITIES_DIRNAME = "capabilities"
GENERIC_FALLBACK = "_generic/fallback.yaml"


class ScenarioRequires(BaseModel):
    """The exploit's declared stack dependencies (for stack-compat checking)."""
    resources: list[str] = Field(default_factory=list)  # e.g. database, multi_user, file_upload, email
    framework: list[str] | Literal["any"] = "any"


class Scenario(BaseModel):
    model_config = ConfigDict(extra="forbid")

    id: str
    kind: ScenarioKind
    capability: str
    level: str
    title: str
    summary: str

    # exploit-only
    wstg: str | None = None
    wstg_url: str | None = None
    """OWASP WSTG documentation link, surfaced in the web capability picker."""
    vuln: str | None = None
    """Spec vuln token this scenario serves (e.g. `sqli_classic`). Declared per
    scenario rather than in a hardcoded table so the registry can index by it
    for fallback resolution when the planner doesn't pick an explicit path."""
    technique: str | None = None
    requires: ScenarioRequires = Field(default_factory=ScenarioRequires)

    # lab-wide-only
    enable: bool | None = None  # availability flag the builder uses to gray out unsupported capabilities; absent/True = available, False = not yet supported

    path: str = ""  # set by the loader, relative to capabilities/

    def as_prompt_block(self) -> str:
        """Render the scenario (authored in the capability yaml) for a stage prompt:
        an `exploit` framed as bug + how-to-build, a `lab-wide` as system-to-build."""
        lines = [self.title.strip()]
        if self.kind == "lab-wide":
            lines.append(self.summary.strip())
            if self.technique:
                lines.append(f"How to build it: {self.technique.strip()}")
        else:
            lines.append(f"What the vulnerability is: {self.summary.strip()}")
            if self.technique:
                lines.append(f"How to build it into the lab: {self.technique.strip()}")
        context = [f"capability={self.capability}", f"level={self.level}"]
        if self.wstg:
            context.append(f"wstg={self.wstg}")
        if self.requires.resources:
            context.append(f"requires={self.requires.resources}")
        lines.append("Context: " + " ".join(context))
        return "\n".join(lines)


class CapabilityRegistry:
    """All scenarios loaded from `capabilities/`, indexed by relative path."""

    def __init__(self, scenarios: list[Scenario], root: Path) -> None:
        self.root = root
        self._by_path = {scenario.path: scenario for scenario in scenarios}

    @classmethod
    def load(cls, arena_root: Path) -> "CapabilityRegistry":
        root = arena_root / CAPABILITIES_DIRNAME
        scenarios: list[Scenario] = []
        for yaml_path in sorted(root.rglob("*.yaml")):
            data = yaml.safe_load(yaml_path.read_text(encoding="utf-8"))
            if not isinstance(data, dict):
                continue
            try:
                scenario = Scenario.model_validate(data)
            except ValidationError as exc:
                raise ValueError(f"invalid scenario {yaml_path.relative_to(root)}: {exc}") from exc
            # Forward slashes so coordinate prefixes match on every OS (Windows
            # `relative_to` would otherwise yield backslashes the prefix misses).
            scenario.path = yaml_path.relative_to(root).as_posix()
            scenarios.append(scenario)
        return cls(scenarios, root)

    def get(self, rel_path: str) -> Scenario | None:
        return self._by_path.get(rel_path.strip())

    def all_exploit(self) -> list[Scenario]:
        return [scenario for scenario in self._by_path.values() if scenario.kind == "exploit"]

    def lab_wide_for(
        self, category: str, capability: str, level: str
    ) -> Scenario | None:
        """The lab-wide scenario for a `(category, capability, level)` coordinate
        (e.g. `("identity", "auth-strength", "L2")`), or None when no leaf exists."""
        prefix = f"{category}/{capability}/{level}/"
        matches = [
            scenario
            for path, scenario in self._by_path.items()
            if path.startswith(prefix) and scenario.kind == "lab-wide"
        ]
        if not matches:
            return None
        if len(matches) > 1:
            raise ValueError(
                f"capabilities/{prefix} has multiple lab-wide scenarios "
                f"{sorted(scenario.id for scenario in matches)} — expected one"
            )
        return matches[0]

    def scenario_for(self, category: str, capability: str, level: str) -> Scenario:
        """The scenario for an exploit coordinate, resolved deterministically:
        `("input-validation", "sql-injection", "L1")` →
        `exploit/input-validation/sql-injection/L1/sql-injection.yaml`.

        One leaf per coordinate is the norm. When a level dir holds several
        authored variants, the canonical leaf (`id == capability`) wins so the
        pick is stable across runs. A coordinate with no leaf on disk falls back
        to the generic scenario."""
        prefix = f"exploit/{category}/{capability}/{level}/"
        matches = [s for p, s in self._by_path.items() if p.startswith(prefix)]
        if len(matches) == 1:
            return matches[0]
        if len(matches) > 1:
            canonical = [s for s in matches if s.id == capability]
            if len(canonical) == 1:
                return canonical[0]
            raise ValueError(
                f"capabilities/{prefix} has variants {sorted(s.id for s in matches)} "
                f"but none is the canonical `{capability}.yaml` (id == capability)"
            )

        fallback = self.get(GENERIC_FALLBACK)
        if fallback is None:
            raise FileNotFoundError(
                f"no scenario at capabilities/{prefix} and generic fallback "
                f"missing at capabilities/{GENERIC_FALLBACK}"
            )
        return fallback
