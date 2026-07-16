"""Tests for the deterministic pre-skeleton template scaffolding."""

from pathlib import Path

import pytest

from arena.spawn.scaffold import ScaffoldError, copy_stack_template
from arena.spec import Spec

REPO_ROOT = Path(__file__).resolve().parent.parent
TEMPLATES = REPO_ROOT / "templates"


def _spec(framework: str, frontend: str | None = None) -> Spec:
    tech_stack: dict[str, object] = {"backend": framework, "database": "sqlite"}
    if frontend:
        tech_stack["frontend"] = frontend
    payload: dict[str, object] = {
        "id": "scaff",
        "name": "Scaff",
        "exploits": [
            {"category": "client-side", "capability": "dom-based-xss", "level": "L2"}
        ],
        "identity": {"authStrength": "L1"},
        "scale": {"enumeratedRoutes": "L1", "routingComplexity": "L1"},
        "techStack": tech_stack,
        "flavor": {"theme": "ecommerce"},
    }
    return Spec.model_validate(payload)


@pytest.mark.parametrize(
    "framework,frontend,expected,absent",
    [
        # Multi-stage SPA: frontend source copied + Dockerfile.spa activated.
        ("express", "react", ["Dockerfile", "frontend/package.json", "server.js"], ["Dockerfile.spa"]),
        ("fastapi", "vue", ["Dockerfile", "frontend/package.json", "main.py"], ["Dockerfile.spa"]),
        # Static SPA: vanilla copied into static_assets, no build, no stray spa Dockerfile.
        ("flask", "vanilla", ["Dockerfile", "static_assets/index.html", "static_assets/app.js", "app.py"], ["Dockerfile.spa"]),
        # Monolith: server-rendered backend, no SPA build.
        ("laravel", None, ["Dockerfile"], ["frontend", "Dockerfile.spa"]),
    ],
)
def test_scaffold_lays_out_expected_tree(
    tmp_path: Path, framework: str, frontend: str | None, expected: list[str], absent: list[str]
) -> None:
    copy_stack_template(_spec(framework, frontend), tmp_path / "work", TEMPLATES)
    app_dir = tmp_path / "work" / "app"
    for rel in expected:
        assert (app_dir / rel).exists(), f"missing {rel}"
    for rel in absent:
        assert not (app_dir / rel).exists(), f"unexpected {rel}"


def test_scaffold_refuses_non_empty_app(tmp_path: Path) -> None:
    app_dir = tmp_path / "work" / "app"
    app_dir.mkdir(parents=True)
    (app_dir / "stray.txt").write_text("x")
    with pytest.raises(ScaffoldError):
        copy_stack_template(_spec("flask", "vanilla"), tmp_path / "work", TEMPLATES)


def test_scaffold_missing_template_dir_raises(tmp_path: Path) -> None:
    # An empty templates dir has no backend template to copy.
    with pytest.raises(ScaffoldError):
        copy_stack_template(_spec("flask", "vanilla"), tmp_path / "work", tmp_path / "empty-templates")
