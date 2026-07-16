import sys
from pathlib import Path

# Ensure the repo root is on sys.path when this file is run directly
# (e.g. `uv run arena` or `python arena/__main__.py`)
_root = Path(__file__).resolve().parent.parent
if str(_root) not in sys.path:
    sys.path.insert(0, str(_root))

from arena.cli import main  # noqa: E402

main()
