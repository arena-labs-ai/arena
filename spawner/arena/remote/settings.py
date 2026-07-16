"""Configuration for the remote CLI. Env-overridable, zero heavy imports.

Defaults point at the hosted ARENA platform (the `arena-labs.ai` deployment —
see terraform `platform_domain` and the keycloak realm issuer output).
"""

import os
from pathlib import Path

ARENA_API_URL: str = os.environ.get("ARENA_API_URL", "https://arena-labs.ai").rstrip("/")

ARENA_OIDC_ISSUER: str = os.environ.get("ARENA_OIDC_ISSUER", f"{ARENA_API_URL}/auth/realms/ares").rstrip("/")

ARENA_OIDC_CLIENT_ID: str = os.environ.get("ARENA_OIDC_CLIENT_ID", "arena-cli")


def config_dir() -> Path:
    """`~/.config/arena/`, honoring `XDG_CONFIG_HOME`. Read at call time so a test
    can point `XDG_CONFIG_HOME` at a tmp dir."""
    xdg = os.environ.get("XDG_CONFIG_HOME")
    base = Path(xdg) if xdg else Path.home() / ".config"
    return base / "arena"


def tokens_path() -> Path:
    return config_dir() / "tokens.json"
