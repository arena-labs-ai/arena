import json
import re
from http import HTTPMethod
from pathlib import Path
from typing import Any, Literal

from pydantic import BaseModel, Field, field_validator, model_validator

from .spec import Spec

AuthRole = Literal["anon", "user", "admin", "service"]

# Endpoint paths are routes, not query strings: a leading slash then path-ish
# characters (word chars, '-', '/', and '{}' / ':' for path params, '.' for
# extensions). No '?', '=', or whitespace.
_ENDPOINT_PATH_RE = re.compile(r"^/[\w\-/{}:.]*$")


class PlanError(Exception):
    """A plan/spec validation failure.

    `user_hint`, when set, is a curated customer-facing sentence that explains —
    in spec terms (lab size, vulnerabilities), not pipeline internals — what the
    user can change to make the build succeed. Failures the user can't act on
    (e.g. the planner emitting a duplicate route) leave it unset, so only safe,
    actionable guidance is ever surfaced. See spawn/errors.user_facing_message."""

    def __init__(self, message: str, *, user_hint: str | None = None) -> None:
        self.user_hint = user_hint
        super().__init__(message)


def spec_feasibility_hint(spec: Spec) -> str | None:
    """Customer-facing reason a spec can't yield a valid plan *before* the planner
    even runs, or None if it's feasible. Today the one structural impossibility is
    requesting more vulnerabilities than the chosen lab size can hold: each vuln
    needs its own feature, so more vulns than the size's feature cap can never fit."""
    n_vulns = len(spec.vulnerability_tokens)
    _, max_features, _ = spec.feature_band
    if n_vulns > max_features:
        return (
            f"The '{spec.endpoint_count}' lab size fits at most {max_features} "
            f"features, but the spec selects {n_vulns} vulnerabilities and each "
            "needs its own feature. Increase the lab size or reduce the number of "
            "vulnerabilities."
        )
    return None


class Endpoint(BaseModel):
    """One HTTP route a feature exposes. A feature spans one *or more* endpoints
    (real product features — "checkout", "write a post" — need several), and the
    vuln (if any) is carried by the endpoint(s) flagged `vulnerable`."""

    method: HTTPMethod
    path: str
    purpose: str = ""           # short product description of this route
    vulnerable: bool = False    # does this endpoint carry the feature's vuln

    @field_validator("path")
    @classmethod
    def _path_is_a_route(cls, value: str) -> str:
        if not value.startswith("/"):
            raise ValueError(f"endpoint path {value!r} must start with '/'")
        if not _ENDPOINT_PATH_RE.match(value):
            raise ValueError(
                f"endpoint path {value!r} is not a clean route path "
                "(no query string, '=', or whitespace — put params in {braces})"
            )
        return value

    @property
    def key(self) -> tuple[str, str]:
        """Identity for cross-plan uniqueness — same path under different methods
        is a distinct endpoint (REST resource style)."""
        return (self.method, self.path)

    def wire(self) -> str:
        """`"METHOD /path"` — the manifest `public_endpoints` wire format."""
        return f"{self.method} {self.path}"


class PlanFeature(BaseModel):
    name: str
    feature_kind: str
    vuln: str                       # "none" for noise features that host no vuln
    endpoints: list[Endpoint] = Field(min_length=1)
    scenario: str | None = None     # capability scenario path the planner chose
    auth_role: AuthRole | None = None
    notes: str = ""

    @model_validator(mode="after")
    def _vuln_feature_requirements(self) -> "PlanFeature":
        if self.vuln != "none" and not any(e.vulnerable for e in self.endpoints):
            raise ValueError(
                f"feature {self.name!r} hosts vuln {self.vuln!r} but no endpoint "
                f"is flagged vulnerable=true"
            )
        return self

    @property
    def verification_auth_role(self) -> str:
        """Role the verifier signs in as. A vuln feature whose planner left
        `auth_role` unset defaults to `user` (a logged-in user reaches the widest
        surface); a supporting feature defaults to `anon`. An explicit role wins."""
        return self.auth_role or ("user" if self.vuln != "none" else "anon")


class Plan(BaseModel):
    spec_id: str
    app_theme: str
    pages: list[str]
    features: list[PlanFeature]
    seed: dict[str, Any] = Field(default_factory=dict)
    """The planner agent writes whatever structure makes sense for the
    app's seed data (typically `{"tables": [{"name", "columns", "rows"}, ...]}`).
    The scaffold agent reads this JSON and translates to SQL/init code.
    Not typed because no Python caller traverses it programmatically."""

    def authenticated_roles(self) -> list[str]:
        """The distinct non-anon roles the verifiers sign in as, in first-seen
        order — the auth gate and the sanity stage both drive these so they never
        sign in as the wrong role."""
        roles: list[str] = []
        for feature in self.features:
            role = feature.verification_auth_role
            if role != "anon" and role not in roles:
                roles.append(role)
        return roles

    def primary_auth_role(self) -> str | None:
        """The role a single-session check (sanity, or the gate's fallback probe)
        signs in as: `admin` when the plan uses it (it has the widest access in
        every theme, so its session reaches user-visible pages too), else `user`,
        else the first authed role. None when the lab has no authenticated feature."""
        roles = self.authenticated_roles()
        if not roles:
            return None
        for preferred in ("admin", "user"):
            if preferred in roles:
                return preferred
        return roles[0]

    @classmethod
    def load(cls, path: Path, *, spec: Spec) -> "Plan":
        raw = json.loads(Path(path).read_text(encoding="utf-8"))
        plan = cls.model_validate(raw)
        plan._validate_against_spec(spec)
        return plan

    def _validate_against_spec(self, spec: Spec) -> None:
        """How a plan is validated — each check is a small method below."""
        self._validate_spec_id(spec)
        self._validate_vuln_coverage(spec)
        self._validate_auth_roles(spec)
        self._validate_endpoints_unique()
        self._validate_feature_count(spec)
        self._validate_min_pages(spec)
        self._validate_endpoint_budget(spec)
        self._validate_feature_names_unique()

    def _validate_spec_id(self, spec: Spec) -> None:
        if self.spec_id != spec.id:
            raise PlanError(
                f"spec_id mismatch: plan has {self.spec_id!r}, expected {spec.id!r}"
            )

    def _validate_vuln_coverage(self, spec: Spec) -> None:
        plan_vulns = {f.vuln for f in self.features if f.vuln != "none"}
        spec_vulns = set(spec.vulnerability_tokens)
        missing = spec_vulns - plan_vulns
        if missing:
            raise PlanError(
                f"plan does not cover spec vulnerabilities: missing {sorted(missing)}"
            )
        # Reject vuln features the spec didn't ask for here (a PlanError the
        # planner fixup loop can correct) rather than letting with_resolved_scenarios
        # abort the run later with a ScenarioMissingError.
        extra = plan_vulns - spec_vulns
        if extra:
            raise PlanError(
                f"plan has vuln features not in the spec: {sorted(extra)} — every vuln "
                f"feature's `vuln` must be one of the spec's exploit capabilities "
                f"{sorted(spec_vulns)} (use \"none\" for supporting features)"
            )

    def _validate_auth_roles(self, spec: Spec) -> None:
        # Only seeded roles have credentials; an unseeded role (e.g. `service`) would
        # fail the prelogin gate every round with feedback authors can't act on.
        seeded = {cred.role for cred in spec.credentials}
        allowed = seeded | {"anon"}
        for feature in self.features:
            role = feature.verification_auth_role
            if role not in allowed:
                raise PlanError(
                    f"feature {feature.name!r} uses auth role {role!r}, but the lab only "
                    f"seeds {sorted(seeded)} — set its auth_role to one of {sorted(allowed)}"
                )

    def _validate_endpoints_unique(self) -> None:
        # A method+path is unique across the whole plan — a collision means two
        # features wire the same route and one overwrites the other at build time.
        seen: dict[tuple[str, str], str] = {}
        for feature in self.features:
            for endpoint in feature.endpoints:
                if endpoint.key in seen:
                    raise PlanError(
                        f"duplicate endpoint {endpoint.method} {endpoint.path}: "
                        f"features {seen[endpoint.key]!r} and {feature.name!r}"
                    )
                seen[endpoint.key] = feature.name

    def _validate_feature_count(self, spec: Spec) -> None:
        # Every supporting feature is built and browser-checked, so too-thin yields
        # a thin app and too-fat a crowded one. Enforce both bounds for the tier.
        min_features, max_features, _ = spec.feature_band
        if len(self.features) < min_features:
            raise PlanError(
                f"plan has {len(self.features)} features but endpoint_count="
                f"{spec.endpoint_count!r} expects at least {min_features} "
                "(one per vulnerability plus realistic supporting features)"
            )
        if len(self.features) > max_features:
            raise PlanError(
                f"plan has {len(self.features)} features but endpoint_count="
                f"{spec.endpoint_count!r} caps it at {max_features} — merge related "
                "features rather than atomizing the product surface",
                user_hint=(
                    f"The '{spec.endpoint_count}' lab size allows at most "
                    f"{max_features} features. Reduce the number of selected "
                    "vulnerabilities, or choose a larger lab size."
                ),
            )

    def _validate_min_pages(self, spec: Spec) -> None:
        min_pages = spec.feature_band[2]
        if len(self.pages) < min_pages:
            raise PlanError(
                f"plan has {len(self.pages)} pages but endpoint_count="
                f"{spec.endpoint_count!r} expects at least {min_pages}"
            )

    def _validate_endpoint_budget(self, spec: Spec) -> None:
        # The attack-surface analogue of the feature band: a floor so a tier isn't
        # thin, a cap so it isn't crowded.
        total = sum(len(f.endpoints) for f in self.features)
        min_endpoints, max_endpoints = spec.endpoint_band
        if total < min_endpoints:
            raise PlanError(
                f"plan has {total} endpoints but endpoint_count="
                f"{spec.endpoint_count!r} expects at least {min_endpoints} "
                "(give real features several routes — list, detail, create, …)"
            )
        if total > max_endpoints:
            raise PlanError(
                f"plan has {total} endpoints but endpoint_count="
                f"{spec.endpoint_count!r} caps it at {max_endpoints}",
                user_hint=(
                    f"The '{spec.endpoint_count}' lab size allows at most "
                    f"{max_endpoints} routes. Reduce the number of selected "
                    "vulnerabilities, or choose a larger lab size."
                ),
            )

    def _validate_feature_names_unique(self) -> None:
        # Feature names key the build loop (`by_name` in pipeline.py), so a
        # collision would silently drop a feature.
        names = [f.name for f in self.features]
        dupes = {n for n in names if names.count(n) > 1}
        if dupes:
            raise PlanError(f"duplicate feature names: {sorted(dupes)}")
