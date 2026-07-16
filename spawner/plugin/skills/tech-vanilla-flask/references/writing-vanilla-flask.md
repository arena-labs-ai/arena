# Writing idiomatic vanilla JS + Flask code

Concrete, copy-pasteable patterns for the `vanilla-flask` stack. Everything ties
to the helpers the template ships (`core.py`: `get_db()`, `current_user()`,
`@login_required`; `app.js`: the `api` helper passed into your
`render()`; `style.css`: `.card`, `.btn`, `.alert`, `.form-group`, `table`).
There is **no build step** — feature modules are served as-is.

## Umbrella rule — create fragments, never edit entrypoints

> **A feature author creates ONLY its own files and NEVER edits `app.py`,
> `core.py`, `app.js`, `index.html`, or `base.html`.** They auto-discover
> features. A feature drops these self-contained fragments:
>
> - `routes/<feature>.py` — backend routes (exposes `register(app)`)
> - `schema/<feature>.sql` — `CREATE TABLE IF NOT EXISTS ...`
> - `seed/<feature>.sql` — `INSERT OR IGNORE ...` (re-runs each boot)
> - `features/<feature>.js` — the frontend ES module (`nav` + `render()`)
>
> One author owns **both halves** (Flask backend + vanilla frontend) of its
> feature. Parallel agents touch disjoint files and never collide.

## Backend (Flask, `routes/<feature>.py`)

Each feature owns one file under `routes/`. It must expose `def register(app)`;
`register_feature_routes(app)` (in `core.py`) imports every `routes/*.py` in
sorted order (`_`-prefixed skipped) and calls `register(app)`. Import helpers
from `core` — never from `app` (avoids a circular import).

### An auth-checked data route

Gate with `@login_required` (returns `401` JSON). Use the request-scoped
`get_db()` connection — it's opened lazily and closed for you in `close_db`, so
do **not** call `.close()` yourself here. Return JSON (a dict, or `jsonify(...)`).

```python
from core import get_db, current_user, login_required

def register(app):
    @app.get("/api/tickets")
    @login_required
    def list_tickets():
        rows = get_db().execute(
            "SELECT id, subject, priority, status FROM tickets ORDER BY created_at DESC"
        ).fetchall()
        return jsonify([dict(r) for r in rows])
```

`g.db.row_factory = sqlite3.Row` is set in `get_db()`, so `dict(r)` gives JSON
keyed by column name. (`jsonify` and `request` come from Flask — import them in
the fragment, or return a plain dict/list and let Flask serialize it.)

### A detail-by-id route (typed converter + 404)

Use Flask's `<int:ticket_id>` URL converter so the id is validated/coerced.
Return a real `404` tuple for a missing row — not an empty object.

```python
def register(app):
    @app.get("/api/tickets/<int:ticket_id>")
    @login_required
    def get_ticket(ticket_id):
        row = get_db().execute(
            "SELECT * FROM tickets WHERE id = ?", (ticket_id,)
        ).fetchone()
        if not row:
            return jsonify({"error": "not found"}), 404
        return jsonify(dict(row))
```

Define every route for the feature inside the one `register(app)` body.

### Request body parsing (clean write route)

Parse with `request.get_json() or {}`, pull fields with `.get(...)`, validate the
minimum, and return a sensible status.

```python
def register(app):
    @app.post("/api/tickets")
    @login_required
    def create_ticket():
        data = request.get_json() or {}
        subject = (data.get("subject") or "").strip()
        if not subject:
            return jsonify({"error": "subject is required"}), 400
        db = get_db()
        cur = db.execute(
            "INSERT INTO tickets (user_id, subject, status) VALUES (?, ?, 'open')",
            (current_user()["id"], subject),
        )
        db.commit()
        return jsonify({"id": cur.lastrowid, "subject": subject, "status": "open"}), 201
```

### Parameterized queries — always

Every value flows through a `?` placeholder + params tuple. Never f-string a
value into SQL for a clean feature.

```python
get_db().execute("SELECT * FROM tickets WHERE status = ?", (status,))   # good
get_db().execute(f"SELECT * FROM tickets WHERE status = '{status}'")    # injection
```

## Backend schema + seed (`schema/<feature>.sql`, `seed/<feature>.sql`)

A feature owns one schema file and one seed file. `init_db()` runs every
`schema/*.sql` then every `seed/*.sql` in sorted order on each boot (`_base.sql`
sorts first; `_`-prefixed files are skeleton-owned). Use
`CREATE TABLE IF NOT EXISTS` and `INSERT OR IGNORE` so re-running on each boot is
idempotent.

```sql
-- schema/tickets.sql
CREATE TABLE IF NOT EXISTS tickets (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id    INTEGER NOT NULL,
    subject    TEXT    NOT NULL,
    priority   TEXT    NOT NULL DEFAULT 'normal',
    status     TEXT    NOT NULL DEFAULT 'open',
    created_at TEXT    NOT NULL DEFAULT (datetime('now'))
);
```

```sql
-- seed/tickets.sql
INSERT OR IGNORE INTO tickets (id, user_id, subject, priority, status) VALUES
    (1, 1, 'Card declined at checkout', 'high',   'open'),
    (2, 1, 'Export invoice as PDF',     'normal', 'closed');
```

User seeding stays in `core.py` `seed_users()` (skeleton-only — it needs
werkzeug password hashing and runs as a single writer before feature seeds). A
feature never seeds users.

## Frontend (vanilla JS, `features/<feature>.js`)

No framework — a feature is a single ES module dropped into `features/`. It
exports a `nav` descriptor and a `render()` function. `app.js` discovers it via
`features/manifest.json` (served dynamically by the Flask backend, which globs
`static_assets/features/*.js`), dynamic-imports it, reads its `nav`, and
builds the nav and a per-feature `<section>`. You build DOM into the `container`
you're handed. Reuse `.card`, `.btn`, `.alert`, `table` so it matches the shared
chrome.

The shell is a **real client router** (History API), so navigation is
**URL-driven**. The active feature is the one whose `nav.path` is a
segment-prefix of `window.location.pathname` (longest match wins). `render()` is
(re)called whenever the URL enters or changes within the feature's base path, and
receives a `route` argument.

> **Do not create or edit `features/manifest.json`** — the Flask backend serves
> it dynamically by globbing `static_assets/features/*.js`; nav metadata comes
> from your module's `nav` export. Just drop your `features/<id>.js`.

### Module contract

```js
// nav: the feature's nav descriptor (or `null` — see below). Unique id (used for
// the view id + nav key), nav label, sort slot (lower = earlier; ties broken by
// label), and an optional `path` — the feature's base URL (must start with "/").
// `path` defaults to "/" + id; a later pipeline stage may set it explicitly
// (= route_prefix). Optional `group` collapses related features into one dropdown.
export const nav = { id: "tickets", label: "Tickets", slot: 20, path: "/tickets" };

// Grouped example — every feature with group "Trips" shares ONE top-level dropdown:
// export const nav = { id: "bookings", label: "Bookings", slot: 30, group: "Trips" };

// render: required. Build this feature's DOM into `container` (an empty
// <section> owned by this feature). Gets the shared `api` helper, the logged-in
// `user`, and the current `route`. May be async.
//
//   route = {
//     path,         // full window.location.pathname, e.g. "/tickets/42"
//     subpath,      // pathname minus the base, no leading slash:
//                   //   "" at "/tickets", "42" at "/tickets/42"
//     navigate(to), // history.pushState to absolute `to` + re-render active feature
//   }
export function render(container, api, user, route) { /* ...build DOM... */ }
```

> **Sub-views MUST be URL-driven.** A list→detail (or tabs / wizard steps) MUST
> change the URL with `route.navigate('/tickets/' + id)` and branch on
> `route.subpath` — do **NOT** keep the active sub-view in in-memory state. This
> keeps the browser URL truthful + deep-linkable and makes back/forward work
> (render() is re-invoked with the new `route` on every navigate and popstate).

### Nav grouping (`nav.group`) and hidden features (`nav: null`)

The top nav lists one entry per feature. A large lab (15+ features) would turn
that into an unusable wall of links, so two optional knobs keep the bar small.
**The feature planner assigns these** — a feature author just sets whatever the
plan specifies; do not invent groupings.

- **`nav.group: "<label>"`** — features that share the same `group` string
  collapse into ONE top-level dropdown whose button label is the group string.
  Features with no `group` render as top-level anchors (the default). `app.js`
  builds the dropdown for you (a button toggling a menu of real `<a href>`
  anchors, wired to the same router): click an item → navigate + close;
  click-away / route change / back-forward closes it; the group button shows
  active while one of its features is the active route.

  ```js
  // These three collapse under a single "Trips" dropdown in the top nav.
  export const nav = { id: "itineraries", label: "Itineraries", slot: 30, group: "Trips" };
  export const nav = { id: "bookings",    label: "Bookings",    slot: 40, group: "Trips" };
  export const nav = { id: "boarding",    label: "Boarding Passes", slot: 50, group: "Trips" };
  ```

  Ordering is automatic: a group's position among the top-level items is the MIN
  `slot` of its members, and items inside the dropdown are sorted by slot then
  label. You only set `group` + `slot`; the shell does the rest.

- **`nav: null`** — a feature reached ONLY from another page (e.g. a detail view
  linked from a list, never from the top nav) exports `nav` as `null` so it gets
  no nav entry at all. It still renders via its route; it just isn't advertised
  in the bar. Use this when the plan marks a feature as not top-nav-reachable.

### Render: URL-driven list → detail with loading / empty / error states

Own the loading/empty/error UI inside `render()`. Escape any user-controlled text
with a helper before inserting it via `innerHTML` (or use `textContent`) so a
clean feature does not introduce accidental XSS. Branch on `route.subpath` to
pick list vs detail, and open a row with `route.navigate(...)` — NOT in-memory
state — so the URL (and back/forward) stays in sync.

```js
export const nav = { id: "tickets", label: "Tickets", slot: 20, path: "/tickets" };

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

// The shell re-calls render() on every navigate()/back/forward, so just dispatch
// on route.subpath — "" is the list, anything else is a detail id.
export async function render(container, api, user, route) {
  if (route.subpath === "") return renderList(container, api, route);
  return renderDetail(container, api, route.subpath);
}

async function renderList(container, api, route) {
  container.innerHTML = `
    <div class="card">
      <h2 style="margin-bottom:1rem">Tickets</h2>
      <div id="tickets-list"><p style="color:var(--muted)">Loading…</p></div>
    </div>`;
  const list = container.querySelector("#tickets-list");
  try {
    const tickets = await api.get("/tickets");
    if (!tickets.length) {
      list.innerHTML = `<p style="color:var(--muted)">No tickets yet.</p>`;
      return;
    }
    list.innerHTML = `
      <table><thead><tr><th>Subject</th><th>Priority</th><th>Status</th></tr></thead>
      <tbody>${tickets.map((t) => `
        <tr>
          <td><a href="/tickets/${t.id}" class="ticket-link" data-id="${t.id}">${escapeHtml(t.subject)}</a></td>
          <td>${escapeHtml(t.priority)}</td>
          <td>${escapeHtml(t.status)}</td>
        </tr>`).join("")}</tbody></table>`;
    // Real anchors with a real href; intercept plain left-clicks and route via
    // the History API so the URL changes to /tickets/<id> and render() re-runs.
    list.querySelectorAll(".ticket-link").forEach((a) =>
      a.addEventListener("click", (e) => {
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
        e.preventDefault();
        route.navigate("/tickets/" + a.dataset.id);
      }));
  } catch (err) {
    list.innerHTML = `<p style="color:#991b1b">${escapeHtml(err.data?.error || "Failed to load tickets")}</p>`;
  }
}

async function renderDetail(container, api, id) {
  // fetch /tickets/<id>; on a 404 show "Not found" rather than a blank panel.
}
```

The `api` helper (passed in) prefixes `/api`, so `api.get("/tickets")` hits
`/api/tickets`. It throws on non-2xx with `err.status` + `err.data`.

### Nav, routing, and the manifest are handled for you

You do **not** add nav anchors, view containers, the router, or a manifest entry.
`app.js` reads your `nav` export, builds the `<a href>` + the `<section>` it
passes to `render()`, drives the URL, and shows the matching feature. You only:
set a unique `nav.id` (+ `path`), build into `container`, and use
`route.subpath` / `route.navigate` for sub-views.

## Seed real data

Seed several plausible, domain-matched rows in `seed/<feature>.sql` — real
subjects, names, statuses, dates. No "lorem ipsum", no `Item 1 / Item 2`. The
list should look like a real product the moment the user logs in.

## Don't do this

- Don't edit `app.py` / `core.py` / `app.js` / `index.html` / `base.html` to
  register a feature — drop the fragment files and let the loaders discover them.
- Don't create or edit `features/manifest.json` — the backend serves it.
- Don't reuse a `nav.id` across features — it must be unique.
- Don't call `.close()` on the `get_db()` connection inside a route — `close_db`
  (the `teardown_appcontext` handler) owns its lifecycle.
- Don't return `{}`/`null` for a missing row; return `jsonify({"error": ...}), 404`.
- Don't insert user-controlled strings into `innerHTML` unescaped in clean
  features — use `escapeHtml` or `textContent`.
- Don't add Vite/npm/a bundler — this stack serves the files as-is.
- Don't render a list with no loading/empty/error branch; a blank `.card` reads
  as broken.
- Don't hand-roll nav — set `nav` (with `path`) in your module; `app.js` builds
  the chrome and the router.
- Don't track the active sub-view (list vs detail, current tab) in in-memory
  state — drive it from the URL via `route.navigate(...)` + `route.subpath` so
  the URL stays truthful and back/forward + deep links work.
