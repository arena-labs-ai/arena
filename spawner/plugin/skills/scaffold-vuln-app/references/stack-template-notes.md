# Stack Template Notes

Use this file as the first map after the framework template is copied. It is
not a replacement for reading the specific files you edit; it keeps you
from searching the whole template tree just to find the entry points.

**If a `tech-<stack>` skill was enabled for you, that skill is the
authoritative file map — read it first.** This file is the fallback for bare,
uncurated backends.

## The universal structure

Every stack now follows the same shape: a small set of **shared entrypoints**
the skeleton ships (and the skeleton may lightly configure), plus **per-feature
fragment directories** that the app auto-discovers at boot/build. Feature
authors never edit shared entrypoints — they only create new fragment files.
The scaffold/skeleton stage:

- Fills base/home content + theme tokens in the shared layout.
- Seeds **users only**, in the stack's documented skeleton-only location (below).
- Optionally puts skeleton-wide base tables/seed in `_base.sql` fragments
  (`_`-prefixed files sort first and are skeleton-owned).
- Does **not** add any feature routes — those come in the feature stages.

The backend loaders apply fragment files in **sorted order** (`_base.sql`
first; `_`-prefixed skipped). Seeds re-run on every boot, so all seed SQL must
be idempotent (`INSERT OR IGNORE`).

## Flask

- `app.py` — Flask app entrypoint: serves the SPA, auth + health routes, and
  calls the loader that auto-imports every `routes/<feature>.py`. **Shared —
  not edited by features; skeleton does not add feature routes here.**
- `core.py` — shared helpers (`get_db`, `current_user`, `login_required`) and
  the fragment loaders. **Skeleton-only seed location:** seed users in `core.py`
  `seed_users()`.
- `templates/base.html` — the server-rendered shared layout. Feature nav links
  come from `nav/<feature>.json` fragments; the layout renders the sorted union.
- Feature fragment dirs (a feature creates these): `routes/<feature>.py`
  (exposes `def register(app)`), `schema/<feature>.sql`, `seed/<feature>.sql`,
  and `nav/<feature>.json` (`{label, href, slot}`).
- `requirements.txt` already includes the base runtime dependencies.

## Express

- `server.js` — Express app entrypoint: auth + health routes, then the loader
  that auto-requires every `routes/<feature>.js`, then the static-SPA block.
  **Shared — not edited by features.**
- `core.js` — shared core: the `db` singleton, `currentUser`, `requireAuth`,
  `initDb()`, and the fragment loaders. **Skeleton-only seed location:** seed
  users in `core.js` `seedUsers()`.
- Feature fragment dirs (a feature creates these): `routes/<feature>.js`
  (`module.exports = function register(app) {...}`), `schema/<feature>.sql`,
  `seed/<feature>.sql`.
- The frontend SPA lives in `frontend/`; a feature creates one
  `frontend/src/features/<feature>.jsx` (exports a `nav` descriptor +
  default component), auto-discovered via `import.meta.glob`.
- `package.json` already declares the runtime dependencies.

## PHP / Slim

- `public/index.php` — the Slim application entry point: auth routes,
  `/api/health`, the auth-branched `/` home, and a loader that auto-includes
  every feature route file in `src/routes/`. **Shared — features never edit this
  file.** The skeleton fills the `<!-- AGENT HOME CONTENT -->` marker (signed-in
  landing content) here.
- `src/routes/<feature>.php` — one file per feature, each returning a closure
  `function ($app) { ... }` that registers its route(s).
- `src/schema/<feature>.sql` — one per feature (`CREATE TABLE IF NOT EXISTS …`).
- `src/seed/<feature>.sql` — one per feature (`INSERT OR IGNORE …`).
- `src/nav/<feature>.json` — one per feature (`{label, href, slot}`); the shared
  layout renders the sorted union.
- `init_db.php` — creates the base `users` table, applies every
  `src/schema/*.sql` then `src/seed/*.sql`, and seeds users. **Skeleton-only
  seed location:** seed users at the `// --- AGENT (skeleton): seed users
  below ---` marker (the only skeleton edit here — it needs `password_hash()`).
- `src/db.php` holds the PDO connection and `db_fetchone`,
  `db_fetchall`, and `db_execute` helpers.
- `src/auth.php` holds the session/current-user helpers and
  `render_page()` (the shared layout, owns the one auth-aware nav);
  `src/views.php` holds the `render_card` / `render_table` HTML partials.
- `composer.json` already declares Slim and PSR-7 dependencies.

## FastAPI

- `main.py` — FastAPI app entrypoint: auth + health routes, then the loader
  that registers every `routers/<feature>.py`, then the static mount. **Shared
  — not edited by features.**
- `core.py` — shared helpers (`get_db`, `get_current_user`, `require_auth`,
  `pwd_hash`) and the loaders (`init_db()`, `register_feature_routers()`).
  **Skeleton-only seed location:** seed users in `core.py` `seed_users()`.
- Feature fragment dirs (a feature creates these): `routers/<feature>.py`
  (exposes `register(app)`), `schema/<feature>.sql`, `seed/<feature>.sql`.
- The frontend SPA lives in `frontend/`; a feature creates one
  `frontend/src/features/<feature>.vue` (exports a `nav` descriptor + the SFC),
  auto-discovered via `import.meta.glob`.
- `requirements.txt` contains the base runtime dependencies.
