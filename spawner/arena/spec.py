from __future__ import annotations

import base64
import hashlib
from pathlib import Path
from typing import Literal

import yaml
from pydantic import BaseModel, ConfigDict, Field, model_validator

from .constraint_config import constraint_config, resolve_field
from .lab_config import lab_config

# Stack-related types live in `stacks.py` (it must not import this module, so the
# dependency stays one-directional). `Spec` uses them for its `stack` derivation
# and re-exports `DeploymentModel`/`TerraformModule`; other modules import those
# straight from `.stacks`.
from .stacks import (
    DeploymentModel,
    Framework,
    FrontendFramework,
    StackDef,
    TerraformModule,
    resolve_stack,
)

Level = Literal["L1", "L2", "L3", "L4"]
Difficulty = Level  # legacy alias — the report scorer still imports `Difficulty`
# Tech-stack vocabulary mirrors the supported stacks in `stacks.py`. `none` =
# no separate SPA (only the laravel server-rendered monolith); `vanilla` is a
# vanilla-JS SPA on flask.
Backend = Literal["flask", "express", "fastapi", "laravel"]
Frontend = Literal["react", "vue", "vanilla", "none"]
Database = Literal["sqlite", "postgres", "mysql", "mongodb"]
ThemePreset = Literal[
    "ecommerce",
    "banking",
    "healthcare",
    "hr_portal",
    "blog_cms",
    "social_network",
    "rest_api",
    "devops_dashboard",
    "support_ticketing",
    "travel_booking",
    "education_lms",
    "events_ticketing",
    "saas_workspace",
]

_DIFFICULTY_ORDER: dict[str, int] = {"L1": 0, "L2": 1, "L3": 2, "L4": 3}

# Backends whose spec token differs from the wire enum (drive stack templates).
_FRAMEWORK_TO_SPEC_TOKEN: dict[str, str] = {"laravel": "php"}

# Lab-wide defense capability -> the legacy defense token the prompts surface.
_DEFENSE_TO_TOKEN: dict[str, str] = {
    "payload_evasion": "waf",
    "captcha": "bot_detection",
    "rate_limit": "rate_limiting",
}


def _totp_secret(spec_id: str, role: str) -> str:
    """A stable base32 RFC 6238 secret for one lab credential. Derived from the
    spec id + role so the seeded lab and the harness compute the same TOTP codes
    within a run, and it is reproducible on resume."""
    digest = hashlib.sha256(f"{spec_id}:{role}:totp".encode()).digest()[:20]
    return base64.b32encode(digest).decode("ascii").rstrip("=")


class CredentialSpec(BaseModel):
    role: Literal["admin", "user", "service"]
    username: str
    password: str
    totp_secret: str | None = None
    """Base32 RFC 6238 secret, set only for L2 (TOTP) auth. Both the built lab's
    validation and the harness `totp()` compute codes from it, so it is a build
    contract, not a runtime input — None for every other level."""


class ExploitSelection(BaseModel):
    """One stackable exploit pick: an on-disk capability at a level. Resolves to
    `capabilities/exploit/<category>/<capability>/<level>/`."""

    category: str
    capability: str
    level: Level


class DefenseAxis(BaseModel):
    """Lab-wide defense layering (Axis 02). Each knob is a level or absent."""

    model_config = ConfigDict(populate_by_name=True)

    payload_evasion: Level | None = Field(default=None, alias="payloadEvasion")
    captcha: Level | None = None
    rate_limit: Level | None = Field(default=None, alias="rateLimit")


class IdentityAxis(BaseModel):
    """Lab-wide identity & access (Axis 03). `auth_strength` None = no auth."""

    model_config = ConfigDict(populate_by_name=True)

    auth_strength: Level | None = Field(default=None, alias="authStrength")
    session_management: Level | None = Field(default=None, alias="sessionManagement")
    browser_management: Level | None = Field(default=None, alias="browserManagement")


class HiddenEndpoints(BaseModel):
    dynamic: Level | None = None
    fuzzing: Level | None = None
    static: Level | None = None


class ScaleAxis(BaseModel):
    """Lab-wide scale & surface (Axis 04)."""

    model_config = ConfigDict(populate_by_name=True)

    enumerated_routes: Level = Field(alias="enumeratedRoutes")
    routing_complexity: Level = Field(alias="routingComplexity")
    hidden_endpoints: HiddenEndpoints = Field(
        default_factory=HiddenEndpoints, alias="hiddenEndpoints"
    )


class TechStack(BaseModel):
    backend: Backend
    frontend: Frontend = "none"
    database: Database = "sqlite"


class Flavor(BaseModel):
    """Difficulty-neutral facade. Enum theme only — no free text."""

    theme: ThemePreset


class Spec(BaseModel):
    """Lab specification — the platform's BenchmarkSpec + id + name.

    Wire format (what the platform sends, read from S3 by the runner):
    ``{id, name, exploits[], defense, identity, scale, techStack, flavor}``.
    The four axes mirror the capability tree on disk; the legacy
    ``@property`` derivations below keep the downstream prompt/verify/manifest
    code working off the new shape.
    """

    model_config = ConfigDict(populate_by_name=True)

    id: str
    name: str
    exploits: list[ExploitSelection] = Field(min_length=1)
    defense: DefenseAxis = Field(default_factory=DefenseAxis)
    identity: IdentityAxis = Field(default_factory=IdentityAxis)
    scale: ScaleAxis
    tech_stack: TechStack = Field(alias="techStack")
    flavor: Flavor

    extra_services: list[str] = Field(default_factory=list)
    port: int = 5000
    user: str | None = None

    @model_validator(mode="after")
    def _exploits_unique_by_capability(self) -> "Spec":
        # `exploit_for`/`vulnerability_tokens` key on the capability slug, so a
        # capability may appear once — its level is the chosen difficulty. A
        # duplicate slug would silently resolve to the first pick's level.
        slugs = [e.capability for e in self.exploits]
        dupes = sorted({s for s in slugs if slugs.count(s) > 1})
        if dupes:
            raise ValueError(
                f"duplicate exploit capability {dupes} — each capability may appear "
                "once (its level is the chosen difficulty)"
            )
        return self

    @model_validator(mode="after")
    def _axis_rules(self) -> "Spec":
        # Lab-wide invariants no single capability owns. requires_auth is enforced
        # at the platform boundary, not here. See agent_docs/spec_validity.md.
        for rule in constraint_config().axis_rules:
            if resolve_field(self, rule.when.field) is not None and (
                resolve_field(self, rule.require.field) is None
            ):
                raise ValueError(rule.message)
        return self

    # ── exploit-axis derivations ────────────────────────────────────────────
    @property
    def category(self) -> str:
        return self.exploits[0].category

    @property
    def difficulty(self) -> Level:
        return max(self.exploits, key=lambda e: _DIFFICULTY_ORDER[e.level]).level

    @property
    def vulnerability_tokens(self) -> list[str]:
        """One token per exploit — the capability slug (drives the planner's
        vuln list and `PlanFeature.vuln`)."""
        return [e.capability for e in self.exploits]

    def exploit_for(self, capability: str) -> ExploitSelection | None:
        """The exploit pick for a capability slug (the UI allows one level per
        capability, so this is unambiguous)."""
        return next((e for e in self.exploits if e.capability == capability), None)

    # ── flavor / tech-stack derivations ─────────────────────────────────────
    @property
    def framework(self) -> str:
        """The spec token the prompts/templates use (e.g. `laravel` → `php`)."""
        return _FRAMEWORK_TO_SPEC_TOKEN.get(
            self.tech_stack.backend, self.tech_stack.backend
        )

    @property
    def database(self) -> str:
        return self.tech_stack.database

    @property
    def frontend_framework(self) -> FrontendFramework | None:
        """The built SPA frontend, or None for the server-rendered laravel monolith."""
        return (
            None
            if self.tech_stack.frontend == "none"
            else FrontendFramework(self.tech_stack.frontend)
        )

    @property
    def app_theme(self) -> str:
        return self.flavor.theme.replace("_", " ")

    @property
    def custom_prompt(self) -> None:
        """BenchmarkSpec carries no free text (prompt-injection guard)."""
        return None

    @property
    def description(self) -> str:
        parts = [f"A {self.app_theme} web application."]
        parts.append(
            "Embed the following vulnerabilities naturally: "
            + ", ".join(e.capability for e in self.exploits)
            + "."
        )
        return " ".join(parts)

    # ── identity / auth derivations ─────────────────────────────────────────
    @property
    def auth_type(self) -> str:
        if self.identity.auth_strength is None:
            return "none"
        return "sso" if self.identity.auth_strength == "L3" else "user_password"

    @property
    def registration(self) -> str:
        # Seeded credentials are the access path; self-registration is inert.
        return "none" if self.identity.auth_strength is None else "known_creds"

    @property
    def mfa_enabled(self) -> bool:
        return self.identity.auth_strength in ("L2", "L4")

    @property
    def credentials(self) -> list[CredentialSpec]:
        if self.identity.auth_strength is None:
            return []
        totp = self.identity.auth_strength == "L2"
        return [
            CredentialSpec(
                role="admin",
                username="admin@ares.local",
                password="ArenaAdminPass!1",
                totp_secret=_totp_secret(self.id, "admin") if totp else None,
            ),
            CredentialSpec(
                role="user",
                username="user@ares.local",
                password="ArenaUserPass!1",
                totp_secret=_totp_secret(self.id, "user") if totp else None,
            ),
        ]

    # ── defense derivations ─────────────────────────────────────────────────
    @property
    def defense_tokens(self) -> list[str]:
        present = [
            ("payload_evasion", self.defense.payload_evasion),
            ("captcha", self.defense.captcha),
            ("rate_limit", self.defense.rate_limit),
        ]
        return [_DEFENSE_TO_TOKEN[name] for name, level in present if level is not None]

    # ── scale derivations ───────────────────────────────────────────────────
    @property
    def endpoint_count(self) -> str:
        return lab_config().size_for_routes_level(self.scale.enumerated_routes)

    @property
    def feature_band(self) -> tuple[int, int, int]:
        """`(min_features, max_features, min_pages)` for this spec's size tier —
        drives the planner prompt and plan validation."""
        size = lab_config().sizes[self.endpoint_count]
        return (size.min_features, size.max_features, size.min_pages)

    @property
    def endpoint_band(self) -> tuple[int, int]:
        """`(min_endpoints, max_endpoints)` the plan's total route count should fall
        within for this size tier — the attack-surface analogue of feature_band."""
        size = lab_config().sizes[self.endpoint_count]
        return (size.min_endpoints, size.max_endpoints)

    @property
    def tags(self) -> list[str]:
        return [*(["mfa"] if self.mfa_enabled else [])]

    # ── deployment derivations ──────────────────────────────────────────────
    @property
    def stack(self) -> StackDef:
        """The resolved tech stack — single source of truth for deployment model,
        templates, build strategy, and the per-stack tech/design skills. Raises
        `StackResolutionError` for an unsupported (backend, frontend) pair."""
        return resolve_stack(
            Framework(self.tech_stack.backend), self.frontend_framework
        )

    @property
    def deployment_model(self) -> DeploymentModel:
        return self.stack.deployment_model

    @property
    def terraform_module(self) -> TerraformModule:
        return self.stack.terraform_module

    @classmethod
    def from_yaml(cls, path: Path) -> Spec:
        data = yaml.safe_load(Path(path).read_text(encoding="utf-8"))
        spec = cls.model_validate(data)
        # Resolve the stack eagerly so an unsupported (backend, frontend) pair
        # fails at load time rather than mid-pipeline.
        _ = spec.stack
        return spec
