"""Shared core for the FastAPI app: DB access, auth helpers, and the fragment
loaders that auto-discover per-feature routers / schema / seed.

Both `main.py` and every per-feature router fragment under `routers/` import
from here. `core` never imports `main`, so there is no circular import:
fragments do `from core import get_db, require_auth`.

This is an API-only backend (it pairs with the Vue SPA, which owns nav), so —
unlike the Flask stack — there are no nav fragments here.
"""
import importlib.util
import os
import sqlite3
from pathlib import Path

from fastapi import HTTPException, Request
from pwdlib import PasswordHash

APP_DIR = Path(__file__).resolve().parent
DB_PATH = os.environ.get("DB_PATH", "/data/app.db")

pwd_hash = PasswordHash.recommended()


# ── Database ──────────────────────────────────────────────────────────────────

def get_db() -> sqlite3.Connection:
    Path(DB_PATH).parent.mkdir(parents=True, exist_ok=True)
    db = sqlite3.connect(DB_PATH)
    db.row_factory = sqlite3.Row
    db.execute("PRAGMA journal_mode=WAL")
    return db


def _apply_sql_dir(db: sqlite3.Connection, subdir: str) -> None:
    """Run every `*.sql` file in APP_DIR/<subdir> in sorted (deterministic) order.

    Feature fragments own one file each (e.g. schema/orders.sql); `_base.sql`
    sorts first so the skeleton's base tables/seed land before feature ones.
    Empty files are skipped.
    """
    d = APP_DIR / subdir
    if not d.is_dir():
        return
    for sql_file in sorted(d.glob("*.sql")):
        script = sql_file.read_text()
        if script.strip():
            db.executescript(script)


def init_db() -> None:
    Path(DB_PATH).parent.mkdir(parents=True, exist_ok=True)
    db = get_db()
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
    # User seed is written by the skeleton (it needs pwdlib password hashing,
    # so it lives below, a single-writer step that runs before feature seeds).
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
    # Use: from core import pwd_hash
    # db.execute(
    #     "INSERT OR IGNORE INTO users (username, password, role) VALUES (?, ?, ?)",
    #     ("admin@example.com", pwd_hash.hash("Admin123!"), "admin"),
    # )
    pass


# ── Auth helpers ──────────────────────────────────────────────────────────────

def get_current_user(request: Request) -> dict | None:
    user_id = request.session.get("user_id")
    if not user_id:
        return None
    db = get_db()
    row = db.execute("SELECT * FROM users WHERE id = ?", (user_id,)).fetchone()
    db.close()
    return dict(row) if row else None


def require_auth(request: Request) -> dict:
    user = get_current_user(request)
    if not user:
        raise HTTPException(status_code=401, detail="unauthorized")
    return user


# ── Fragment loaders ────────────────────────────────────────────────────────

def register_feature_routers(app) -> None:
    """Import every routers/<feature>.py and call its register(app).

    Each feature owns one file that exposes `def register(app): ...` (typically
    `app.include_router(router)`). Loaded in sorted order; files starting with
    `_` are skipped. Features never edit main.py.
    """
    routers_dir = APP_DIR / "routers"
    if not routers_dir.is_dir():
        return
    for router_file in sorted(routers_dir.glob("*.py")):
        if router_file.name.startswith("_"):
            continue
        spec = importlib.util.spec_from_file_location(
            f"features.{router_file.stem}", router_file
        )
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        register = getattr(module, "register", None)
        if callable(register):
            register(app)
