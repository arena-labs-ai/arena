"""Feature contracts: the synchronization artifact the **feature planner** stage
produces so feature authors can run in parallel without colliding.

The planner (after the skeleton) turns each `PlanFeature` into a `FeatureContract`
that carries BOTH:

  - the *boundary* — what the agent may touch: its URL `route_prefix`, the
    `table_names` it owns, its `nav` slot, the `fragment_paths` it may write, and
    the shared components/tables it may read; plus `depends_on` for ordering.
  - the *implementation plan* — what the agent must build: ordered `impl_steps`
    (the decomposition each feature agent used to do itself), and for vuln
    features the `exploit_plan`.

Because every route prefix, table name, nav slot, and fragment path is allocated
up front and is disjoint across features, parallel feature agents (run in
dependency-ordered waves, see `waves()`) cannot collide — coherence is decided
here, before any feature runs, instead of grown sequentially via the build ledger.

The file is agent-authored, so `load()` validates structurally (pydantic) and
then semantically against the plan (`validate_against_plan`).
"""

import json
from pathlib import Path

from pydantic import BaseModel, Field

from .plan import Plan

FEATURE_CONTRACTS_FILENAME = "feature_contracts.json"


class FeatureContractError(Exception):
    pass


class PlanStep(BaseModel):
    """One ordered implementation step — becomes a TodoWrite item for the author."""

    title: str
    detail: str = ""


class ContractNav(BaseModel):
    """The feature's nav entry. `href` is the feature's `route_prefix`; `slot`
    orders the nav (lower first, ties broken by label). `group` puts the entry
    under a shared nav dropdown/section (e.g. "Loyalty") so the top bar stays
    small — features with the same `group` collapse into one menu; `None` group =
    a top-level item. `None` nav = no nav entry (a sub-resource reached from
    another feature)."""

    label: str
    slot: int = 100
    group: str | None = None


_CONTRACT_PROMPT_TEMPLATE = """\
## Your contract — allocated by the feature planner; follow it exactly

route_prefix: {route_prefix}  (your URL/route namespace — for SPA stacks set your \
feature module's `nav.path` to exactly this)
nav: {nav}
{boundary}{plan}{exploit}
"""

_CONTRACT_PLAN_TEMPLATE = """
## Implementation plan — execute these steps; do NOT re-plan

Load these into TodoWrite verbatim and work through them in order:
{steps}"""


class FeatureContract(BaseModel):
    feature: str  # matches PlanFeature.name

    # ── boundary: what this agent may touch ──
    route_prefix: str  # URL/route namespace, e.g. "/orders"; also the SPA nav.path
    table_names: list[str] = Field(default_factory=list)  # tables this feature owns
    nav: ContractNav | None = None
    fragment_paths: list[str] = Field(default_factory=list)  # the ONLY paths it writes
    uses_components: list[str] = Field(default_factory=list)  # shared components it may use
    uses_tables: list[str] = Field(default_factory=list)  # pre-existing tables it may read
    links_to: list[str] = Field(default_factory=list)  # feature names whose PAGES this links into
    depends_on: list[str] = Field(default_factory=list)  # feature names that must finish first
    dependencies: list[str] = Field(default_factory=list)  # backend packages this feature needs (npm/pip/composer specs)

    # ── implementation plan: what this agent must build ──
    impl_steps: list[PlanStep] = Field(default_factory=list)
    exploit_plan: str | None = None  # vuln features: exact mechanics + canonical payload

    def render_prompt_block(self, link_routes: dict[str, str] | None = None) -> str:
        """The feature author's slice of the prompt: boundary (what it may touch) +
        the pre-written implementation plan (what to build). `link_routes` maps
        feature name → route_prefix so the "pages you link into" section can give
        the author each sibling's EXACT route (otherwise a parallel author guesses
        it and the cross-feature link breaks). The exploit_plan section appears
        only when set (vuln features)."""
        boundary: list[str] = []
        if self.table_names:
            boundary.append("tables you OWN (create these): " + ", ".join(self.table_names))
        if self.uses_tables:
            boundary.append(
                "tables you may READ (already seeded — do NOT create): "
                + ", ".join(self.uses_tables)
            )
        if self.uses_components:
            boundary.append(
                "shared components you may reuse (do NOT re-create): "
                + ", ".join(self.uses_components)
            )
        if self.dependencies:
            boundary.append(
                "packages installed for you (import them; do NOT edit the manifest): "
                + ", ".join(self.dependencies)
            )
        if self.links_to:
            routes = link_routes or {}
            targets = ", ".join(
                f"{name} (link to {routes[name]})" if name in routes else name
                for name in self.links_to
            )
            boundary.append(
                "pages you LINK INTO (navigate to these features' exact routes — "
                "do not invent a route): " + targets
            )
        if self.fragment_paths:
            boundary.append(
                "files you may WRITE (and ONLY these — never edit shared entrypoints):\n"
                + "\n".join(f"  - {p}" for p in self.fragment_paths)
            )
        plan = ""
        if self.impl_steps:
            steps = "\n".join(
                f"  {i}. {s.title}" + (f" — {s.detail}" if s.detail else "")
                for i, s in enumerate(self.impl_steps, 1)
            )
            plan = _CONTRACT_PLAN_TEMPLATE.format(steps=steps)
        return _CONTRACT_PROMPT_TEMPLATE.format(
            route_prefix=self.route_prefix,
            nav=(
                f"label={self.nav.label!r} slot={self.nav.slot}"
                + (f" group={self.nav.group!r}" if self.nav.group else "")
                if self.nav is not None
                else "(no nav entry for this feature)"
            ),
            boundary=("\n".join(boundary) + "\n" if boundary else ""),
            plan=plan,
            exploit=(
                f"\n\n## Exploit plan (authoritative — build the vuln to match)\n\n{self.exploit_plan}"
                if self.exploit_plan
                else ""
            ),
        )


class FeatureContracts(BaseModel):
    spec_id: str
    contracts: list[FeatureContract]

    @classmethod
    def load(cls, path: Path, *, plan: Plan) -> "FeatureContracts":
        raw = json.loads(Path(path).read_text(encoding="utf-8"))
        obj = cls.model_validate(raw)
        obj.validate_against_plan(plan)
        return obj

    def by_feature(self) -> dict[str, FeatureContract]:
        return {c.feature: c for c in self.contracts}

    def validate_against_plan(self, plan: Plan) -> None:
        """Semantic checks beyond pydantic: one contract per plan feature, unique
        namespaces, disjoint fragments, resolvable acyclic deps, and a real
        exploit plan for every vuln feature."""
        if self.spec_id != plan.spec_id:
            raise FeatureContractError(
                f"spec_id mismatch: contracts {self.spec_id!r}, plan {plan.spec_id!r}"
            )

        plan_features = {f.name: f for f in plan.features}
        contract_names = [c.feature for c in self.contracts]

        dupes = {n for n in contract_names if contract_names.count(n) > 1}
        if dupes:
            raise FeatureContractError(f"duplicate feature contracts: {sorted(dupes)}")

        missing = set(plan_features) - set(contract_names)
        if missing:
            raise FeatureContractError(
                f"no contract for plan features: {sorted(missing)}"
            )
        extra = set(contract_names) - set(plan_features)
        if extra:
            raise FeatureContractError(
                f"contracts for unknown features (not in plan): {sorted(extra)}"
            )

        self._validate_unique_route_prefixes()
        self._validate_unique_tables()
        self._validate_disjoint_fragments()
        self._validate_dependencies()
        self._validate_vuln_plans(plan_features)
        self._validate_impl_steps()
        # Surfaces a cycle as FeatureContractError.
        self.waves()
        self._validate_cross_feature_ordering()

    def _validate_unique_route_prefixes(self) -> None:
        seen: dict[str, str] = {}
        for c in self.contracts:
            if not c.route_prefix.startswith("/"):
                raise FeatureContractError(
                    f"feature {c.feature!r}: route_prefix {c.route_prefix!r} must start with '/'"
                )
            if c.route_prefix in seen:
                raise FeatureContractError(
                    f"route_prefix {c.route_prefix!r} claimed by both "
                    f"{seen[c.route_prefix]!r} and {c.feature!r}"
                )
            seen[c.route_prefix] = c.feature

    def _validate_unique_tables(self) -> None:
        seen: dict[str, str] = {}
        for c in self.contracts:
            for table in c.table_names:
                if table in seen:
                    raise FeatureContractError(
                        f"table {table!r} owned by both {seen[table]!r} and {c.feature!r}"
                    )
                seen[table] = c.feature

    def _validate_disjoint_fragments(self) -> None:
        seen: dict[str, str] = {}
        for c in self.contracts:
            # Every feature owns at least one fragment file; that disjoint,
            # self-contained file set is the no-collision guarantee for parallel
            # waves. An empty list would let the author write nothing of its own
            # (or edit a shared entrypoint) and still pass validation.
            if not c.fragment_paths:
                raise FeatureContractError(
                    f"feature {c.feature!r} has no fragment_paths — every contract "
                    f"must own the disjoint files it writes"
                )
            for path in c.fragment_paths:
                if path in seen:
                    raise FeatureContractError(
                        f"fragment path {path!r} owned by both "
                        f"{seen[path]!r} and {c.feature!r}"
                    )
                seen[path] = c.feature

    def _validate_dependencies(self) -> None:
        names = {c.feature for c in self.contracts}
        for c in self.contracts:
            for dep in c.depends_on:
                if dep not in names:
                    raise FeatureContractError(
                        f"feature {c.feature!r} depends on unknown feature {dep!r}"
                    )
                if dep == c.feature:
                    raise FeatureContractError(
                        f"feature {c.feature!r} depends on itself"
                    )
            for target in c.links_to:
                if target not in names:
                    raise FeatureContractError(
                        f"feature {c.feature!r} links_to unknown feature {target!r}"
                    )
                if target == c.feature:
                    raise FeatureContractError(
                        f"feature {c.feature!r} links_to itself"
                    )

    def _validate_vuln_plans(self, plan_features: dict) -> None:
        for c in self.contracts:
            feature = plan_features[c.feature]
            if feature.vuln != "none":
                if not (c.exploit_plan and c.exploit_plan.strip()):
                    raise FeatureContractError(
                        f"vuln feature {c.feature!r} ({feature.vuln}) has no exploit_plan"
                    )

    def _validate_impl_steps(self) -> None:
        # Every contract carries a real plan; an empty one would tell the author
        # to "execute the plan, don't re-plan" while the work instruction falls
        # back to self-planning — contradictory guidance.
        for c in self.contracts:
            if not c.impl_steps:
                raise FeatureContractError(
                    f"feature {c.feature!r} has no impl_steps — every contract must "
                    f"carry a non-empty implementation plan"
                )

    def _validate_cross_feature_ordering(self) -> None:
        # A feature that READS another feature's owned table, or LINKS INTO another
        # feature's page, must be scheduled in a later wave than that producer (so
        # the producer is authored first — its schema/seed exist and its realized
        # route is known). Skeleton-owned base tables (no contract owner) need no
        # dependency.
        owner = {table: c.feature for c in self.contracts for table in c.table_names}
        wave_index: dict[str, int] = {}
        for i, wave in enumerate(self.waves()):
            for name in wave:
                wave_index[name] = i

        def _require_earlier(consumer: str, producer: str, why: str) -> None:
            if producer != consumer and wave_index[producer] >= wave_index[consumer]:
                raise FeatureContractError(
                    f"feature {consumer!r} {why} {producer!r}, which must be built "
                    f"first — add {producer!r} (or an ancestor of it) to {consumer!r}'s "
                    f"depends_on so it lands in an earlier wave"
                )

        for c in self.contracts:
            for table in c.uses_tables:
                producer = owner.get(table)
                if producer is not None:
                    _require_earlier(c.feature, producer, f"reads table {table!r} owned by")
            for target in c.links_to:
                _require_earlier(c.feature, target, "links into the page of")

    def waves(self) -> list[list[str]]:
        """Topologically sort features into dependency waves: every feature in
        wave N depends only on features in waves < N, so a wave's features can be
        authored concurrently. Order within a wave follows contract order (stable).
        Raises on a dependency cycle."""
        names = [c.feature for c in self.contracts]
        nameset = set(names)
        deps = {
            c.feature: {d for d in c.depends_on if d in nameset} for c in self.contracts
        }
        waves: list[list[str]] = []
        placed: set[str] = set()
        while len(placed) < len(names):
            ready = [n for n in names if n not in placed and deps[n] <= placed]
            if not ready:
                remaining = [n for n in names if n not in placed]
                raise FeatureContractError(
                    f"dependency cycle among features: {sorted(remaining)}"
                )
            waves.append(ready)
            placed.update(ready)
        return waves
