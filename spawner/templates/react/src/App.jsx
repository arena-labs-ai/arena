import { useState, useEffect, useRef } from "react";
import { api } from "./api.js";
import { Button } from "./components/ui/button.jsx";
import { Card, CardContent, CardHeader, CardTitle } from "./components/ui/card.jsx";
import { Input, Label } from "./components/ui/input.jsx";

// The app's product name. Re-skin per generation (see the design skill).
const BRAND = "App";

// ── Feature auto-discovery ────────────────────────────────────────────────────
// Every file in src/features/*.jsx is a self-contained feature module. Drop one
// in and it shows up — no edits to this file. A feature module exports:
//
//   export const nav = { id: "orders", label: "Orders", slot: 20, path: "/orders" };
//   export default function OrdersPage({ user, api, route }) { ... }
//
//   • nav.id    (string, required) — unique page key.
//   • nav.label (string, required) — text shown in the top nav bar.
//   • nav.slot  (number, optional) — sort order; lower appears first (default 100).
//   • nav.path  (string, optional) — the feature's base URL, must start with "/"
//                (e.g. "/orders"). Defaults to "/" + nav.id when omitted. This is
//                the route the feature owns; the shell shows it whenever the
//                browser URL matches this prefix (segment-aware).
//   • nav.group (string, optional) — collapses related features into ONE dropdown
//                menu in the top bar. Features sharing the same `group` string land
//                under one menu button labelled with that string; the group sits
//                among the top-level items at the MIN slot of its members. Omit it
//                to render the feature as a top-level item (as before).
//   • default   (component, required) — receives { user, api, route } props and
//                renders the page body inside the shared shell below.
//
// The `route` prop is how a feature reads/changes the URL:
//   • route.path     (string)   — the full current pathname (e.g. "/orders/123").
//   • route.subpath  (string)   — pathname with the feature base stripped, no
//                                  leading slash. "" at the feature root,
//                                  "123" for "/orders/123".
//   • route.navigate (fn)       — navigate(to) pushes an absolute path via
//                                  history.pushState and re-renders.
//
// Intra-feature navigation (list → detail, tabs, sub-views) MUST use
// `route.navigate('/orders/' + id)` and read `route.subpath` — NOT in-memory
// state — so sub-views change the browser URL too (deep-linkable, enumerable).
//
// Parallel feature authors each own ONE file under src/features/ and never touch
// App.jsx, so they never collide.
const FEATURES = Object.values(
  import.meta.glob("./features/*.jsx", { eager: true })
)
  .filter((m) => m?.nav?.id && m.default)
  .map((m) => ({
    id: m.nav.id,
    label: m.nav.label ?? m.nav.id,
    slot: m.nav.slot ?? 100,
    path: m.nav.path ?? "/" + m.nav.id,
    group: m.nav.group ?? null,
    Component: m.default,
  }))
  .sort((a, b) => a.slot - b.slot || a.label.localeCompare(b.label));

// ── Nav grouping ──────────────────────────────────────────────────────────────
// Collapse the flat FEATURES list into the ordered top-bar entries:
//   • A feature with no `group` becomes a top-level item: { kind: "item", ... }.
//   • Features sharing a `group` string collapse into ONE dropdown entry:
//     { kind: "group", label, slot, items: [...] } whose `items` are sorted by
//     slot then label. The group's effective `slot` is the MIN slot of its members.
//   • Items and groups are then ordered together by effective slot, then label.
// `features` is assumed already sorted by slot then label (see FEATURES above),
// which keeps each group's `items` in the right order for free.
function buildNav(features) {
  const entries = [];
  const groups = new Map(); // group label → entry (insertion-ordered)
  for (const f of features) {
    if (!f.group) {
      entries.push({ kind: "item", label: f.label, slot: f.slot, feature: f });
      continue;
    }
    let g = groups.get(f.group);
    if (!g) {
      g = { kind: "group", label: f.group, slot: f.slot, items: [] };
      groups.set(f.group, g);
      entries.push(g);
    }
    g.items.push(f);
    if (f.slot < g.slot) g.slot = f.slot; // effective slot = min(member slots)
  }
  return entries.sort((a, b) => a.slot - b.slot || a.label.localeCompare(b.label));
}

const NAV = buildNav(FEATURES);

// ── Router helpers ────────────────────────────────────────────────────────────
// Segment-aware prefix match: base "/orders" matches "/orders" and "/orders/123"
// but NOT "/orders-extra". Among matching features the longest base wins; "/" or
// no match → home/welcome view (returns null).
function matchFeature(pathname, features) {
  let best = null;
  for (const f of features) {
    if (
      pathname === f.path ||
      pathname.startsWith(f.path === "/" ? "/" : f.path + "/")
    ) {
      if (!best || f.path.length > best.path.length) best = f;
    }
  }
  return best;
}

// Strip the feature base off the pathname → subpath with no leading slash.
function subpathFor(pathname, base) {
  let rest = pathname.slice(base.length); // "" or "/123" or "/a/b"
  if (rest.startsWith("/")) rest = rest.slice(1);
  return rest;
}

// ── Login view ──────────────────────────────────────────────────────────────────

function LoginForm({ onLogin }) {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");

  async function handleSubmit(e) {
    e.preventDefault();
    setError("");
    try {
      onLogin(await api.auth.login(username, password));
    } catch (err) {
      setError(err.data?.error || "Login failed");
    }
  }

  return (
    <div className="min-h-screen grid place-items-center bg-muted/30 p-4">
      <Card className="w-full max-w-sm">
        <CardHeader>
          <CardTitle>Sign in to {BRAND}</CardTitle>
        </CardHeader>
        <CardContent>
          {error && (
            <div className="mb-4 rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive">
              {error}
            </div>
          )}
          <form onSubmit={handleSubmit} className="space-y-4">
            <div>
              <Label htmlFor="username">Username</Label>
              <Input id="username" value={username} autoComplete="username"
                onChange={(e) => setUsername(e.target.value)} />
            </div>
            <div>
              <Label htmlFor="password">Password</Label>
              <Input id="password" type="password" value={password} autoComplete="current-password"
                onChange={(e) => setPassword(e.target.value)} />
            </div>
            <Button type="submit" className="w-full">Sign in</Button>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}

// ── Nav primitives ────────────────────────────────────────────────────────────
// Shared className for a top-bar entry (top-level link or group button) so links
// and dropdown triggers look identical; `isActive` lights the active route.
function navItemClass(isActive) {
  return (
    "rounded-md px-3 py-1.5 transition-colors hover:bg-accent hover:text-accent-foreground " +
    (isActive
      ? "bg-accent text-accent-foreground font-medium"
      : "text-muted-foreground")
  );
}

// A group dropdown: a button toggling a menu of real <a href> anchors. Plain
// left-click is intercepted to client-navigate (modified/middle click opens
// normally); picking an item navigates and closes; clicking away or a route
// change closes it; the button shows active state when one of its items is active.
function NavDropdown({ entry, activeId, onNavClick }) {
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  const groupActive = entry.items.some((f) => f.id === activeId);

  // Close on a click anywhere outside the dropdown.
  useEffect(() => {
    if (!open) return;
    function onDocClick(e) {
      if (ref.current && !ref.current.contains(e.target)) setOpen(false);
    }
    document.addEventListener("mousedown", onDocClick);
    return () => document.removeEventListener("mousedown", onDocClick);
  }, [open]);

  // A route change (activeId flips) closes the menu.
  useEffect(() => {
    setOpen(false);
  }, [activeId]);

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className={navItemClass(groupActive) + " inline-flex items-center gap-1"}
      >
        {entry.label}
        <span aria-hidden className="text-xs opacity-70">▾</span>
      </button>
      {open && (
        <div
          role="menu"
          className="absolute left-0 top-full z-50 mt-1 min-w-40 rounded-md border bg-background p-1 shadow-md"
        >
          {entry.items.map((f) => (
            <a
              key={f.id}
              role="menuitem"
              href={f.path}
              onClick={(e) => {
                onNavClick(e, f.path);
                if (!(e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0))
                  setOpen(false);
              }}
              className={
                "block rounded-sm px-3 py-1.5 text-sm transition-colors hover:bg-accent hover:text-accent-foreground " +
                (activeId === f.id
                  ? "bg-accent text-accent-foreground font-medium"
                  : "text-foreground")
              }
            >
              {f.label}
            </a>
          ))}
        </div>
      )}
    </div>
  );
}

// ── App shell ─────────────────────────────────────────────────────────────────
// The shared, auth-aware chrome every page renders inside. This is a real client
// router: the URL (window.location.pathname) drives which feature shows. Nav
// items are real <a href> anchors whose left-click is intercepted to pushState,
// so ctrl/cmd/middle-click still open normally and deep links work on load. The
// nav and page bodies are built from the auto-discovered FEATURES list — feature
// writers add a file under src/features/, they do NOT hand-roll a second nav.

export default function App() {
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(true);
  const [pathname, setPathname] = useState(window.location.pathname);

  // Keep state in sync with browser back/forward.
  useEffect(() => {
    const onPop = () => setPathname(window.location.pathname);
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  useEffect(() => {
    api.auth.me().then(setUser).catch(() => setUser(null)).finally(() => setLoading(false));
  }, []);

  // Push an absolute path and re-render.
  function navigate(to) {
    if (to !== window.location.pathname) {
      window.history.pushState({}, "", to);
    }
    setPathname(to);
  }

  // Intercept plain left-clicks only; let modified clicks open normally.
  function onNavClick(e, to) {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
    e.preventDefault();
    navigate(to);
  }

  async function handleLogout() {
    await api.auth.logout().catch(() => {});
    setUser(null);
    navigate("/");
  }

  if (loading) return <div className="p-8 text-muted-foreground">Loading…</div>;
  if (!user) return <LoginForm onLogin={setUser} />;

  const active = matchFeature(pathname, FEATURES);
  const route = active && {
    path: pathname,
    subpath: subpathFor(pathname, active.path),
    navigate,
  };

  return (
    <div className="min-h-screen flex flex-col">
      <header className="border-b bg-background">
        <nav className="mx-auto flex h-14 max-w-6xl items-center gap-6 px-4">
          <a
            href="/"
            className="text-lg font-bold tracking-tight"
            onClick={(e) => onNavClick(e, "/")}
          >
            {BRAND}
          </a>
          <div className="flex items-center gap-1 text-sm">
            {NAV.map((entry) =>
              entry.kind === "group" ? (
                <NavDropdown
                  key={"group:" + entry.label}
                  entry={entry}
                  activeId={active?.id}
                  onNavClick={onNavClick}
                />
              ) : (
                <a
                  key={entry.feature.id}
                  href={entry.feature.path}
                  onClick={(e) => onNavClick(e, entry.feature.path)}
                  className={navItemClass(active?.id === entry.feature.id)}
                >
                  {entry.feature.label}
                </a>
              ),
            )}
          </div>
          <div className="ml-auto flex items-center gap-3 text-sm">
            <span className="text-muted-foreground">{user.username}</span>
            <Button variant="outline" size="sm" onClick={handleLogout}>Sign out</Button>
          </div>
        </nav>
      </header>

      <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-8">
        {active ? (
          <active.Component user={user} api={api} route={route} />
        ) : (
          <Card>
            <CardContent className="pt-6">
              <p>Welcome, <strong>{user.username}</strong> ({user.role})</p>
            </CardContent>
          </Card>
        )}
      </main>
    </div>
  );
}
