"""Spec-validity policy, loaded from `config/constraints.yaml`.

See agent_docs/spec_validity.md. Loaded lazily and cached, mirroring
`lab_config.py` so importing `arena.spec` stays side-effect-free.
"""

import re
from functools import lru_cache
from pathlib import Path
from typing import Literal

import yaml
from pydantic import BaseModel, ConfigDict, Field

CONFIG_DIRNAME = "config"
CONSTRAINTS_FILENAME = "constraints.yaml"


class ResourcePolicy(BaseModel):
    model_config = ConfigDict(extra="forbid")

    requires_auth: bool = False
    database_in: list[str] | None = None  # reserved; see agent doc


class FieldRef(BaseModel):
    model_config = ConfigDict(extra="forbid")

    field: str  # wire (camelCase) path, e.g. "identity.sessionManagement"
    is_: Literal["present"] = Field(alias="is")


class AxisRule(BaseModel):
    """A lab-wide invariant: when `when` is set (non-null), `require` must be too."""

    model_config = ConfigDict(extra="forbid")

    when: FieldRef
    require: FieldRef
    message: str


class DefenseWarning(BaseModel):
    """Non-blocking advisory; enforced only in the web builder, never in Spec."""

    model_config = ConfigDict(extra="forbid")

    field: str
    acts_on_categories: list[str]
    message: str


class ConstraintConfig(BaseModel):
    model_config = ConfigDict(extra="forbid")

    resources: dict[str, ResourcePolicy]
    axis_rules: list[AxisRule]
    defense_warnings: list[DefenseWarning] = Field(default_factory=list)

    @classmethod
    def load(cls, arena_root: Path) -> "ConstraintConfig":
        path = arena_root / CONFIG_DIRNAME / CONSTRAINTS_FILENAME
        data = yaml.safe_load(path.read_text(encoding="utf-8"))
        return cls.model_validate(data)


# Map a wire (camelCase) field path onto a spec's snake_case attribute chain.
def resolve_field(spec: object, path: str) -> object:
    obj = spec
    for segment in path.split("."):
        snake = re.sub(r"(?<!^)(?=[A-Z])", "_", segment).lower()
        obj = getattr(obj, snake)
    return obj


@lru_cache(maxsize=1)
def constraint_config() -> ConstraintConfig:
    # Package-sibling config/ tree (mirrors lab_config.py).
    return ConstraintConfig.load(Path(__file__).resolve().parent.parent)
