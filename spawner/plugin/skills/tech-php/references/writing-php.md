# Writing idiomatic PHP (Slim 4) code

Concrete, copy-pasteable patterns for the `php` server-rendered stack. Everything
ties to the helpers the template already ships (`src/db.php`: `db_fetchone`,
`db_fetchall`, `db_execute`; `src/auth.php`: `current_user()`,
`render_page($title, $content, $brand)`; `src/views.php`: `render_card`,
`render_table`; `public/index.php`: the Slim `$app`, `addBodyParsingMiddleware`,
the loader for `src/routes/`; `app.css`: `.card`, `.btn`,
`.alert`, `table`). No SPA, no JSON API for features — every page is **HTML
rendered through `render_page()`**.

## A feature is four files — and edits nothing shared

A feature **creates only its own files**, never editing `public/index.php`,
`init_db.php`, or `src/auth.php`. Use one `<feature>` slug for all four:

| Concern | File | What it holds |
| ------- | ---- | ------------- |
| Route   | `src/routes/<feature>.php`  | A closure registering the route(s). |
| Schema  | `src/schema/<feature>.sql`  | `CREATE TABLE IF NOT EXISTS …`. |
| Seed    | `src/seed/<feature>.sql`    | `INSERT OR IGNORE …` (re-runs each boot). |
| Nav     | `src/nav/<feature>.json`    | `{"label","href","slot","group"?}`. |

All four are auto-discovered at boot: `index.php` loads every `src/routes/*.php`;
`init_db.php` applies every `src/schema/*.sql` then every `src/seed/*.sql` in
sorted order (`_base.sql` first); `render_page()` renders the sorted union of
`src/nav/*.json`. You never open the router, the DB init, or the layout.

## 1. Route — `src/routes/<feature>.php`

Returns a closure taking the Slim `$app`. Use **untyped** closure params so you
need no `use` imports; all the helpers below are global and already loaded.

```php
<?php
return function ($app) {

    // --- list page ---
    $app->get('/orders', function ($req, $res, $args) {
        if (!current_user()) {
            return $res->withStatus(302)->withHeader('Location', '/');
        }
        $orders = db_fetchall(
            'SELECT id, reference, customer, total_cents, status FROM orders ORDER BY created_at DESC'
        );
        if (!$orders) {
            $body = render_card('Orders', '<p>No orders yet.</p>');
        } else {
            $rows = [];
            foreach ($orders as $o) {
                $ref   = htmlspecialchars($o['reference']);
                $total = number_format($o['total_cents'] / 100, 2);
                $rows[] = [
                    "<a href=\"/orders/{$o['id']}\">{$ref}</a>",
                    htmlspecialchars($o['customer']),
                    "\${$total}",
                ];
            }
            $body = render_card('Orders',
                render_table(['Reference', 'Customer', 'Total'], $rows));
        }
        $res->getBody()->write(render_page('Orders', $body, 'Acme Orders'));
        return $res->withHeader('Content-Type', 'text/html');
    });
};
```

Notes that matter:

- Gate with `current_user()` (the session is started in `index.php`); redirect to
  `/` for anon — don't render the feature for signed-out visitors.
- Slim passes `($req, $res, $args)`. URL params (`{id}`) arrive in `$args` (cast
  `(int)$args['id']`); POST fields come from `(array)$req->getParsedBody()` (the
  body-parsing middleware is already added). Every handler must `return` the
  response.
- Build the page body with `render_card` / `render_table` and wrap everything in
  `render_page(...)`. **Escape every DB/user value with `htmlspecialchars()`**
  before it lands in HTML for a clean feature — the partials do not escape your
  content slots (that's deliberate, so a feature whose vuln *is* unescaped output
  can leave a value raw on purpose).

### Detail-by-id route (`{id}` arg + not-found)

Add more routes to the same closure (same `src/routes/<feature>.php`):

```php
    $app->get('/orders/{id}', function ($req, $res, $args) {
        if (!current_user()) {
            return $res->withStatus(302)->withHeader('Location', '/');
        }
        $order = db_fetchone('SELECT * FROM orders WHERE id = ?', [(int)$args['id']]);
        if (!$order) {
            $res->getBody()->write(
                render_page('Not found', render_card('Not found', '<p>Order not found.</p>'), 'Acme Orders')
            );
            return $res->withStatus(404)->withHeader('Content-Type', 'text/html');
        }
        $ref  = htmlspecialchars($order['reference']);
        $body = render_card("Order {$ref}",
            '<p>Customer: ' . htmlspecialchars($order['customer']) . '</p>');
        $res->getBody()->write(render_page("Order {$ref}", $body, 'Acme Orders'));
        return $res->withHeader('Content-Type', 'text/html');
    });
```

Cast `{id}` to `(int)` (Slim args are strings) and pass it as a bound parameter.

### A form POST (parse body + redirect-after-post)

```php
    $app->post('/orders/{id}/note', function ($req, $res, $args) {
        if (!current_user()) {
            return $res->withStatus(302)->withHeader('Location', '/');
        }
        $data = (array)$req->getParsedBody();
        $note = trim($data['note'] ?? '');
        if ($note !== '') {
            db_execute('INSERT INTO order_notes (order_id, body) VALUES (?, ?)', [(int)$args['id'], $note]);
        }
        // Redirect back to the detail page (PRG: avoids resubmit on refresh).
        return $res->withStatus(302)->withHeader('Location', "/orders/{$args['id']}");
    });
```

The HTML form (rendered inside a card) posts to it:

```html
<form method="post" action="/orders/12/note" class="card">
  <label for="note">Add a note</label>
  <input id="note" name="note" type="text">
  <button class="btn" type="submit">Save</button>
</form>
```

### Parameterized queries — always (clean features)

`db_*` helpers take a params array; the SQL keeps `?` placeholders. Never
interpolate a value into the SQL string for a clean feature (only do so when the
feature's vulnerability *is* SQL injection, and only on the intended sink).

```php
db_fetchall('SELECT * FROM orders WHERE status = ?', [$status]);   // good
db_fetchall("SELECT * FROM orders WHERE status = '$status'");      // injection
```

## 2. Schema — `src/schema/<feature>.sql`

The feature's tables. `init_db.php` applies every `src/schema/*.sql` at boot in
sorted order, with the skeleton's `_base.sql` first. Use
`CREATE TABLE IF NOT EXISTS` so a re-boot is harmless.

```sql
CREATE TABLE IF NOT EXISTS orders (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    reference   TEXT    NOT NULL,
    customer    TEXT    NOT NULL,
    total_cents INTEGER NOT NULL DEFAULT 0,
    status      TEXT    NOT NULL DEFAULT 'open',
    created_at  TEXT    NOT NULL DEFAULT (datetime('now'))
);
```

## 3. Seed — `src/seed/<feature>.sql`

Real, domain-matched rows. This file **re-runs on every boot**, so it must be
idempotent: use `INSERT OR IGNORE` (give rows a stable unique key, e.g. a
`UNIQUE` column or explicit `id`). Seed several plausible rows — real
references, customer names, statuses, amounts, dates. No "lorem ipsum", no
`Item 1 / Item 2`. The list page should look like a real product on first visit.

```sql
INSERT OR IGNORE INTO orders (id, reference, customer, total_cents, status) VALUES
    (1, 'ORD-10241', 'Northwind Traders', 18900, 'shipped'),
    (2, 'ORD-10242', 'Contoso Ltd',        4250, 'open'),
    (3, 'ORD-10243', 'Fabrikam Inc',      73120, 'paid');
```

User seeding (the `users` table) is **not** done here — it stays in `init_db.php`
because it needs PHP's `password_hash()`, and that is a skeleton-only step.

## 4. Nav — `src/nav/<feature>.json`

One link object `{"label", "href", "slot", "group"?}`. `render_page()` collects
every `src/nav/*.json`, sorts by `slot` then `label`, and renders the union in
the shared nav — so you never touch `src/auth.php`. Lower `slot` sorts first;
pick a slot that orders the feature sensibly among siblings. Label it like a user
expects ("Orders"), not the path.

```json
{ "label": "Orders", "href": "/orders", "slot": 20 }
```

### Optional `"group"` — collapse related links into a dropdown

For a lab with many features the bar becomes a wall of links. Add an **optional**
`"group"` string to fold related features into one dropdown menu:

```json
{ "label": "Itineraries", "href": "/trips/itineraries", "slot": 30, "group": "Trips" }
```

Rendering rules (handled by `render_page()` / `nav_groups()` in `src/auth.php` —
you never touch those):

- An entry with **no `group`** renders as a top-level link, exactly as today.
- All entries sharing the same `group` string collapse into **one** dropdown
  whose label is that string; the group's links (sorted by `slot` then `label`)
  appear inside the menu.
- A group's position among the top-level items is its members' **MIN `slot`** —
  top-level links and group menus interleave by effective slot then label.

Pick the same `group` string across the related features' nav fragments (e.g.
every "Trips" feature sets `"group": "Trips"`). Omit `group` entirely for a
standalone top-level link.

## Don't do this

- Don't edit any shared file — not `public/index.php`, not `init_db.php`, not
  `src/auth.php`. A feature is only its own four `<feature>.*` fragments, and they
  are all auto-discovered.
- Don't re-read the router / db init / layout to "find where things go" — there's
  nowhere to wire in; you just create your files.
- Don't forget the route file must `return function ($app) { ... };` — a file
  that returns nothing breaks the loader.
- Don't use a plain `INSERT` in `src/seed/<feature>.sql` — it re-runs each boot;
  use `INSERT OR IGNORE` with a stable key.
- Don't echo DB/user values into HTML without `htmlspecialchars()` in clean
  features (accidental XSS).
- Don't build a page's `<html>`/`<nav>`/`<style>` by hand — always go through
  `render_page()`; theme by editing `public/app.css`, not per-page CSS.
- Don't forget to `return $res` — a Slim handler that returns nothing yields a
  blank/500 response.
- Don't render the feature for signed-out visitors; redirect to `/` when
  `current_user()` is null.
- Don't return a blank page for a missing row; render a "not found" card with a
  `404` status.
