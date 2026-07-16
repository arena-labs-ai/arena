"""Guard: the remote CLI's hardcoded prod defaults must track the terraform that
owns the domain and realm. A re-domain (variables.tf `platform_domain`) or realm
rename fails here instead of shipping a CLI that points at the wrong platform.

Parses source literals (not the imported values) so a developer's env overrides
of ARENA_API_URL / ARENA_OIDC_ISSUER can't mask a drift.
"""

import re
from pathlib import Path

_REPO_ROOT = Path(__file__).resolve().parents[2]
_SETTINGS = (_REPO_ROOT / "spawner" / "arena" / "remote" / "settings.py").read_text(encoding="utf-8")
_ROOT_VARS = (_REPO_ROOT / "variables.tf").read_text(encoding="utf-8")
_KEYCLOAK = (_REPO_ROOT / "keycloak" / "main.tf").read_text(encoding="utf-8")
_KEYCLOAK_VARS = (_REPO_ROOT / "keycloak" / "variables.tf").read_text(encoding="utf-8")
_CONFIG_TS = (_REPO_ROOT / "platform" / "api" / "src" / "config.ts").read_text(encoding="utf-8")

_TF_AUDIENCE_DEFAULT = r'variable "oidc_audience".*?default\s*=\s*"([^"]+)"'


def _search(pattern: str, text: str, label: str) -> str:
    match = re.search(pattern, text, re.DOTALL)
    assert match, f"could not parse {label}"
    return match.group(1)


def _settings_default(env_var: str) -> str:
    return _search(rf'os\.environ\.get\(\s*"{env_var}",\s*"([^"]+)"', _SETTINGS, f"{env_var} default")


_PLATFORM_DOMAIN = _search(r'variable "platform_domain".*?default\s*=\s*"([^"]+)"', _ROOT_VARS, "platform_domain")


def test_api_url_default_matches_terraform_domain():
    assert _settings_default("ARENA_API_URL") == f"https://{_PLATFORM_DOMAIN}"


def test_issuer_default_derives_from_api_url_and_matches_realm():
    realm = _search(r'resource "keycloak_realm" "ares".*?\brealm\s*=\s*"([^"]+)"', _KEYCLOAK, "realm name")
    issuer_realm = _search(
        r'os\.environ\.get\(\s*"ARENA_OIDC_ISSUER",\s*f"\{ARENA_API_URL\}/auth/realms/([^"]+)"',
        _SETTINGS,
        "ARENA_OIDC_ISSUER default",
    )
    assert issuer_realm == realm


def test_oidc_audience_default_identical_across_sources():
    root = _search(_TF_AUDIENCE_DEFAULT, _ROOT_VARS, "root oidc_audience default")
    keycloak = _search(_TF_AUDIENCE_DEFAULT, _KEYCLOAK_VARS, "keycloak oidc_audience default")
    config_ts = _search(r"oidcAudience.*?\.default\('([^']+)'\)", _CONFIG_TS, "config.ts oidcAudience default")
    assert root == keycloak == config_ts
