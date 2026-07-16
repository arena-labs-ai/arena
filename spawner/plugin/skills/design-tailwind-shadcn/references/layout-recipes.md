# Layout & composition recipes (react-express / vue-fastapi)

Copy-pasteable, token-backed JSX/markup so two labs that both have "a list and a
form" still look different. Everything below uses **only** token-backed Tailwind
classes (`bg-primary`, `text-muted-foreground`, `border`, `rounded-lg`,
`shadow-sm`) — no inline hex. Vary which recipe you use per run.

> Vue note: the Vue token set is smaller (no `--secondary`, `--accent`,
> `--card-foreground` color in config). Stick to `primary`, `background`,
> `foreground`, `card`, `muted`, `destructive`, `border` on Vue. Translate the
> JSX to `<template>` markup; the classes are identical.

---

## Optional decorative tokens (depth without per-page CSS)

You may add these to `:root` and reference them once on the app shell. They keep
"theme via tokens" intact while giving atmosphere instead of a flat fill.

```css
/* in :root, after the color tokens */
--app-bg: radial-gradient(1200px 600px at 80% -10%, hsl(var(--primary)/0.12), transparent),
          hsl(var(--background));
```

Apply on the outermost wrapper: `style={{ background: 'var(--app-bg)' }}` (this
is referencing a token, not hardcoding a color — allowed). Other atmosphere
options, all token-driven:

- **Noise grain:** a fixed overlay div with low-opacity SVG noise.
- **Grid pattern:** `bg-[linear-gradient(to_right,hsl(var(--border))_1px,transparent_1px),linear-gradient(to_bottom,hsl(var(--border))_1px,transparent_1px)] bg-[size:32px_32px]`.
- **Dramatic shadow:** `shadow-[0_20px_60px_-15px_hsl(var(--foreground)/0.15)]`.
- **Hard offset shadow (brutalist):** `shadow-[6px_6px_0_0_hsl(var(--foreground))]`.

---

## Page-load motion (one orchestrated reveal)

Prefer ONE staggered page-load over scattered micro-interactions. CSS-only:

```css
/* token-area-adjacent utility block in the CSS file is fine */
@keyframes rise { from { opacity: 0; transform: translateY(12px); } to { opacity: 1; transform: none; } }
.reveal { animation: rise .6s cubic-bezier(.2,.7,.2,1) both; }
```

```jsx
<section className="reveal" style={{ animationDelay: '0ms' }}>…</section>
<section className="reveal" style={{ animationDelay: '80ms' }}>…</section>
<section className="reveal" style={{ animationDelay: '160ms' }}>…</section>
```

Add tasteful hover transitions on interactive cards/rows
(`transition-colors`, `hover:bg-muted/50`, `hover:-translate-y-0.5`).

---

## Hero / page header treatments (pick one)

**A — Editorial split:** oversized headline left, meta right, hairline under.
```jsx
<header className="flex items-end justify-between border-b pb-6">
  <h1 className="text-4xl md:text-5xl font-semibold tracking-tight font-[family-name:var(--font-display)]">
    Inventory
  </h1>
  <p className="text-sm text-muted-foreground">142 items · updated today</p>
</header>
```

**B — Banner band:** full-bleed primary strip with inverted text.
```jsx
<header className="bg-primary text-primary-foreground rounded-lg p-8">
  <p className="text-xs uppercase tracking-widest opacity-80">Dashboard</p>
  <h1 className="text-3xl font-semibold mt-1">Welcome back</h1>
</header>
```

**C — Centered minimal:** small kicker, centered title, big negative space.
```jsx
<header className="text-center py-16">
  <span className="text-xs uppercase tracking-[0.3em] text-muted-foreground">Account</span>
  <h1 className="text-5xl font-semibold mt-3 tracking-tight">Settings</h1>
</header>
```

---

## Stat tiles (KPI row)

```jsx
<div className="grid grid-cols-2 md:grid-cols-4 gap-4">
  {stats.map((s) => (
    <Card key={s.label} className="p-5">
      <p className="text-xs uppercase tracking-wide text-muted-foreground">{s.label}</p>
      <p className="text-3xl font-semibold mt-2 tabular-nums">{s.value}</p>
      <p className="text-xs text-muted-foreground mt-1">{s.delta}</p>
    </Card>
  ))}
</div>
```

Variant: drop the `Card`, use `border-l-4 border-primary pl-4` ticks for a
denser industrial look.

---

## Card grid vs list rows (two takes on the same data)

**Card grid:**
```jsx
<div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-4">
  {items.map((i) => (
    <Card key={i.id} className="overflow-hidden transition-shadow hover:shadow-md">
      <CardHeader><CardTitle>{i.name}</CardTitle><CardDescription>{i.sub}</CardDescription></CardHeader>
      <CardContent className="flex items-center justify-between">
        <Badge variant="secondary">{i.tag}</Badge>
        <span className="text-lg font-semibold tabular-nums">{i.value}</span>
      </CardContent>
    </Card>
  ))}
</div>
```

**List rows (denser, editorial):**
```jsx
<ul className="divide-y border rounded-lg overflow-hidden">
  {items.map((i) => (
    <li key={i.id} className="flex items-center gap-4 p-4 hover:bg-muted/50 transition-colors">
      <div className="flex-1 min-w-0">
        <p className="font-medium truncate">{i.name}</p>
        <p className="text-sm text-muted-foreground truncate">{i.sub}</p>
      </div>
      <Badge>{i.tag}</Badge>
      <span className="tabular-nums text-sm">{i.value}</span>
    </li>
  ))}
</ul>
```

---

## Empty state

```jsx
<div className="text-center border border-dashed rounded-lg py-16 px-6">
  <h3 className="text-lg font-medium">Nothing here yet</h3>
  <p className="text-sm text-muted-foreground mt-1 max-w-sm mx-auto">
    Create your first record to see it appear in this list.
  </p>
  <Button className="mt-4">New record</Button>
</div>
```

---

## Form layouts (pick one)

**A — Single column card** (default, safe): `Card` + stacked `Label`/`Input`.

**B — Two-column** for longer forms:
```jsx
<form className="grid md:grid-cols-2 gap-4">
  <div><Label>First name</Label><Input /></div>
  <div><Label>Last name</Label><Input /></div>
  <div className="md:col-span-2"><Label>Email</Label><Input type="email" /></div>
</form>
```

**C — Split auth screen** (login/signup): brand panel left, form right.
```jsx
<div className="min-h-screen grid lg:grid-cols-2">
  <div className="hidden lg:flex flex-col justify-between bg-primary text-primary-foreground p-12">
    <span className="font-semibold text-lg">{BRAND}</span>
    <p className="text-2xl font-medium max-w-sm">A line that sells the product.</p>
    <span className="text-sm opacity-70">© {BRAND}</span>
  </div>
  <div className="flex items-center justify-center p-8">
    <Card className="w-full max-w-sm">{/* form */}</Card>
  </div>
</div>
```

---

## Nav / shell variants

- **Top bar** (default): brand left, links center/right, action right.
- **Sidebar shell** (dashboards): `grid grid-cols-[240px_1fr]`, sidebar
  `bg-card border-r`, links with `aria-current` → `bg-muted` active state.
- **Minimal**: just a centered brand wordmark and a thin bottom border; no nav
  chrome — fits brutally-minimal / editorial directions.
