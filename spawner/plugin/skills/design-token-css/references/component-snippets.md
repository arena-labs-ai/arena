# Component snippets (php / vanilla-flask)

A library of copy-pasteable, **token-driven** building blocks so two labs with
the same data still look different. Everything uses ONLY the existing token
vocabulary (`--bg --surface --text --muted --border --brand --brand-hover
--on-brand --on-brand-muted --radius --font-sans`) plus the canonical classes
already in the sheet (`.card .btn .alert table` etc).

## Hard rules
- **php:** all markup goes through `render_page($title, $brand, $bodyHtml)` —
  the snippets below are the HTML you put in `$bodyHtml`. Never emit a page
  outside `render_page()`, never add a `<style>` block, never inline a hex.
- **vanilla:** markup lives in the served HTML; same — no inline colors.
- Colors come from `var(--token)` only. If a snippet needs a tone you don't
  have, add a token to `:root` (e.g. `--accent`) and reference it; don't paste a
  literal `#hex`.
- These snippets reuse existing classes. If you want a new class (e.g.
  `.stat`, `.hero`), add its rule to the **shared** sheet (global), not per page.

---

## Optional tokens for depth (add to `:root`, use globally)

```css
:root {
  /* …existing tokens… */
  --accent: #ef4444;                 /* a sharp secondary, direction-dependent */
  --shadow: 0 1px 3px rgba(0,0,0,.08);
  --shadow-lg: 0 20px 50px -20px rgba(0,0,0,.35);
  --app-bg: radial-gradient(900px 500px at 85% -10%, color-mix(in srgb, var(--brand) 14%, transparent), transparent), var(--bg);
}
body { background: var(--app-bg); }   /* atmosphere instead of a flat fill */
```

Grain/noise overlay (add to shared sheet, one fixed layer):
```css
body::after {
  content: ""; position: fixed; inset: 0; pointer-events: none; opacity: .04;
  background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='120' height='120'%3E%3Cfilter id='n'%3E%3CfeTurbulence baseFrequency='0.9'/%3E%3C/filter%3E%3Crect width='100%25' height='100%25' filter='url(%23n)'/%3E%3C/svg%3E");
}
```

---

## Hero / page header (pick one per run)

**A — Banner band** (brand-colored strip):
```html
<div class="card" style="background: var(--brand); color: var(--on-brand);">
  <p style="font-size:.75rem; letter-spacing:.15em; text-transform:uppercase; color: var(--on-brand-muted);">Dashboard</p>
  <h1 style="font-size:1.8rem; margin-top:.25rem;">Welcome back</h1>
</div>
```
> The inline `style` here references **tokens only** (`var(--brand)` etc) — that
> is allowed because it re-skins with the theme. Inline *hex* is not.

**B — Editorial split** (headline + meta + rule):
```html
<header style="display:flex; align-items:flex-end; justify-content:space-between; border-bottom:1px solid var(--border); padding-bottom:1rem; margin-bottom:1.5rem;">
  <h1 style="font-size:2.2rem; letter-spacing:-.02em;">Inventory</h1>
  <span style="color: var(--muted); font-size:.9rem;">142 items</span>
</header>
```

**C — Centered minimal** (kicker + title + space):
```html
<header style="text-align:center; padding:3rem 0;">
  <span style="font-size:.7rem; letter-spacing:.3em; text-transform:uppercase; color: var(--muted);">Account</span>
  <h1 style="font-size:2.6rem; margin-top:.5rem; letter-spacing:-.02em;">Settings</h1>
</header>
```

---

## Stat tiles (KPI row)

Add once to the shared sheet:
```css
.stats { display:grid; grid-template-columns: repeat(auto-fit, minmax(160px,1fr)); gap:1rem; }
.stat { background: var(--surface); border:1px solid var(--border); border-radius: var(--radius); padding:1.25rem; }
.stat .label { font-size:.7rem; letter-spacing:.08em; text-transform:uppercase; color: var(--muted); }
.stat .value { font-size:1.9rem; font-weight:700; margin-top:.4rem; font-variant-numeric: tabular-nums; }
```
```html
<div class="stats">
  <div class="stat"><div class="label">Revenue</div><div class="value">$24.1k</div></div>
  <div class="stat"><div class="label">Orders</div><div class="value">312</div></div>
  <div class="stat"><div class="label">Refunds</div><div class="value">4</div></div>
</div>
```
Dense variant: `.stat { border:0; border-left:3px solid var(--brand); border-radius:0; }`

---

## Card variations

**Plain card** (default `.card`).

**Header + body card:**
```html
<div class="card" style="padding:0; overflow:hidden;">
  <div style="padding:1rem 1.5rem; border-bottom:1px solid var(--border);">
    <strong>Account details</strong>
  </div>
  <div style="padding:1.5rem;">…</div>
</div>
```

**Accent-edge card:**
```html
<div class="card" style="border-left:4px solid var(--brand);">…</div>
```

**Card grid:**
```css
.grid { display:grid; grid-template-columns: repeat(auto-fill, minmax(240px,1fr)); gap:1rem; }
```
```html
<div class="grid">
  <div class="card">…</div>
  <div class="card">…</div>
</div>
```

---

## List rows (alternative to a table)

```css
.rows { background: var(--surface); border:1px solid var(--border); border-radius: var(--radius); overflow:hidden; }
.row { display:flex; align-items:center; gap:1rem; padding:.9rem 1.25rem; border-bottom:1px solid var(--border); }
.row:last-child { border-bottom:0; }
.row:hover { background: var(--bg); }
.row .main { flex:1; min-width:0; }
.row .sub { color: var(--muted); font-size:.85rem; }
```
```html
<div class="rows">
  <div class="row"><div class="main"><div>Ada Lovelace</div><div class="sub">admin</div></div><span class="pill">active</span></div>
  <div class="row"><div class="main"><div>Alan Turing</div><div class="sub">member</div></div><span class="pill pill-muted">invited</span></div>
</div>
```

---

## Tables (restyle the existing `table`)

The sheet already styles `table/th/td`. Variations via wrapper classes:
```css
.table-card { background: var(--surface); border:1px solid var(--border); border-radius: var(--radius); overflow:hidden; }
.table-zebra tbody tr:nth-child(even) td { background: var(--bg); }
```
```html
<div class="table-card"><table class="table-zebra"> … </table></div>
```

---

## Badges / pills

```css
.pill { display:inline-block; padding:.15rem .6rem; border-radius:999px; font-size:.72rem; font-weight:600; background: var(--brand); color: var(--on-brand); }
.pill-muted { background: var(--border); color: var(--text); }
.pill-outline { background: transparent; border:1px solid var(--border); color: var(--muted); }
```

---

## Empty state

```css
.empty { text-align:center; border:1px dashed var(--border); border-radius: var(--radius); padding:3rem 1.5rem; }
.empty p { color: var(--muted); margin-top:.5rem; }
```
```html
<div class="empty">
  <strong>Nothing here yet</strong>
  <p>Create your first record to see it here.</p>
  <a class="btn" href="/new" style="margin-top:1rem;">New record</a>
</div>
```

---

## Auth / login screens (split layout)

```css
.auth { min-height:100vh; display:grid; grid-template-columns:1fr; }
@media (min-width:900px){ .auth { grid-template-columns:1fr 1fr; } }
.auth-brand { display:none; }
@media (min-width:900px){ .auth-brand { display:flex; flex-direction:column; justify-content:space-between; background: var(--brand); color: var(--on-brand); padding:3rem; } }
.auth-form { display:flex; align-items:center; justify-content:center; padding:2rem; }
```
(For php, this still renders inside `render_page()` — put the `.auth` markup in
`$bodyHtml`; you can render the login page without the nav by branching in the
layout if the template supports it, but never bypass `render_page()`.)

---

## Page-load motion (one orchestrated reveal)

Add to the shared sheet:
```css
@keyframes rise { from { opacity:0; transform: translateY(10px); } to { opacity:1; transform:none; } }
.reveal { animation: rise .55s cubic-bezier(.2,.7,.2,1) both; }
.reveal:nth-child(2){ animation-delay:.08s; }
.reveal:nth-child(3){ animation-delay:.16s; }
.reveal:nth-child(4){ animation-delay:.24s; }
```
Add `class="reveal"` to the top-level sections of a page. Prefer this single
staggered entrance over many scattered hover tricks (a couple of tasteful
`:hover` transitions on `.card`/`.row`/`.btn` are good).
