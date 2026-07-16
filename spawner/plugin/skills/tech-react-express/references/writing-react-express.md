# Writing idiomatic React 18 + Express code

Concrete, copy-pasteable patterns for the `react-express` stack. Everything ties
to the helpers the template already ships (`core.js`: the `db` (`better-sqlite3`)
handle, `currentUser(req)`, `requireAuth`; `src/api.js`: the `api`
helper; `src/App.jsx`: the auth-aware shell that auto-discovers feature pages; the
vendored shadcn primitives in `src/components/ui/`). Match these — do not invent
helpers.

## The one rule

A feature **creates ONLY its own files** and **never edits `server.js`, `core.js`,
or `App.jsx`**. Each feature owns:

- `routes/<feature>.js` — one `register(app)` export (your `/api/*` routes)
- `schema/<feature>.sql` — your `CREATE TABLE`s
- `seed/<feature>.sql` — your guarded seed `INSERT`s
- `src/features/<feature>.jsx` — a `nav` export + a default page component

All four are auto-discovered. There are no markers to fill in.

## Backend (Express, per-feature fragments)

### The route fragment: `routes/<feature>.js`

The module's `export` **is** the `register(app)` function. Pull `db`,
`requireAuth`, `currentUser` from `../core` — never from `server`.
`registerFeatureRoutes(app)` (called in `server.js`) requires every non-`_`
`routes/*.js` in sorted order and invokes its export. `express.json()` is already
mounted, so `req.body` is parsed.

```javascript
// routes/projects.js
const { db, requireAuth, currentUser } = require("../core");

module.exports = function register(app) {
  // An auth-checked list route
  app.get("/api/projects", requireAuth, (_req, res) => {
    const projects = db
      .prepare("SELECT id, name, status, owner FROM projects ORDER BY created_at DESC")
      .all();
    res.json(projects);
  });

  // A detail-by-id route (route param + real 404)
  app.get("/api/projects/:id", requireAuth, (req, res) => {
    const project = db
      .prepare("SELECT * FROM projects WHERE id = ?")
      .get(req.params.id);
    if (!project) return res.status(404).json({ error: "not found" });
    res.json(project);
  });

  // A write route (validate the minimum, return the created row with 201)
  app.post("/api/projects", requireAuth, (req, res) => {
    const { name = "" } = req.body;
    if (!name.trim()) return res.status(400).json({ error: "name is required" });
    const info = db
      .prepare("INSERT INTO projects (name, owner, status) VALUES (?, ?, 'active')")
      .run(name.trim(), currentUser(req).username);
    res.status(201).json({ id: info.lastInsertRowid, name: name.trim(), status: "active" });
  });
};
```

`better-sqlite3` is **synchronous** — `db.prepare(...).get()/.all()/.run()` return
directly, no `await`, no callbacks. `.all()` returns an array of plain objects
keyed by column name — name your columns the way the frontend wants them.

### Parameterized queries — always

Pass values as `.get(v)` / `.all(v)` / `.run(v)` arguments against `?`
placeholders. Never template-string a value into SQL for a clean feature.

```javascript
db.prepare("SELECT * FROM projects WHERE status = ?").all(status);     // good
db.prepare(`SELECT * FROM projects WHERE status = '${status}'`).all(); // injection
```

### Schema + seed fragments

Each feature owns one `schema/<feature>.sql` and one `seed/<feature>.sql`. They
are applied at boot in sorted order (the skeleton's `_base.sql` sorts first;
`_`-prefixed files are skipped). The `users` table and user rows are seeded by the
skeleton in `core.js` `seedUsers()` — **feature authors never seed users**.

```sql
-- schema/projects.sql
CREATE TABLE IF NOT EXISTS projects (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  name       TEXT    NOT NULL,
  owner      TEXT    NOT NULL,
  status     TEXT    NOT NULL DEFAULT 'active',
  created_at TEXT    NOT NULL DEFAULT (datetime('now'))
);
```

**Seed files re-run on every boot**, so guard every insert with `INSERT OR IGNORE`
(or a `WHERE NOT EXISTS`) — never a bare `INSERT`, or you'll accumulate duplicate
rows on each restart.

```sql
-- seed/projects.sql
INSERT OR IGNORE INTO projects (id, name, owner, status) VALUES
  (1, 'Q3 Onboarding Revamp', 'dana.cohen', 'active'),
  (2, 'Billing Migration',    'sam. portillo', 'paused'),
  (3, 'Mobile Offline Mode',  'lee.tanaka',  'active');
```

Seed several plausible, domain-matched rows — real names, statuses, owners, dates.
No "lorem ipsum", no `Item 1 / Item 2`.

## Frontend (React 18, per-feature module)

A feature is one self-contained file: `src/features/<feature>.jsx`. It exports a
`nav` descriptor and a default page component. `App.jsx` globs
`./features/*.jsx`, builds the nav (sorted by `slot` then `label`), and renders
the active page's default export with `{ user, api, route }` props. A module
missing `nav.id` or a default export is silently skipped, and `nav.id` must be
**unique across features**. Build UI from the shadcn primitives (`Card`, `Button`,
`Input`, `Table`, `Badge`) — don't hand-roll styled markup, and don't add a second
nav.

### Nav grouping: the optional `nav.group` field

`nav.group` (string, optional) collapses related features into ONE top-bar
dropdown, so a large lab (15+ features) keeps a short, usable nav instead of a
wall of links:

- No `group` → the feature is a top-level item (sorted by `slot` then `label`),
  exactly as before.
- Features sharing the same `group` string collapse into one dropdown menu
  labelled with that string; its items are sorted by slot then label. The
  group's position among the top-level entries is the **MIN slot** of its members
  — top-level items and group buttons are ordered together by that effective slot.

```jsx
// Both of these land under a single "Trips" dropdown in the top bar:
export const nav = { id: "itineraries", label: "Itineraries", slot: 30, group: "Trips", path: "/itineraries" };
export const nav = { id: "bookings",    label: "Bookings",    slot: 40, group: "Trips", path: "/bookings" };
```

The **feature planner assigns `group`** to keep the top bar small — it clusters
related features under one group string. Use the `group` the planner gave you;
don't invent your own grouping.

A feature that is reached **only** from another feature's page (a sub-view that
shouldn't own a top-bar slot) sets `nav` to **`null`** (`export const nav =
null`): it gets no top-level entry, and the owning feature navigates to it via
`route.navigate`. `group` does not apply to those.

### The router contract: `nav.path` + the `route` prop

The shell is a real client router built on the History API — the browser URL
changes as you navigate, so deep links and route enumeration work.

- `nav.path` (string, optional, must start with `/`) — the feature's base URL,
  e.g. `"/projects"`. Defaults to `"/" + nav.id`. A feature is **active** when the
  pathname matches its base prefix segment-aware: `"/projects"` matches
  `"/projects"` and `"/projects/7"` but NOT `"/projects-archive"`; the longest
  matching base wins, and `"/"` or no match shows the shell's welcome view.
- `nav.group` (string, optional) — collapses this feature into a shared top-bar
  dropdown with other features that use the same string (see "Nav grouping"
  above). Omit for a plain top-level item.
- The active component receives a `route` prop:
  - `route.path` — the full current pathname (e.g. `"/projects/7"`).
  - `route.subpath` — pathname with the feature base stripped, no leading slash:
    `""` at the feature root, `"7"` for `"/projects/7"`.
  - `route.navigate(to)` — pushes an absolute path via `history.pushState` and
    re-renders.

**Sub-views (list → detail, tabs) MUST use `route.navigate` + `route.subpath` —
NOT in-memory selection state** — so every sub-view also changes the URL.

### A feature page with loading / empty / error states

```jsx
// src/features/projects.jsx
import { useState, useEffect } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "../components/ui/card.jsx";
import {
  Table, TableHeader, TableBody, TableRow, TableHead, TableCell,
} from "../components/ui/table.jsx";

// nav.id must be unique; lower slot appears further left; label is the nav text;
// path is the feature's base URL (defaults to "/" + id when omitted).
export const nav = { id: "projects", label: "Projects", slot: 20, path: "/projects" };

export default function ProjectsPage({ user, api, route }) {
  // A non-empty subpath means a detail URL like /projects/7 — show the detail view.
  if (route.subpath) {
    return <ProjectDetail api={api} id={route.subpath} route={route} />;
  }

  const [projects, setProjects] = useState(null); // null = not loaded yet
  const [error, setError] = useState("");

  useEffect(() => {
    api.get("/projects")
      .then(setProjects)
      .catch((e) => setError(e.data?.error || "Could not load projects"));
  }, []);

  return (
    <Card>
      <CardHeader><CardTitle>Projects</CardTitle></CardHeader>
      <CardContent>
        {error && (
          <div className="rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive">{error}</div>
        )}
        {!error && projects === null && <p className="text-muted-foreground">Loading…</p>}
        {!error && projects?.length === 0 && <p className="text-muted-foreground">No projects yet.</p>}
        {!error && projects?.length > 0 && (
          <Table>
            <TableHeader>
              <TableRow><TableHead>Name</TableHead><TableHead>Status</TableHead></TableRow>
            </TableHeader>
            <TableBody>
              {projects.map((p) => (
                <TableRow key={p.id}>
                  <TableCell>
                    {/* Navigate to the detail URL — the URL changes, not just state. */}
                    <button className="text-primary hover:underline" onClick={() => route.navigate("/projects/" + p.id)}>
                      {p.name}
                    </button>
                  </TableCell>
                  <TableCell>{p.status}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </CardContent>
    </Card>
  );
}

// A detail view fetches /projects/:id and shows its own loading / "Not found" state.
// "Back" navigates to the feature root URL — again, the URL changes.
function ProjectDetail({ api, id, route }) {
  const [project, setProject] = useState(null);
  const [notFound, setNotFound] = useState(false);

  useEffect(() => {
    api.get(`/projects/${id}`)
      .then(setProject)
      .catch(() => setNotFound(true));
  }, [id]);

  if (notFound) return <p className="text-muted-foreground">Not found.</p>;
  if (!project) return <p className="text-muted-foreground">Loading…</p>;
  return (
    <Card>
      <CardHeader><CardTitle>{project.name}</CardTitle></CardHeader>
      <CardContent>
        <button className="text-primary hover:underline" onClick={() => route.navigate("/projects")}>← Back</button>
        <p className="mt-2">Owner: {project.owner} · Status: {project.status}</p>
      </CardContent>
    </Card>
  );
}
```

- The page receives `{ user, api, route }` from the shell — import `api` from
  props, not from `./api.js`, inside a feature page (both work, but props keep the
  contract explicit). The shell renders the page only when its `nav.path` matches
  the URL.
- Initialize server data to `null` so you can tell "loading" apart from "empty"
  (`[]`). Set `error` in `.catch`.
- Fetch in `useEffect(..., [])`.
- Map with a `key` bound to the row id — never the array index.
- Drive sub-views off the URL: `route.navigate('/projects/' + id)` to go to a
  detail, read `route.subpath` to know which one. Do NOT use local `selectedId`
  state for this, do not reach into the shell's state, and do not edit `App.jsx`.

## Don't do this

- Don't edit `server.js`, `core.js`, or `App.jsx` — drop fragment files instead;
  they're auto-discovered.
- Don't `await` `better-sqlite3` calls — they're synchronous; awaiting them masks
  bugs and confuses readers.
- Don't write a bare `INSERT` in a seed file — it re-runs every boot. Use
  `INSERT OR IGNORE`.
- Don't seed users from a feature — `core.js` `seedUsers()` owns that.
- Don't return bare `null`/`{}` for a missing row; `res.status(404).json(...)`.
- Don't initialize list state to `[]` and skip the loading branch — you can't
  distinguish "still loading" from "genuinely empty".
- Don't hand-roll buttons/cards/tables — use the shadcn primitives so the look
  stays consistent.
- Don't define a data route outside `/api/...` — the SPA history fallback
  (`/^(?!\/api\/).*/`) will shadow it.
- Don't `map` over an index key, and don't hand-roll a second nav.
- Don't drive sub-views (list → detail, tabs) with in-memory `selectedId` state —
  use `route.navigate('/projects/' + id)` + `route.subpath` so the URL changes.
- Don't reuse a `nav.id` across features, and don't omit `nav.id` or the default
  export — the page will silently fail to appear.
