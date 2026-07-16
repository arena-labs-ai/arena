"""Declarative tech-stack registry and the stack-related type vocabulary.

A "stack" is the (backend, frontend) pairing that fully determines how a lab is
scaffolded, built, and styled. Every supported pairing — the four curated
*named full-stacks* plus the bare API-only backends — is registered in `STACKS`
and carries a `StackId`. There is no silent fallback: anything not registered
(the removed `gin`/`django`/`rails` backends, `nextjs`/`nuxtjs` frontends, or an
unsupported backend+frontend mix) raises `StackResolutionError`.

This module owns the framework / deployment / terraform enums so it imports
nothing from `spec.py`; `spec.py` imports them back from here (re-exporting them
for the rest of the package). Keeping the dependency one-directional is what
lets `Spec.stack` call `resolve_stack` with a normal top-level import.
"""

from enum import StrEnum

from pydantic import BaseModel, ConfigDict


# ── stack type vocabulary ─────────────────────────────────────────────────────
# StrEnum (not Literal) so the values are first-class, exhaustively enumerable,
# and still interpolate / compare as their string token (e.g. f"{Framework.FLASK}"
# == "flask", Framework.FLASK == "flask") — Pydantic validates the wire token
# straight into the member.


class Framework(StrEnum):
    """Backends we deliver a real template + build for. `laravel` is rendered by
    the `php` template (see `_FRAMEWORK_TO_SPEC_TOKEN` in spec.py)."""

    FLASK = "flask"
    EXPRESS = "express"
    FASTAPI = "fastapi"
    LARAVEL = "laravel"


class FrontendFramework(StrEnum):
    """Frontends we can build into a single-container SPA. `nextjs`/`nuxtjs`
    (SSR) are not supported."""

    REACT = "react"
    VUE = "vue"
    VANILLA = "vanilla"


class DeploymentModel(StrEnum):
    MONOLITHIC = "monolithic"
    # No STACKS entry resolves to API_ONLY anymore (every lab has a UI), but the
    # member stays for the dormant skip-branches that compare against "api_only".
    API_ONLY = "api_only"
    API_SPA = "api_spa"
    API_SSR = "api_ssr"


class TerraformModule(StrEnum):
    MONOLITHIC = "arena-monolithic"
    API_SPA = "arena-api-spa"
    API_SSR = "arena-api-ssr"


class StackId(StrEnum):
    # Every stack has a browsable UI — a built/served SPA frontend or a
    # server-rendered monolith. There is no bare API-only stack.
    REACT_EXPRESS = "react-express"
    VUE_FASTAPI = "vue-fastapi"
    VANILLA_FLASK = "vanilla-flask"
    PHP = "php"


class DockerfileStrategy(StrEnum):
    # Single Dockerfile, no frontend build (server-rendered or static assets).
    SINGLE = "single"
    # Multi-stage: a node build stage compiles the SPA, the runtime stage
    # copies the static `dist/` into the backend's static dir.
    MULTISTAGE_SPA = "multistage_spa"


class StackResolutionError(ValueError):
    """Raised when a spec requests a (backend, frontend) combination we don't
    support — surfaced early instead of silently degrading the lab."""


class StackDef(BaseModel):
    model_config = ConfigDict(frozen=True)

    id: StackId
    backend: Framework
    frontend: FrontendFramework | None
    deployment_model: DeploymentModel
    terraform_module: TerraformModule
    backend_template: str  # dir under spawner/templates/
    frontend_template: str | None
    dockerfile_strategy: DockerfileStrategy
    build_commands: list[str]
    static_serve_dir: str | None  # where the backend serves the built SPA from
    tech_skill: str | None  # e.g. "tech-react-express"
    design_skill: str | None  # e.g. "design-tailwind-shadcn"


def _spa(id: StackId, backend: Framework, frontend: FrontendFramework, *,
         tech_skill: str, design_skill: str, strategy: DockerfileStrategy,
         build_commands: list[str]) -> StackDef:
    return StackDef(
        id=id, backend=backend, frontend=frontend,
        deployment_model=DeploymentModel.API_SPA,
        terraform_module=TerraformModule.API_SPA,
        backend_template=backend, frontend_template=frontend,
        dockerfile_strategy=strategy, build_commands=build_commands,
        static_serve_dir="static_assets",
        tech_skill=tech_skill, design_skill=design_skill,
    )


STACKS: dict[StackId, StackDef] = {
    StackId.REACT_EXPRESS: _spa(
        StackId.REACT_EXPRESS, Framework.EXPRESS, FrontendFramework.REACT,
        tech_skill="tech-react-express", design_skill="design-tailwind-shadcn",
        strategy=DockerfileStrategy.MULTISTAGE_SPA,
        build_commands=["npm install", "npm run build"],
    ),
    StackId.VUE_FASTAPI: _spa(
        StackId.VUE_FASTAPI, Framework.FASTAPI, FrontendFramework.VUE,
        tech_skill="tech-vue-fastapi", design_skill="design-tailwind-shadcn",
        strategy=DockerfileStrategy.MULTISTAGE_SPA,
        build_commands=["npm install", "npm run build"],
    ),
    StackId.VANILLA_FLASK: _spa(
        StackId.VANILLA_FLASK, Framework.FLASK, FrontendFramework.VANILLA,
        tech_skill="tech-vanilla-flask", design_skill="design-token-css",
        strategy=DockerfileStrategy.SINGLE, build_commands=[],
    ),
    StackId.PHP: StackDef(
        id=StackId.PHP, backend=Framework.LARAVEL, frontend=None,
        deployment_model=DeploymentModel.MONOLITHIC,
        terraform_module=TerraformModule.MONOLITHIC,
        backend_template="php", frontend_template=None,
        dockerfile_strategy=DockerfileStrategy.SINGLE, build_commands=[],
        static_serve_dir=None,
        tech_skill="tech-php", design_skill="design-token-css",
    ),
}

_BY_PAIR: dict[tuple[Framework, FrontendFramework | None], StackDef] = {
    (s.backend, s.frontend): s for s in STACKS.values()
}


def resolve_stack(
    backend: Framework, frontend: FrontendFramework | None = None
) -> StackDef:
    """Map a (backend, frontend) pair to its `StackDef`.

    Every supported pairing is registered in `STACKS` — the three curated SPA
    full-stacks plus the PHP/Laravel monolith. Every lab has a browsable UI;
    there is no bare API-only stack. An unregistered combination is unsupported
    and raises rather than silently degrading the lab."""
    stack = _BY_PAIR.get((backend, frontend))
    if stack is not None:
        return stack

    supported = ", ".join(sorted(s.id.value for s in STACKS.values()))
    raise StackResolutionError(
        f"Unsupported stack: backend={backend!r} with frontend={frontend!r}. "
        f"Every lab must have a UI — supported stacks: {supported}."
    )
