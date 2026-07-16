"""ARENA spawner package.

Public names are resolved lazily (PEP 562) so importing a lightweight entry
point — e.g. `arena.cli` for the remote-only CLI — never transitively pulls the
local build/score stack (`claude-agent-sdk`, `boto3`, `logfire`). Each name is
imported from its module only on first access.
"""

from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from .manifest import Manifest, ManifestError
    from .plan import Plan, PlanError
    from .progress import LoggingSink, ProgressSink
    from .spawn.errors import SpawnError
    from .spawn.pipeline import spawn
    from .spec import Spec

_EXPORTS: dict[str, str] = {
    "Manifest": ".manifest",
    "ManifestError": ".manifest",
    "Plan": ".plan",
    "PlanError": ".plan",
    "LoggingSink": ".progress",
    "ProgressSink": ".progress",
    "Spec": ".spec",
    "SpawnError": ".spawn.errors",
    "spawn": ".spawn.pipeline",
}

__all__ = [
    "spawn",
    "Spec",
    "Plan",
    "PlanError",
    "Manifest",
    "ManifestError",
    "SpawnError",
    "ProgressSink",
    "LoggingSink",
]


def __getattr__(name: str) -> object:
    module_path = _EXPORTS.get(name)
    if module_path is None:
        raise AttributeError(f"module {__name__!r} has no attribute {name!r}")
    from importlib import import_module

    module = import_module(module_path, __name__)
    return getattr(module, name)
