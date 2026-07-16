# Post-login shell — one shared layout, sign-in flow, auto-discovered features

The skeleton must ship a working sign-in flow built on **one shared
layout** so every page looks and behaves like the same app. The feature
stages do **not** edit this shell — they drop their own fragment files
(a `nav/<feature>.json` or a feature module that exports a `nav`
descriptor) and the shared layout auto-discovers them. The sanity
stage drives this with a real browser across auth states and will bounce
the lab back if the chrome is inconsistent or the auth state is wrong.

## Required: ONE shared layout for every page

There must be a single layout/shell that **every** page renders through —
the home/login page, the post-login view, and every feature page. For
server-rendered stacks that means one `render_page()`-style helper (the PHP
template ships one) used by all routes; for SPA stacks it means the single
`index.html` shell with one nav. **Do not hand-roll a second, separate nav
for the home page** — that is the most common coherence bug: the home page
ends up with one nav and the feature pages with a different one, and the
user can't sign out or navigate consistently.

The shared nav owns:

- The brand / product name.
- The **feature links**, which the shared layout builds automatically from the
  features the stack auto-discovers (server-rendered stacks render the sorted
  union of `nav/<feature>.json` fragments; SPA stacks build the nav from each
  feature module's `nav` export). You do not hand-place per-feature links — the
  layout the template ships already does this.
- An **auth area** rendered from the **real auth state** (see below).

## Required: auth-aware nav (gate it correctly)

The nav must reflect whether the user is actually signed in, from the real
session / `auth/me` check — never a control that is always present:

- **Signed out:** show a "Sign in" affordance. Do NOT show a "Sign out"
  button, a username, or account/profile controls. A Sign-out button on a
  logged-out page is a hard fail.
- **Signed in:** show the username and a working "Sign out" control that
  actually ends the session and returns to the logged-out state.

If you toggle this client-side, the function that handles the logged-out
case must **hide** the sign-out / user elements, not merely blank their
text. (The server-rendered template does this for you by branching on
`current_user()`.)

## Required: working sign-in

The themed entry page must include EITHER:

- an HTML form with `name="username"` and `name="password"` inputs and a
  submit button labelled "Sign in" / "Log in" that posts to
  `/api/auth/login` (via JS fetch or form action) and on success shows the
  logged-in view; OR
- a clearly labelled link/button to a `/login` page containing that form.

Credentials come from `spec.credentials` — do not invent alternatives.

## Required: no duplicate controls

Ship each primary control once. Do **not** put, say, a search box in the
nav *and* a second "Search the Catalog" box in the body that do the same
thing — that reads as a broken, doubled UI. One canonical entry point per
action; feature stages add their own controls through their own
auto-discovered fragments, not by editing this shell.

## Required: visible, distinct post-login state

After a successful login the page must show something a user recognises as
"I'm signed in" — the username in the nav, the Sign-out control, and a main
content area distinct from the login view. A brief "Welcome, <username>!"
is fine; keep it short — the features fill the main area. Do not over-promise
in placeholder copy (e.g. "check your recent orders below") for pages that
don't exist yet.

## Required: leave feature discovery intact

Features wire themselves in by **creating fragment files**, not by editing this
shell — so there are no "feature nav / feature section" markers for you to leave
behind. Ship the shared layout exactly as the template provides it: its nav
builds itself from the auto-discovered features (sorted `nav/<feature>.json`
fragments for server-rendered stacks; each feature module's `nav` export for
SPAs), and feature views render into the layout's content host. Do **not**
hand-roll feature links or feature sections, and do **not** remove the loader
calls the entrypoints use to discover features.

The only skeleton-owned markers you fill are the home/theme ones documented by
your `tech-<stack>` skill — e.g. `AGENT HOME CONTENT` for the signed-in landing
copy and `AGENT THEME TOKENS` for the per-run theme. Those stay skeleton-only;
feature stages never touch them.

## What sanity expects

The sanity stage uses `agent-browser`, across auth states, to confirm:

1. **Logged out:** the sign-in form exists and **no** post-login-only
   control (Sign out, username, account nav) is visible.
2. **Sign in:** filling the credentials and submitting reaches a logged-in
   state **clearly distinct** from logged-out, and **Sign out** returns to
   logged-out.
3. **Coherence:** every page shares the one nav/layout, there are no
   duplicate primary controls, and every nav link resolves to a real
   working page (no 404s, no dead `alert()`/`href="#"` affordances).

If any of those fail, the lab gets sent back to be rebuilt and
`manifest.json` is **not** written.
