"""Lab-wide sizing policy, loaded from `config/lab.yaml`.

Sizing is lab *policy*, not a capability: the `scale.enumeratedRoutes` level maps
to a size tier whose feature/page/endpoint bands the planner builds to and the
spec-validity layer enforces against. Each vulnerability needs its own feature,
so a tier's `max_features` caps how many vulns a spec may select.

Loaded lazily (not at import) so importing `arena.spec` stays side-effect-free —
only code that reads a sizing derivation needs `config/` on disk, mirroring how
`capabilities/` is needed only by scenario resolution.
"""

from functools import lru_cache
from pathlib import Path

import yaml
from pydantic import BaseModel, ConfigDict, model_validator

CONFIG_DIRNAME = "config"
LAB_CONFIG_FILENAME = "lab.yaml"


class LabSize(BaseModel):
    model_config = ConfigDict(extra="forbid")

    routes_level: str
    min_features: int
    max_features: int
    min_pages: int
    min_endpoints: int
    max_endpoints: int


class LabConfig(BaseModel):
    model_config = ConfigDict(extra="forbid")

    sizes: dict[str, LabSize]

    @model_validator(mode="after")
    def _routes_levels_unique(self) -> "LabConfig":
        levels = [size.routes_level for size in self.sizes.values()]
        dupes = sorted({lvl for lvl in levels if levels.count(lvl) > 1})
        if dupes:
            raise ValueError(f"scale.enumeratedRoutes level mapped to multiple sizes: {dupes}")
        return self

    @classmethod
    def load(cls, arena_root: Path) -> "LabConfig":
        path = arena_root / CONFIG_DIRNAME / LAB_CONFIG_FILENAME
        data = yaml.safe_load(path.read_text(encoding="utf-8"))
        return cls.model_validate(data)

    def size_for_routes_level(self, level: str) -> str:
        for name, size in self.sizes.items():
            if size.routes_level == level:
                return name
        raise ValueError(f"no lab size for scale.enumeratedRoutes level {level!r}")


@lru_cache(maxsize=1)
def lab_config() -> LabConfig:
    # Package-sibling config/ tree (mirrors how scenarios.py resolves capabilities/).
    return LabConfig.load(Path(__file__).resolve().parent.parent)
