"""Shared core for the Flask app: DB access, auth helpers, and the fragment
loaders that auto-discover per-feature routes / schema / seed / nav.

Both `app.py` and every per-feature route fragment under `routes/` import from
here. `core` never imports `app`, so there is no circular import: fragments do
`from core import get_db, current_user, login_required`.
"""
import importlib.util
import json
import sqlite3
from functools import wraps
from pathlib import Path

from flask import g, jsonify, session

APP_DIR = Path(__file__).resolve().parent
DB_PATH = Path(__import__("os").environ.get("DB_PATH", "/data/app.db"))


# ── Database ──────────────────────────────────────────────────────────────────

def get_db() -> sqlite3.Connection:
    if "db" not in g:
        DB_PATH.parent.mkdir(parents=True, exist_ok=True)
        g.db = sqlite3.connect(DB_PATH)
        g.db.row_factory = sqlite3.Row
        g.db.execute("PRAGMA journal_mode=WAL")
    return g.db


def close_db(e=None) -> None:
    db = g.pop("db", None)
    if db:
        db.close()


def _apply_sql_dir(db: sqlite3.Connection, subdir: str) -> None:
    """Run every `*.sql` file in APP_DIR/<subdir> in sorted (deterministic) order.

    Feature fragments own one file each (e.g. schema/orders.sql); `_base.sql`
    sorts first so the skeleton's base tables/seed land before feature ones.
    """
    d = APP_DIR / subdir
    if not d.is_dir():
        return
    for sql_file in sorted(d.glob("*.sql")):
        script = sql_file.read_text()
        if script.strip():
            db.executescript(script)


def init_db() -> None:
    DB_PATH.parent.mkdir(parents=True, exist_ok=True)
    db = sqlite3.connect(DB_PATH)
    db.row_factory = sqlite3.Row
    db.execute("""
        CREATE TABLE IF NOT EXISTS users (
            id       INTEGER PRIMARY KEY AUTOINCREMENT,
            username TEXT    UNIQUE NOT NULL,
            password TEXT    NOT NULL,
            role     TEXT    NOT NULL DEFAULT 'user'
        )
    """)
    db.commit()
    # Feature tables: each feature owns schema/<feature>.sql
    _apply_sql_dir(db, "schema")
    db.commit()
    # User seed is written by the skeleton (it needs werkzeug password hashing,
    # so it lives in app.py, a single-writer step that runs before features).
    seed_users(db)
    db.commit()
    # Feature seed data: each feature owns seed/<feature>.sql
    _apply_sql_dir(db, "seed")
    db.commit()
    db.close()


def seed_users(db: sqlite3.Connection) -> None:
    """Overridden/filled by the skeleton stage with INSERT OR IGNORE statements.

    Default is a no-op so an unscaffolded template still boots.
    """
    # --- AGENT (skeleton): seed users below ---
    # Use: from werkzeug.security import generate_password_hash
    # db.execute(
    #     "INSERT OR IGNORE INTO users (username, password, role) VALUES (?, ?, ?)",
    #     ("admin@example.com", generate_password_hash("Admin123!"), "admin"),
    # )
    pass


# ── Auth helpers ──────────────────────────────────────────────────────────────

def current_user() -> dict | None:
    user_id = session.get("user_id")
    if not user_id:
        return None
    row = get_db().execute("SELECT * FROM users WHERE id = ?", (user_id,)).fetchone()
    return dict(row) if row else None


def login_required(f):
    @wraps(f)
    def decorated(*args, **kwargs):
        if not current_user():
            return jsonify({"error": "unauthorized"}), 401
        return f(*args, **kwargs)
    return decorated


# ── Fragment loaders ────────────────────────────────────────────────────────

def register_feature_routes(app) -> None:
    """Import every routes/<feature>.py and call its register(app).

    Each feature owns one file that exposes `def register(app): ...`. Loaded in
    sorted order; files starting with `_` are skipped. Features never edit app.py.
    """
    routes_dir = APP_DIR / "routes"
    if not routes_dir.is_dir():
        return
    for route_file in sorted(routes_dir.glob("*.py")):
        if route_file.name.startswith("_"):
            continue
        spec = importlib.util.spec_from_file_location(
            f"features.{route_file.stem}", route_file
        )
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        register = getattr(module, "register", None)
        if callable(register):
            register(app)


def list_feature_modules() -> list[str]:
    """Sorted filenames of the vanilla SPA's feature ES modules under
    static_assets/features/. The vanilla shell fetches this list and imports each
    module (reading its `nav` export). Empty for non-vanilla labs / no features."""
    d = APP_DIR / "static_assets" / "features"
    if not d.is_dir():
        return []
    return sorted(p.name for p in d.glob("*.js") if not p.name.startswith("_"))


def load_nav() -> list[dict]:
    """Sorted union of nav/<feature>.json fragments ({label, href, slot, group?}).

    Rendered by base.html for server-rendered labs; ignored by SPA stacks. The
    optional `group` string collapses related links into one dropdown — see
    nav_groups(), which base.html actually iterates.
    """
    nav_dir = APP_DIR / "nav"
    if not nav_dir.is_dir():
        return []
    items: list[dict] = []
    for frag in sorted(nav_dir.glob("*.json")):
        try:
            data = json.loads(frag.read_text())
        except Exception:
            continue
        items.extend(data if isinstance(data, list) else [data])
    items.sort(key=lambda it: (it.get("slot", 100), it.get("label", "")))
    return items


def nav_groups() -> list[dict]:
    """Fold load_nav() into ordered top-level nav entries, collapsing items that
    share a `group` string into one dropdown. base.html renders this.

    Each entry is one of:
      - {"type": "link",  "slot": int, "label": str, "item": {label, href, ...}}
      - {"type": "group", "slot": int, "label": str, "items": [{...}, ...]}

    Ungrouped items stay top-level links. A group's effective slot is the MIN
    slot of its members, so links and menus interleave by effective slot then
    label; a group's own links are sorted by slot then label.
    """
    groups: dict[str, dict] = {}   # group label -> {"slot": min, "items": [...]}
    entries: list[dict] = []
    for item in load_nav():
        slot = item.get("slot", 100)
        group = item.get("group")
        if not group:
            entries.append({"type": "link", "slot": slot,
                            "label": item.get("label", ""), "item": item})
            continue
        if group not in groups:
            groups[group] = {"slot": slot, "items": []}
            # Reserve the group's position; slot/items finalized below.
            entries.append({"type": "group", "group": group})
        groups[group]["items"].append(item)
        groups[group]["slot"] = min(groups[group]["slot"], slot)
    # Finalize group entries: sort members, set effective slot + label.
    finalized: list[dict] = []
    for e in entries:
        if e["type"] != "group":
            finalized.append(e)
            continue
        g = groups[e["group"]]
        items = sorted(g["items"],
                       key=lambda it: (it.get("slot", 100), it.get("label", "")))
        finalized.append({"type": "group", "slot": g["slot"],
                          "label": e["group"], "items": items})
    finalized.sort(key=lambda e: (e["slot"], e["label"]))
    return finalized
