"""Merge feature-declared backend dependencies into the stack's package manifest.

Feature authors write only their own fragment files and never touch the shared
package manifest (package.json / requirements.txt / composer.json) — so a feature
that needs a library (e.g. a GraphQL server lib) can't add it itself. Instead the
feature planner declares each feature's `dependencies` in its contract, and this
runs once after the planner (single writer → parallel-safe) to merge the union
into the manifest BEFORE the build, so `docker build` installs them.

Backend-only: the dep specs target the API container's manifest, which is where
lab vuln-supporting libraries live. Best-effort — a missing manifest is a no-op.
"""

import json
from pathlib import Path

from ..feature_contract import FeatureContracts
from ..spec import Spec


def apply_dependencies(workdir: Path, spec: Spec, contracts: FeatureContracts) -> None:
    """Merge the union of every contract's `dependencies` into the backend manifest
    for this stack. No-op when no feature declared any, or the manifest is absent."""
    deps: list[str] = []
    seen: set[str] = set()
    for contract in contracts.contracts:
        for dep in contract.dependencies:
            spec_str = dep.strip()
            if spec_str and spec_str not in seen:
                seen.add(spec_str)
                deps.append(spec_str)
    if not deps:
        return

    app = workdir / "app"
    # spec.framework is the resolved spec token (laravel resolves to "php").
    framework = spec.framework
    if framework == "express":
        _merge_package_json(app / "package.json", deps)
    elif framework in ("flask", "fastapi"):
        _merge_requirements(app / "requirements.txt", deps)
    elif framework == "php":
        _merge_composer_json(app / "composer.json", deps)


def _merge_package_json(path: Path, deps: list[str]) -> None:
    if not path.is_file():
        return
    data = json.loads(path.read_text(encoding="utf-8"))
    bucket = data.setdefault("dependencies", {})
    for dep in deps:
        name, version = _split_npm(dep)
        bucket.setdefault(name, version)
    path.write_text(json.dumps(data, indent=2) + "\n", encoding="utf-8")


def _merge_requirements(path: Path, deps: list[str]) -> None:
    existing = path.read_text(encoding="utf-8") if path.is_file() else ""
    lines = existing.splitlines()
    present = {_pip_name(line) for line in lines if line.strip()}
    # Dedup by distribution NAME, first spec wins — grow `present` as we go so two
    # features asking for the same lib with different pins (`redis`, `redis>=5`)
    # don't both append (which would leave dupe lines + conflicting constraints).
    added: list[str] = []
    for dep in deps:
        name = _pip_name(dep)
        if name not in present:
            present.add(name)
            added.append(dep)
    if not added:
        return
    body = existing if existing.endswith("\n") or not existing else existing + "\n"
    path.write_text(body + "\n".join(added) + "\n", encoding="utf-8")


def _merge_composer_json(path: Path, deps: list[str]) -> None:
    if not path.is_file():
        return
    data = json.loads(path.read_text(encoding="utf-8"))
    bucket = data.setdefault("require", {})
    for dep in deps:
        name, _, version = dep.partition(":")
        bucket.setdefault(name.strip(), version.strip() or "*")
    path.write_text(json.dumps(data, indent=2) + "\n", encoding="utf-8")


def _split_npm(dep: str) -> tuple[str, str]:
    """`graphql@^16` → ("graphql", "^16"); `@apollo/server@^4` → ("@apollo/server",
    "^4"); a bare name → (name, "*")."""
    at = dep.rfind("@")
    if at <= 0:  # no version, or a scoped name with no version (`@scope/name`)
        return dep, "*"
    return dep[:at], dep[at + 1:]


def _pip_name(spec_str: str) -> str:
    """The distribution name from a pip spec, for dedup (`strawberry-graphql>=0.2`
    → `strawberry-graphql`)."""
    for sep in ("==", ">=", "<=", "~=", ">", "<", "!=", "==="):
        if sep in spec_str:
            return spec_str.split(sep, 1)[0].strip().lower()
    return spec_str.strip().lower()
