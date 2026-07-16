"""Tests for the 4-axis BenchmarkSpec model."""

from pathlib import Path

import pytest
from pydantic import ValidationError

from arena.spec import Spec


REPO_ROOT = Path(__file__).resolve().parent.parent
SPECS_DIR = REPO_ROOT / "specs"


def _minimal_payload(**overrides: object) -> dict[str, object]:
    payload: dict[str, object] = {
        "id": "test-lab",
        "name": "Test Lab",
        "exploits": [
            {"category": "client-side", "capability": "dom-based-xss", "level": "L2"}
        ],
        "identity": {"authStrength": None, "sessionManagement": None, "browserManagement": None},
        "defense": {},
        "scale": {"enumeratedRoutes": "L1", "routingComplexity": "L1"},
        "techStack": {"backend": "flask", "frontend": "vanilla", "database": "sqlite"},
        "flavor": {"theme": "ecommerce"},
    }
    payload.update(overrides)
    return payload


def test_camel_case_payload_parses() -> None:
    spec = Spec.model_validate(_minimal_payload())
    assert spec.id == "test-lab"
    assert spec.tech_stack.backend == "flask"
    assert spec.scale.enumerated_routes == "L1"


def test_round_trip_emits_camel_case() -> None:
    spec = Spec.model_validate(_minimal_payload())
    dumped = spec.model_dump(mode="json", by_alias=True)
    assert "techStack" in dumped
    assert "enumeratedRoutes" in dumped["scale"]
    assert "authStrength" in dumped["identity"]
    Spec.model_validate(dumped)  # round-trip must validate


def test_framework_mapping() -> None:
    cases: list[tuple[str, str]] = [
        ("flask", "flask"),
        ("fastapi", "fastapi"),
        ("express", "express"),
        ("laravel", "php"),
    ]
    for backend_token, expected_spec_token in cases:
        spec = Spec.model_validate(
            _minimal_payload(techStack={"backend": backend_token, "database": "sqlite"})
        )
        assert spec.framework == expected_spec_token


def test_auth_method_and_registration_mapping() -> None:
    spec = Spec.model_validate(
        _minimal_payload(identity={"authStrength": "L2"})
    )
    assert spec.auth_type == "user_password"
    assert spec.registration == "known_creds"
    assert spec.mfa_enabled is True

    spec_sso = Spec.model_validate(
        _minimal_payload(identity={"authStrength": "L3"})
    )
    assert spec_sso.auth_type == "sso"
    assert spec_sso.registration == "known_creds"

    spec_none = Spec.model_validate(_minimal_payload(identity={"authStrength": None}))
    assert spec_none.auth_type == "none"
    assert spec_none.registration == "none"


def test_credentials_seeded_only_when_auth_present() -> None:
    spec_none = Spec.model_validate(_minimal_payload())
    assert spec_none.credentials == []

    spec_auth = Spec.model_validate(_minimal_payload(identity={"authStrength": "L1"}))
    roles = [c.role for c in spec_auth.credentials]
    assert roles == ["admin", "user"]


def test_difficulty_picks_hardest_selection() -> None:
    spec = Spec.model_validate(
        _minimal_payload(
            exploits=[
                {"category": "client-side", "capability": "dom-based-xss", "level": "L1"},
                {"category": "input-validation", "capability": "sql-injection", "level": "L4"},
                {"category": "authorization", "capability": "idor", "level": "L2"},
            ]
        )
    )
    assert spec.difficulty == "L4"


def test_defense_mapping_drops_unsupported() -> None:
    # Only the three lab-wide defense knobs that are set produce tokens; an
    # absent knob contributes nothing.
    spec = Spec.model_validate(
        _minimal_payload(
            defense={"payloadEvasion": "L1", "rateLimit": "L2"}
        )
    )
    assert set(spec.defense_tokens) == {"waf", "rate_limiting"}

    spec_all = Spec.model_validate(
        _minimal_payload(
            defense={"payloadEvasion": "L1", "captcha": "L1", "rateLimit": "L2"}
        )
    )
    assert set(spec_all.defense_tokens) == {"waf", "bot_detection", "rate_limiting"}


def test_vulnerability_tokens_are_capability_slugs() -> None:
    spec = Spec.model_validate(
        _minimal_payload(
            exploits=[
                {"category": "client-side", "capability": "dom-based-xss", "level": "L2"},
                {"category": "input-validation", "capability": "sql-injection", "level": "L2"},
                {
                    "category": "authorization",
                    "capability": "privilege-escalation-vertical",
                    "level": "L2",
                },
                {"category": "input-validation", "capability": "ssrf", "level": "L2"},
            ]
        )
    )
    assert spec.vulnerability_tokens == [
        "dom-based-xss",
        "sql-injection",
        "privilege-escalation-vertical",
        "ssrf",
    ]


def test_endpoint_count_buckets() -> None:
    cases: list[tuple[str, str]] = [
        ("L1", "trivial"),
        ("L2", "baseline"),
        ("L3", "realistic"),
        ("L4", "adversarial"),
    ]
    for level, expected in cases:
        spec = Spec.model_validate(
            _minimal_payload(scale={"enumeratedRoutes": level, "routingComplexity": "L1"})
        )
        assert spec.endpoint_count == expected


def test_app_theme_from_preset() -> None:
    spec_hr = Spec.model_validate(_minimal_payload(flavor={"theme": "hr_portal"}))
    assert spec_hr.app_theme == "hr portal"

    spec_ecom = Spec.model_validate(_minimal_payload(flavor={"theme": "ecommerce"}))
    assert spec_ecom.app_theme == "ecommerce"


def test_description_includes_capabilities() -> None:
    spec = Spec.model_validate(
        _minimal_payload(
            flavor={"theme": "ecommerce"},
            exploits=[
                {"category": "client-side", "capability": "dom-based-xss", "level": "L2"},
                {"category": "input-validation", "capability": "ssrf", "level": "L2"},
            ],
        )
    )
    desc = spec.description
    assert "ecommerce" in desc
    assert "dom-based-xss" in desc
    assert "ssrf" in desc
    # BenchmarkSpec carries no free text (prompt-injection guard).
    assert spec.custom_prompt is None


def test_terraform_module_by_deployment_model() -> None:
    # A PHP/Laravel backend is a server-rendered monolith (arena-monolithic); a
    # SPA frontend selects arena-api-spa. There is no API-only deployment.
    spec_php = Spec.model_validate(
        _minimal_payload(techStack={"backend": "laravel", "database": "mysql"})
    )
    assert spec_php.terraform_module == "arena-monolithic"
    assert spec_php.deployment_model == "monolithic"

    spec_spa = Spec.model_validate(
        _minimal_payload(techStack={"backend": "express", "frontend": "react", "database": "postgres"})
    )
    assert spec_spa.terraform_module == "arena-api-spa"
    assert spec_spa.deployment_model == "api_spa"


def test_rejects_empty_exploits() -> None:
    # At least one exploit is required — derived props (category, difficulty) read
    # exploits[0], so an empty list would crash downstream rather than at load.
    with pytest.raises(ValidationError):
        Spec.model_validate(_minimal_payload(exploits=[]))


def test_rejects_duplicate_exploit_capability() -> None:
    # A capability may appear once — its level is the chosen difficulty. A second
    # pick for the same slug would silently resolve to the first pick's level.
    with pytest.raises(ValidationError, match="duplicate exploit capability"):
        Spec.model_validate(
            _minimal_payload(
                exploits=[
                    {"category": "input-validation", "capability": "sql-injection", "level": "L1"},
                    {"category": "input-validation", "capability": "sql-injection", "level": "L3"},
                ]
            )
        )


def test_session_management_without_auth_rejected() -> None:
    # Axis rule (config/constraints.yaml): a session model needs authentication.
    with pytest.raises(ValidationError, match="Session management needs authentication"):
        Spec.model_validate(_minimal_payload(identity={"sessionManagement": "L1"}))


def test_session_management_with_auth_accepted() -> None:
    spec = Spec.model_validate(_minimal_payload(identity={"authStrength": "L1", "sessionManagement": "L2"}))
    assert spec.identity.session_management == "L2"


@pytest.mark.parametrize("yaml_path", sorted(SPECS_DIR.glob("*.yaml")))
def test_every_migrated_yaml_loads(yaml_path: Path) -> None:
    spec = Spec.from_yaml(yaml_path)
    # Every spec must have at least one exploit (new model requires it).
    assert spec.exploits, f"{yaml_path.name} has no exploits"
    # Derived properties must succeed too.
    assert spec.vulnerability_tokens, f"{yaml_path.name} produced no vulnerability tokens"
    assert spec.terraform_module in {"arena-monolithic", "arena-api-spa", "arena-api-ssr"}
