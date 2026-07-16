"""Per-spawn run-root lifecycle: create a sterilized directory holding only the
agent's output workdir plus copies of the inputs it needs, and prune those
copied support trees once the run is done."""

import logging
import shutil
import uuid
from pathlib import Path

from .. import config as cfg
from ..spec import Spec

logger = logging.getLogger("arena.spawn")


def prepare_run_root(arena_root: Path, spec: Spec) -> tuple[Path, Path]:
    """Create a sterilized per-spawn run root and return (run_root, workdir).

    The run root lives outside the spawner repo and contains ONLY the agent's
    output workdir plus copies of the inputs it needs (templates, capability
    taxonomy, skill plugin). The agent's cwd is this run root, and no prompt or
    environment variable points back to the spawner source.
    """
    run_root = Path(cfg.RUNS_DIR) / f"{spec.id}-{uuid.uuid4().hex[:8]}"
    workdir = run_root / cfg.RUN_WORKDIR
    workdir.mkdir(parents=True, exist_ok=True)
    for name in cfg.RUN_SUPPORT_TREES:
        shutil.copytree(arena_root / name, run_root / name, dirs_exist_ok=True)
    return run_root, workdir


def prune_run_support_trees(run_root: Path) -> None:
    for name in cfg.RUN_SUPPORT_TREES:
        support_path = run_root / name
        if not support_path.exists():
            continue
        try:
            if support_path.is_dir() and not support_path.is_symlink():
                shutil.rmtree(support_path)
            else:
                support_path.unlink()
        except OSError:
            logger.warning(
                "failed to prune copied run support tree: %s",
                support_path,
                exc_info=True,
            )
