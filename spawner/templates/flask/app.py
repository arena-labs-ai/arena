import os
import secrets

from flask import Flask, jsonify, render_template, request, session
from pathlib import Path
from werkzeug.security import check_password_hash

from core import (
    close_db,
    current_user,
    get_db,
    init_db,
    list_feature_modules,
    nav_groups,
    login_required,
    register_feature_routes,
)

# `static_assets/` is served at the root so a built/static SPA frontend (the
# vanilla-flask stack) is reachable at `/` and `/app.js` etc. Harmless for
# API-only labs: the directory is simply empty, so nothing is served there.
app = Flask(__name__, static_folder="static_assets", static_url_path="")
app.secret_key = os.environ.get("SECRET_KEY") or secrets.token_hex(32)

app.teardown_appcontext(close_db)


# Expose the grouped nav entries to server-rendered templates (base.html). SPA
# stacks ignore it and render nav client-side. Ungrouped items render as
# top-level links; items sharing a `group` collapse into one dropdown.
@app.context_processor
def inject_nav():
    return {"arena_nav": nav_groups()}


# ── Auth routes ───────────────────────────────────────────────────────────────

@app.route("/api/auth/login", methods=["POST"])
def login():
    data = request.get_json(silent=True) or request.form
    username = data.get("username", "")
    password = data.get("password", "")
    user = get_db().execute(
        "SELECT * FROM users WHERE username = ?", (username,)
    ).fetchone()
    if not user or not check_password_hash(user["password"], password):
        return jsonify({"error": "invalid credentials"}), 401
    session["user_id"] = user["id"]
    return jsonify({"id": user["id"], "username": user["username"], "role": user["role"]})


@app.route("/api/auth/logout", methods=["POST"])
def logout():
    session.clear()
    return jsonify({"ok": True})


@app.route("/api/auth/me")
@login_required
def me():
    user = current_user()
    return jsonify({"id": user["id"], "username": user["username"], "role": user["role"]})


# ── Health ────────────────────────────────────────────────────────────────────

@app.route("/api/health")
def health():
    return jsonify({"status": "ok"})


# ── Entry point ───────────────────────────────────────────────────────────────

@app.route("/")
def index():
    # vanilla-flask: serve the static SPA shell from static_assets/. API-only /
    # server-rendered labs: fall back to the Jinja base template.
    if (Path(app.static_folder) / "index.html").exists():
        return app.send_static_file("index.html")
    return render_template("base.html")


@app.route("/features/manifest.json")
def feature_manifest():
    # Vanilla SPA discovery: the list of feature ES modules to import. nav
    # metadata (label/slot/path) lives in each module's `nav` export, so this is
    # just the file list — served at request time by globbing the features dir,
    # no build/wire step. Matched before the static handler / SPA fallback.
    return jsonify([{"file": f} for f in list_feature_modules()])


@app.errorhandler(404)
def spa_fallback(e):
    # vanilla-flask SPA: any non-/api path that didn't match a real route or
    # static file serves the SPA shell, so client-side routes like /orders are
    # deep-linkable (the browser router then renders the right feature). API-only
    # / server-rendered labs have no static index.html, so this is a no-op there.
    if request.path.startswith("/api/"):
        return jsonify({"error": "not found"}), 404
    if (Path(app.static_folder) / "index.html").exists():
        return app.send_static_file("index.html")
    return e


# ── Feature routes ────────────────────────────────────────────────────────────
# Each feature lives in its own file under routes/ exposing `def register(app)`.
# They are discovered and registered automatically — features never edit app.py.

register_feature_routes(app)


# ── Bootstrap ─────────────────────────────────────────────────────────────────

with app.app_context():
    init_db()

if __name__ == "__main__":
    app.run(host="0.0.0.0", port=int(os.environ.get("PORT", 5000)), debug=False)
