import os
import secrets
from contextlib import asynccontextmanager
from pathlib import Path

import uvicorn
from fastapi import Depends, FastAPI, HTTPException, Request
from starlette.middleware.sessions import SessionMiddleware

from core import (
    get_current_user,  # noqa: F401  (re-exported for convenience)
    get_db,
    init_db,
    pwd_hash,
    register_feature_routers,
    require_auth,
)


# ── App setup ─────────────────────────────────────────────────────────────────

@asynccontextmanager
async def lifespan(app: FastAPI):
    init_db()
    yield

app = FastAPI(lifespan=lifespan)
app.add_middleware(
    SessionMiddleware,
    secret_key=os.environ.get("SECRET_KEY") or secrets.token_hex(32),
)


# ── Auth routes ───────────────────────────────────────────────────────────────

@app.post("/api/auth/login")
async def login(request: Request):
    data = await request.json()
    username = data.get("username", "")
    password = data.get("password", "")
    db = get_db()
    row = db.execute("SELECT * FROM users WHERE username = ?", (username,)).fetchone()
    db.close()
    if not row or not pwd_hash.verify(password, row["password"]):
        raise HTTPException(status_code=401, detail="invalid credentials")
    request.session["user_id"] = row["id"]
    return {"id": row["id"], "username": row["username"], "role": row["role"]}


@app.post("/api/auth/logout")
async def logout(request: Request):
    request.session.clear()
    return {"ok": True}


@app.get("/api/auth/me")
async def me(user: dict = Depends(require_auth)):
    return {"id": user["id"], "username": user["username"], "role": user["role"]}


# ── Health ────────────────────────────────────────────────────────────────────

@app.get("/api/health")
async def health():
    return {"status": "ok"}


# ── Feature routers ───────────────────────────────────────────────────────────
# Each feature lives in its own file under routers/ exposing `def register(app)`.
# They are discovered and registered automatically — features never edit main.py.
# Registered BEFORE the static mount so every /api/* route wins over the SPA.

register_feature_routers(app)


# ── Static SPA frontend ─────────────────────────────────────────────────────────
# Present only for the vue-fastapi SPA stack: the multi-stage Docker build drops
# the compiled Vue bundle into `static_assets/`. Real asset files are served
# directly; every other non-/api path falls back to index.html so client-side
# routes like /orders and /orders/123 are deep-linkable (the browser router then
# renders the right feature). Registered LAST so /api/* and feature routers win.
# Guarded so API-only labs (no `static_assets/`) are unaffected.
from fastapi.responses import FileResponse  # noqa: E402
from fastapi.staticfiles import StaticFiles  # noqa: E402

_STATIC_DIR = Path(__file__).parent / "static_assets"
if _STATIC_DIR.is_dir():
    _ASSETS_DIR = _STATIC_DIR / "assets"
    if _ASSETS_DIR.is_dir():
        app.mount("/assets", StaticFiles(directory=str(_ASSETS_DIR)), name="assets")

    @app.get("/{full_path:path}")
    async def spa_fallback(full_path: str):
        candidate = _STATIC_DIR / full_path
        if full_path and candidate.is_file():
            return FileResponse(candidate)
        return FileResponse(_STATIC_DIR / "index.html")


if __name__ == "__main__":
    uvicorn.run("main:app", host="0.0.0.0", port=int(os.environ.get("PORT", 5000)))
