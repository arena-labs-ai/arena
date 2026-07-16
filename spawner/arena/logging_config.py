"""Shared logging setup for ARENA process entry points.

Every entry point (`cli`, `runner`, `validator`) needs the same `[arena]`
stderr logging configuration. Centralize it here so the `basicConfig` call
lives in one place rather than being copy-pasted into each `main()`.
"""

import logging
import sys

_LOG_FORMAT = "[arena] %(message)s"


def configure_logging(level: int = logging.INFO) -> None:
    """Configure root logging for an ARENA entry point.

    Idempotent in practice: `logging.basicConfig` is a no-op once the root
    logger already has handlers.
    """
    logging.basicConfig(level=level, format=_LOG_FORMAT, stream=sys.stderr)
