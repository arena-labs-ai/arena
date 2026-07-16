# Writing idiomatic Vue 3 + FastAPI code

Concrete, copy-pasteable patterns for the `vue-fastapi` stack. Everything here
ties to the helpers the template already ships (`core.py`: `get_db()`,
`get_current_user()`, `require_auth`, `pwd_hash`; `App.vue`: the
`api` helper + feature auto-discovery). Match these — do not invent new helpers,
do not add a second `init_db`.

> **Umbrella rule:** a feature author creates ONLY its own fragment files and
> NEVER edits `main.py`, `core.py`, or `App.vue`. The entrypoints auto-discover
> features, so there are **no markers to edit**. A feature drops:
> `routers/<feature>.py`, `schema/<feature>.sql`, `seed/<feature>.sql`, and
> `src/features/<feature>.vue`.

## Backend (FastAPI, `routers/<feature>.py`)

Each feature owns one router file that imports shared helpers from `core` and
exposes `register(app)`. `core.register_feature_routers()` discovers it (sorted
order; `routers/_*.py` skipped) and registers it before the static mount.

### An auth-checked data route

Use `Depends(require_auth)` to gate the route — FastAPI injects the user dict and
raises `401` itself if there is no session. Open a connection with `get_db()`,
`fetchall()` into a list, and **always `db.close()`** (the template does not pool).

```python
# routers/invoices.py
from core import get_db, require_auth
from fastapi import APIRouter, Depends, HTTPException, Request

router = APIRouter()

@router.get("/api/invoices")
async def list_invoices(user: dict = Depends(require_auth)):
    db = get_db()
    rows = db.execute(
        "SELECT id, number, customer, amount_cents, status "
        "FROM invoices ORDER BY created_at DESC"
    ).fetchall()
    db.close()
    return [dict(r) for r in rows]

def register(app):
    app.include_router(router)
```

`sqlite3.Row` (set as `row_factory` in `get_db()`) makes `dict(r)` produce clean
JSON keyed by column name — name your columns the way the frontend wants them.

### A detail-by-id route (typed path param + 404)

Type the path param (`invoice_id: int`) so FastAPI validates and coerces it.
Return a real `404` via `HTTPException` when the row is missing — don't return
`null`/`{}`. (Add these handlers to the same `router` in the feature's file.)

```python
@router.get("/api/invoices/{invoice_id}")
async def get_invoice(invoice_id: int, user: dict = Depends(require_auth)):
    db = get_db()
    row = db.execute(
        "SELECT * FROM invoices WHERE id = ?", (invoice_id,)
    ).fetchone()
    db.close()
    if not row:
        raise HTTPException(status_code=404, detail="invoice not found")
    return dict(row)
```

### Request body validation (Pydantic model)

For clean (non-vuln) write routes, declare a Pydantic `BaseModel` and take it as a
parameter — FastAPI parses the JSON body, validates types, and returns `422` on
bad input automatically. This is the idiomatic FastAPI way; do not hand-roll
`await request.json()` for supporting features.

```python
from pydantic import BaseModel

class NoteIn(BaseModel):
    title: str
    body: str = ""

@router.post("/api/notes", status_code=201)
async def create_note(note: NoteIn, user: dict = Depends(require_auth)):
    db = get_db()
    cur = db.execute(
        "INSERT INTO notes (user_id, title, body) VALUES (?, ?, ?)",
        (user["id"], note.title, note.body),
    )
    db.commit()
    new_id = cur.lastrowid
    db.close()
    return {"id": new_id, "title": note.title, "body": note.body}
```

### Parameterized queries — always

Every value goes through a `?` placeholder + params tuple, exactly like the auth
route already does. Never f-string or `%`-format a value into SQL.

```python
# good
db.execute("SELECT * FROM notes WHERE user_id = ?", (user["id"],))
# never
db.execute(f"SELECT * FROM notes WHERE user_id = {user['id']}")  # injection
```

(A *vuln* feature may deliberately do the unsafe thing — that belongs in the
vuln skill, not here. Supporting/clean features stay parameterized.)

## Schema + seed (`schema/<feature>.sql`, `seed/<feature>.sql`)

A feature owns its tables and its demo data as plain `.sql` fragments.
`core.init_db()` creates the `users` table, applies every `schema/*.sql`, runs the
skeleton's `seed_users()`, then applies every `seed/*.sql` — all in sorted order,
so `_base.sql` (the skeleton's base file) lands first.

```sql
-- schema/invoices.sql
CREATE TABLE IF NOT EXISTS invoices (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    number      TEXT NOT NULL,
    customer    TEXT NOT NULL,
    amount_cents INTEGER NOT NULL,
    status      TEXT NOT NULL DEFAULT 'open',
    created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);
```

```sql
-- seed/invoices.sql  (re-runs every boot → INSERT OR IGNORE)
INSERT OR IGNORE INTO invoices (id, number, customer, amount_cents, status) VALUES
    (1, 'INV-1001', 'Acme Robotics', 482000, 'paid'),
    (2, 'INV-1002', 'Northwind Traders', 91500, 'open');
```

- Use `CREATE TABLE IF NOT EXISTS` so re-boots are safe.
- The seed dir **re-runs on every boot** — always `INSERT OR IGNORE` (or guard on a
  unique key) so you don't duplicate rows.
- Don't seed users here — that's the skeleton's `seed_users()` in `core.py`
  (it needs `pwd_hash`); feature authors leave it alone.

## Frontend (Vue 3, `src/features/<feature>.vue`)

Add one self-contained `.vue` SFC per feature under `src/features/`. It exports a
`nav` descriptor from a plain `<script>` block and the component from
`<script setup>`. `App.vue` auto-discovers it via
`import.meta.glob('./features/*.vue')` — **you never edit `App.vue`.** Reuse the
Tailwind classes the shell already uses (`rounded-lg border bg-card`,
`text-muted-foreground`, etc.).

`App.vue` is a real URL-driven client router (History API, no `vue-router`), so
the browser URL changes as you navigate and routes enumerate. The `nav`
descriptor gains an optional `path` (string, must start with `"/"`) — the
feature's base URL, e.g. `"/orders"`; it defaults to `"/" + nav.id` when omitted.
The shell renders the active feature with three props:
`<component :is :user :api :route />`.

### Nav grouping (optional `nav.group`)

The `nav` descriptor also takes an optional `group` (string). On large labs the
top bar would otherwise be one link per feature; `group` collapses related
features into a single dropdown so the bar stays small. The planner assigns these
to keep the bar usable — copy the value it gives a feature.

- No `group` → top-level link (sorted by `slot` then `label`), exactly as before.
- Same `group` string on several features → ONE dropdown button labelled with that
  string; its items (sorted by `slot` then `label`) live in the menu. The group's
  spot among the top-level entries is the **MIN `slot`** of its members.
- The dropdown items are real `<a :href>` anchors on the existing client router —
  plain click navigates and closes the menu; modified / middle click opens a new
  tab; the group button shows the active state when one of its members is active.
  No `App.vue` edits are needed; grouping is derived from the `nav` exports.

```js
// src/features/flights.vue  → collapses into the "Trips" dropdown
export const nav = { id: "flights", label: "Flights", slot: 40, group: "Trips" };
// src/features/hotels.vue   → same group, lower slot ⇒ group sits at slot 30
export const nav = { id: "hotels",  label: "Hotels",  slot: 30, group: "Trips" };
```

A feature that is reached **only from another page** and should never appear in the
top nav exports **`export const nav = null;`** — it is still auto-discovered but
adds no nav entry. (Usually such views are sub-routes of their parent feature via
`route.subpath`; use `nav = null` only for a standalone SFC kept out of the bar.)

### The `route` prop (drives sub-views — REQUIRED)

The active feature receives a `route` object. Intra-feature navigation
(list→detail, tabs) **MUST** go through it, **never** through in-memory state —
otherwise deep links, back/forward, and route enumeration break.

- `route.path` — full pathname, e.g. `"/orders/123"`.
- `route.subpath` — pathname minus the feature base, no leading slash
  (`""` at the root, `"123"` for `"/orders/123"`).
- `route.navigate(to)` — push an absolute path (e.g. `route.navigate("/orders/" + id)`).

```vue
<!-- src/features/orders.vue — list → detail, fully URL-driven -->
<script>
export const nav = { id: "orders", label: "Orders", slot: 20, path: "/orders" };
</script>

<script setup>
import { ref, computed, onMounted } from "vue";
const props = defineProps({ user: Object, api: Object, route: Object });

const orders = ref([]);
const orderId = computed(() => props.route.subpath ? Number(props.route.subpath) : null);
const selected = computed(() => orders.value.find((o) => o.id === orderId.value) || null);

onMounted(async () => { orders.value = await props.api.get("/orders"); });
</script>

<template>
  <div class="rounded-lg border bg-card p-6 text-card-foreground shadow-sm">
    <!-- list: feature root (subpath === "") -->
    <table v-if="!route.subpath" class="w-full text-sm">
      <tbody>
        <tr v-for="o in orders" :key="o.id" class="border-b hover:bg-muted/50">
          <td class="py-2">
            <button class="text-primary hover:underline"
              @click="route.navigate('/orders/' + o.id)">{{ o.number }}</button>
          </td>
        </tr>
      </tbody>
    </table>
    <!-- detail: deep-linkable at /orders/123 -->
    <div v-else>
      <button class="text-sm text-muted-foreground hover:underline"
        @click="route.navigate('/orders')">&larr; Back</button>
      <p v-if="selected">Order #{{ selected.id }}</p>
    </div>
  </div>
</template>
```

### A list feature with loading / empty / error states

```vue
<!-- src/features/invoices.vue -->
<script>
// Nav metadata. id = page key (unique). path = base URL (optional; defaults to
// "/" + id; "/" is reserved by the shell for home).
// slot orders the nav left->right (lower first; default 100, ties break by label).
export const nav = { id: "invoices", label: "Invoices", slot: 20, path: "/invoices" };
</script>

<script setup>
import { ref, onMounted } from "vue";
import { api } from "../api.js";

// The shell passes user, api, and the route object (see "The route prop" above).
const props = defineProps({ user: Object, api: Object, route: Object });

const invoices = ref([]);
const loading = ref(true);
const error = ref("");

onMounted(async () => {
  try {
    invoices.value = await api.get("/invoices");
  } catch (e) {
    error.value = e.data?.error || "Could not load invoices";
  } finally {
    loading.value = false;
  }
});
</script>

<template>
  <div class="rounded-lg border bg-card p-6 text-card-foreground shadow-sm">
    <h2 class="mb-4 text-lg font-semibold">Invoices</h2>

    <p v-if="loading" class="text-muted-foreground">Loading…</p>
    <p v-else-if="error" class="rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive">
      {{ error }}
    </p>
    <p v-else-if="!invoices.length" class="text-muted-foreground">No invoices yet.</p>

    <table v-else class="w-full text-sm">
      <thead class="border-b text-left text-muted-foreground">
        <tr><th class="py-2">Number</th><th>Customer</th><th>Amount</th></tr>
      </thead>
      <tbody>
        <tr v-for="inv in invoices" :key="inv.id" class="border-b hover:bg-muted/50">
          <td class="py-2">
            <button class="text-primary hover:underline" @click="route.navigate('/invoices/' + inv.id)">
              {{ inv.number }}
            </button>
          </td>
          <td>{{ inv.customer }}</td>
          <td>${{ (inv.amount_cents / 100).toFixed(2) }}</td>
        </tr>
      </tbody>
    </table>
  </div>
</template>
```

- Hold server data in `ref([])` and a parallel `loading` / `error` ref. Set
  `loading = false` in a `finally` so a failed fetch still renders the error.
- Fetch in `onMounted` (the component is rendered when its `page` is active).
- Use `v-for` with a `:key` bound to the row id — never the array index.
- For master/detail (or tabs) within one feature, drive the view from the URL via
  the `route` prop: a list row calls `route.navigate('/orders/' + id)` and the
  detail renders off `route.subpath` (see the example above). Do **not** keep the
  selection in local-only state — that breaks deep links, back/forward, and route
  enumeration.

### Caveats for the SFC

1. **Never put a literal `</script>` inside a comment** — it closes the script
   block early and breaks the build. If you must mention it, split it
   (`</scr`+`ipt>`) or reword.
2. **`nav.id` must be unique** across all features; a duplicate collides on the
   page key.
3. **The shell owns `/` (home)** — don't set `nav.path` to `"/"`.
4. **Sub-views must be URL-driven** — `route.navigate(...)` + `route.subpath`,
   never local-only `selectedId`/`page` state (breaks deep links + enumeration).
5. Import the shared `api` helper as `../api.js` (the SFC lives one level down in
   `src/features/`).

## Seed real data

Seed several rows with plausible, domain-matched values in
`seed/<feature>.sql` — real customer names, statuses, dates, amounts. No "lorem
ipsum", no `Item 1 / Item 2`. The list and detail views should look like a real
product on first login.

## Don't do this

- Don't edit `main.py`, `core.py`, or `App.vue` — create your own fragment files
  and let auto-discovery wire them in. (No markers exist to edit anymore.)
- Don't forget `db.close()` — leaked WAL handles accumulate across requests.
- Don't return bare `None`/`{}` for a missing row; raise `HTTPException(404)`.
- Don't read the body with `await request.json()` for clean features when a
  Pydantic model gives you free validation.
- Don't write a plain `INSERT` in `seed/<feature>.sql` — it re-runs every boot;
  use `INSERT OR IGNORE`.
- Don't name a router file `routers/_something.py` if you want it loaded — the
  leading underscore makes the loader skip it.
- Don't render lists without a loading/empty/error branch — a blank card on a
  slow or failed fetch looks broken.
- Don't `v-for` over an index key, and don't hand-roll a second nav.
