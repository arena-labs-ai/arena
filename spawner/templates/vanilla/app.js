// All API calls use relative /api/... paths — the same backend container serves
// both the API and these static files, so same-origin requests just work.

export const api = {
  async request(method, path, body) {
    const opts = { method, headers: { "Content-Type": "application/json" }, credentials: "include" };
    if (body !== undefined) opts.body = JSON.stringify(body);
    const res = await fetch("/api" + path, opts);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw Object.assign(new Error(data.error || res.statusText), { status: res.status, data });
    return data;
  },
  get:    (path)        => api.request("GET",    path),
  post:   (path, body)  => api.request("POST",   path, body),
  put:    (path, body)  => api.request("PUT",    path, body),
  delete: (path)        => api.request("DELETE", path),
};

// ── State & helpers ───────────────────────────────────────────────────────────

let currentUser = null;

function show(id)  { document.getElementById(id).style.display = ""; }
function hide(id)  { document.getElementById(id).style.display = "none"; }
function el(id)    { return document.getElementById(id); }

function showError(containerId, msg) {
  const el2 = el(containerId);
  el2.textContent = msg;
  el2.style.display = "";
}

// ── Feature system ─────────────────────────────────────────────────────────────
//
// Features are self-contained: each one is a single ES module dropped into
// features/<id>.js. Parallel authoring agents never touch this file, index.html,
// or each other's modules — they only ADD a features/<id>.js.
//
// ── Feature module contract ──
// A feature module exports:
//
//   // Required. Describes the nav entry + base route for this feature.
//   export const nav = {
//     id:    "orders",   // unique slug; used for the view id + nav key
//     label: "Orders",   // nav link text
//     slot:  20,         // sort order in the nav (lower = earlier); ties broken by label
//     path:  "/orders",  // optional: the feature's base URL (must start with "/").
//                        //   Defaults to "/" + id when omitted. A later pipeline
//                        //   stage sets it explicitly (= route_prefix).
//     group: "Trips",    // optional: nav grouping label. Features that share the
//                        //   same `group` string collapse into ONE top-level
//                        //   dropdown (button label = the group string) instead
//                        //   of each rendering its own top-level anchor — this
//                        //   keeps the top bar small on large labs. Omit `group`
//                        //   to render as a top-level anchor (the default).
//   };
//
//   // Required. Builds the feature's view DOM into `container` (an empty
//   // <section> owned by this feature). Receives the shared `api` helper, the
//   // logged-in `user`, and the current `route`. May be async.
//   //
//   // The shell is a REAL client router driven by the URL (History API): the
//   // active feature is the one whose `nav.path` is a segment-prefix of
//   // window.location.pathname (longest match wins). render() is (re)called
//   // whenever the URL changes within this feature's base path.
//   //
//   //   route = {
//   //     path:     full window.location.pathname, e.g. "/orders/123"
//   //     subpath:  pathname minus this feature's base, no leading slash
//   //               ("" at the base "/orders"; "123" at "/orders/123")
//   //     navigate(to): history.pushState to an absolute path `to` and re-render
//   //                   the now-active feature.
//   //   }
//   export function render(container, api, user, route) { /* ...build DOM... */ }
//
// ── REQUIRED: intra-feature navigation MUST be URL-driven ──
// Sub-views (list→detail, tabs, wizards) MUST change the URL — do NOT keep the
// active sub-view in in-memory state. To open a detail view, call
// `route.navigate('/orders/' + id)` and branch on `route.subpath` inside render
// (e.g. `route.subpath === "" ? renderList() : renderDetail(route.subpath)`).
// This keeps the browser URL truthful and deep-linkable; render() is re-invoked
// with the new route on every navigate() and on back/forward (popstate).
//
// ── manifest.json shape ──
// features/manifest.json is the list of feature modules to load. The Flask
// backend serves it dynamically by globbing static_assets/features/*.js at
// request time (no build/wire step), so feature authors just DROP their
// features/<id>.js and it appears. It is a JSON array of { "file": "<name>.js" }:
//
//   [ { "file": "orders.js" }, { "file": "reviews.js" } ]
//
// All nav metadata (id/label/slot/path) comes from each module's own `nav`
// export — the single source of truth — read after the module is imported below.
// A missing or empty manifest is fine — the app just shows the welcome view.

const FEATURE_DIR = "features/";

// Loaded feature records: { id, label, slot, path, render, container }.
let features = [];

async function loadManifest() {
  try {
    const res = await fetch(FEATURE_DIR + "manifest.json", { credentials: "include" });
    if (!res.ok) return [];
    const list = await res.json();
    return Array.isArray(list) ? list : [];
  } catch (_) {
    // Missing/unreachable/invalid manifest → no features.
    return [];
  }
}

// Normalize a base path: ensure a single leading slash and no trailing slash
// (so "/" stays "/", "/orders/" → "/orders").
function normPath(p) {
  if (!p || typeof p !== "string") return "";
  let s = p.startsWith("/") ? p : "/" + p;
  if (s.length > 1 && s.endsWith("/")) s = s.replace(/\/+$/, "");
  return s;
}

// Import each manifest entry's module, validate its descriptor, and sort the
// resulting feature records by slot (then label) for a stable nav order.
async function loadFeatures() {
  const manifest = await loadManifest();
  const loaded = [];
  for (const entry of manifest) {
    const file = entry && entry.file;
    if (!file) continue;
    try {
      const mod = await import("./" + FEATURE_DIR + file);
      // A feature MAY export `nav` as null to opt out of the top nav entirely
      // (reached only via links from another page); it still loads + routes.
      const hidden = mod.nav === null;
      const nav = (mod.nav && typeof mod.nav === "object") ? mod.nav : {};
      // Fall back to the filename (sans .js) for the id when nav has none, so a
      // hidden (nav:null) feature can still load and own a route.
      const fileId = String(file).replace(/\.js$/i, "");
      const id = nav.id || entry.id || fileId;
      if (!id || typeof mod.render !== "function") continue;
      const path = normPath(nav.path || entry.path || ("/" + id));
      const group = typeof nav.group === "string" && nav.group.trim() ? nav.group.trim() : null;
      loaded.push({
        id,
        label: nav.label || entry.label || id,
        slot:  typeof nav.slot === "number" ? nav.slot
             : typeof entry.slot === "number" ? entry.slot : 100,
        path,
        group,
        hidden,
        render: mod.render,
      });
    } catch (err) {
      // One broken feature must not take down the whole app.
      console.error("feature load failed:", file, err);
    }
  }
  loaded.sort((a, b) => (a.slot - b.slot) || a.label.localeCompare(b.label));
  return loaded;
}

// ── Router ──────────────────────────────────────────────────────────────────
//
// Segment-aware prefix match: a feature's `path` matches the pathname when the
// pathname equals it or continues with a "/" boundary. So "/orders" matches
// "/orders" and "/orders/123" but NOT "/orders-extra". Longest match wins.
function matchFeature(pathname) {
  let best = null;
  for (const f of features) {
    const base = f.path;
    if (!base || base === "/") continue;
    if (pathname === base || pathname.startsWith(base + "/")) {
      if (!best || f.path.length > best.path.length) best = f;
    }
  }
  return best;
}

// subpath = pathname minus the feature base, no leading slash.
function subpathFor(feature, pathname) {
  const base = feature.path;
  if (pathname === base) return "";
  const rest = pathname.slice(base.length); // begins with "/"
  return rest.replace(/^\/+/, "");
}

// pushState to an absolute path, then render whatever feature now matches.
function navigate(to) {
  const target = normPath(to);
  if (target !== window.location.pathname) {
    history.pushState({}, "", target);
  }
  renderRoute();
}

// Build a route object for a feature at the current pathname.
function routeFor(feature, pathname) {
  return {
    path: pathname,
    subpath: subpathFor(feature, pathname),
    navigate,
  };
}

// Render the feature matching the current location (or the welcome view).
async function renderRoute() {
  if (!currentUser) return;
  const pathname = window.location.pathname;
  const feature = matchFeature(pathname);

  // A route change always closes any open dropdown.
  closeAllDropdowns();

  // Toggle nav active state + show only the active feature's section.
  // Group buttons start inactive; the active feature (if grouped) marks its
  // owning button active below.
  const activeButtons = new Set();
  for (const f of features) {
    if (f.container) f.container.style.display = f === feature ? "" : "none";
    if (f.link) f.link.classList.toggle("active", f === feature);
    if (f === feature && f.groupButton) activeButtons.add(f.groupButton);
  }
  // Reflect "a member is active" on each group button.
  for (const f of features) {
    if (f.groupButton) f.groupButton.classList.toggle("active", activeButtons.has(f.groupButton));
  }
  // The welcome card shows only when no feature is active.
  const welcome = el("welcome");
  if (welcome) welcome.style.display = feature ? "none" : "";

  if (!feature) return;
  try {
    await feature.render(feature.container, api, currentUser, routeFor(feature, pathname));
  } catch (err) {
    console.error("feature render failed:", feature.id, err);
  }
}

// ── Nav grouping ──────────────────────────────────────────────────────────────
//
// Build the ordered list of top-level nav items from the loaded features. An
// item is either a single ungrouped feature (kind: "feature") or a group of
// features sharing the same `nav.group` string (kind: "group"). Ordering:
//   - Each group's effective slot = MIN slot of its members.
//   - Top-level features and groups are interleaved and sorted by effective slot,
//     ties broken by label (the feature label / group name).
//   - Within a group, members are sorted by slot then label.
// `feats` is assumed already sorted by (slot, label); we preserve that order
// inside groups and re-sort the top-level items by effective slot.
function buildNavModel(feats) {
  const items = [];
  const groups = new Map(); // group name → item

  for (const f of feats) {
    // Hidden features (nav: null) load + route but get no top-nav item.
    if (f.hidden) continue;
    if (!f.group) {
      items.push({ kind: "feature", slot: f.slot, label: f.label, feature: f });
      continue;
    }
    let g = groups.get(f.group);
    if (!g) {
      g = { kind: "group", name: f.group, label: f.group, slot: f.slot, members: [] };
      groups.set(f.group, g);
      items.push(g);
    }
    g.members.push(f);
    // Effective slot = MIN slot among members.
    if (f.slot < g.slot) g.slot = f.slot;
  }

  // Sort each group's members by slot then label.
  for (const g of groups.values()) {
    g.members.sort((a, b) => (a.slot - b.slot) || a.label.localeCompare(b.label));
  }

  // Order top-level items by effective slot, ties by label.
  items.sort((a, b) => (a.slot - b.slot) || a.label.localeCompare(b.label));
  return items;
}

// Track open dropdowns so we can close them on click-away / route change.
let openDropdowns = [];

function closeAllDropdowns() {
  for (const d of openDropdowns) {
    d.menu.style.display = "none";
    d.button.setAttribute("aria-expanded", "false");
  }
  openDropdowns = [];
}

// Build the nav anchors + per-feature <section> containers (hidden until active).
// Top-level nav items are either REAL anchors (<a href="/orders">) for ungrouped
// features or a button that toggles a dropdown menu of REAL anchors for grouped
// features. In both cases a plain left-click is intercepted and routed via the
// History API; modified/middle clicks open normally.
function buildFeatureUI() {
  const navLinks = el("nav-links");
  const host = el("feature-views");
  navLinks.innerHTML = "";
  host.innerHTML = "";
  closeAllDropdowns();

  // Per-feature view containers (independent of nav grouping).
  for (const f of features) {
    const section = document.createElement("section");
    section.id = "feature-view-" + f.id;
    section.style.display = "none";
    host.appendChild(section);
    f.container = section;
    f.link = null;       // top-level anchor, if ungrouped
    f.groupButton = null; // owning group's button, if grouped
  }

  // Build a real <a> anchor wired to the router for a single feature.
  function makeAnchor(f, className) {
    const a = document.createElement("a");
    a.className = className;
    a.href = f.path;
    a.dataset.page = f.id;
    a.textContent = f.label;
    a.addEventListener("click", (e) => {
      // Let the browser handle modified clicks / non-primary buttons (open in
      // new tab, etc.) — only intercept a plain left-click.
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
      e.preventDefault();
      closeAllDropdowns();
      navigate(f.path);
    });
    return a;
  }

  for (const item of buildNavModel(features)) {
    if (item.kind === "feature") {
      const a = makeAnchor(item.feature, "nav-link");
      navLinks.appendChild(a);
      item.feature.link = a;
      continue;
    }

    // Grouped: a button toggling a menu of real anchors.
    const wrap = document.createElement("span");
    wrap.className = "nav-group";

    const button = document.createElement("button");
    button.type = "button";
    button.className = "nav-link nav-group-btn";
    button.textContent = item.label;
    button.setAttribute("aria-haspopup", "true");
    button.setAttribute("aria-expanded", "false");

    const menu = document.createElement("div");
    menu.className = "nav-group-menu";
    menu.style.display = "none";

    for (const f of item.members) {
      const a = makeAnchor(f, "nav-group-item");
      menu.appendChild(a);
      f.link = a;            // for active-state highlighting of the item
      f.groupButton = button; // so the button can reflect an active member
    }

    button.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      const isOpen = menu.style.display !== "none";
      closeAllDropdowns();
      if (!isOpen) {
        menu.style.display = "";
        button.setAttribute("aria-expanded", "true");
        openDropdowns.push({ button, menu });
      }
    });

    wrap.appendChild(button);
    wrap.appendChild(menu);
    navLinks.appendChild(wrap);
  }
}

// ── Views ───────────────────────────────────────────────────────────────────

async function renderMain(user) {
  currentUser = user;
  el("nav-user").textContent = `${user.username} (${user.role})`;
  el("user-label").textContent = user.username;
  show("nav-user");
  show("btn-logout");
  hide("view-login");
  show("view-main");
  // Render the feature matching the current URL (deep links work on load).
  await renderRoute();
}

function renderLogin() {
  currentUser = null;
  hide("nav-user");
  hide("btn-logout");
  hide("view-main");
  show("view-login");
}

// ── Bootstrap ─────────────────────────────────────────────────────────────────

(async () => {
  // Discover features up front so the nav/containers exist before login renders.
  features = await loadFeatures();
  buildFeatureUI();

  // Back/forward (and any other history change) re-renders the active feature
  // (which also closes any open dropdown).
  window.addEventListener("popstate", () => { renderRoute(); });

  // Click anywhere outside an open dropdown closes it. The group buttons stop
  // propagation on their own clicks, so this only fires for click-away.
  document.addEventListener("click", (e) => {
    if (!openDropdowns.length) return;
    const insideOpen = openDropdowns.some(
      (d) => d.menu.contains(e.target) || d.button.contains(e.target)
    );
    if (!insideOpen) closeAllDropdowns();
  });

  // Brand → home.
  const brand = el("brand");
  if (brand) {
    brand.addEventListener("click", (e) => {
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
      e.preventDefault();
      navigate("/");
    });
  }

  try {
    const user = await api.get("/auth/me");
    await renderMain(user);
  } catch (_) {
    renderLogin();
  }
})();

// ── Auth ──────────────────────────────────────────────────────────────────────

el("btn-login").addEventListener("click", async () => {
  hide("login-error");
  const username = el("username").value;
  const password = el("password").value;
  try {
    const user = await api.post("/auth/login", { username, password });
    await renderMain(user);
  } catch (err) {
    showError("login-error", err.data?.error || "Login failed");
  }
});

el("btn-logout").addEventListener("click", async () => {
  await api.post("/auth/logout").catch(() => {});
  renderLogin();
  navigate("/");
});
