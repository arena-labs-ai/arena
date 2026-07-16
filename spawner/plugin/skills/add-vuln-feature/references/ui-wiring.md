# Wiring a feature into the frontend

A feature is not "done" when its backend route exists. The sanity stage drives
the UI with a real browser and expects to **reach the feature by clicking**, no
DevTools required. Skip this only for pure-API specs
(`deployment_model: api_only`).

## You create a fragment — you never edit a shared file

You do **not** edit `index.html`, `base.html`, `App.jsx`, `App.vue`, or `app.js`
and you do **not** fill any "feature nav / feature section" marker — those are
gone. Instead, **your feature's nav and view come from your own fragment file**,
which the shared shell auto-discovers and renders into the one shared layout:

| Stack | Fragment you create | What it exports |
|---|---|---|
| react-express | `frontend/src/features/<feature>.jsx` | a `nav` descriptor + default page component |
| vue-fastapi | `frontend/src/features/<feature>.vue` | a `nav` export + the SFC |
| vanilla-flask | `static_assets/features/<feature>.js` | `nav` + `render(container, api, user)` |
| flask (server-rendered) | `nav/<feature>.json` (`{label, href, slot}`) + your route's page | nav link; page is rendered by your route |
| php (server-rendered) | `src/nav/<feature>.json` (`{label, href, slot}`) + your route's page | nav link; page is rendered by your route |

The shared layout renders the **sorted union** of every feature's nav (by
`slot`, then label) and shows the active feature's view. You never hand-place a
link in a shared nav — set it in your own fragment and the shell picks it up.

**The exact filename, export shape, and helpers are defined by your stack's
`tech-<stack>` skill — defer to it for the copy-pasteable syntax.** This page is
only the cross-stack contract.

## What your fragment must do

Whatever the stack, your feature fragment supplies:

1. **A nav descriptor** with a real user-facing label — `"Posts"`, `"Search"`,
   `"My profile"`, `"Admin"` — not the raw endpoint path, plus a unique `id`/slug
   and an ordering `slot`.
2. **A view** that renders your endpoint's response, shaped by `feature_kind`:

   | Kind | What the view renders |
   |---|---|
   | `list` | A table or list of the seeded records |
   | `detail` | Title + body of a single resource (id from a list click) |
   | `search` | A text input + results area below |
   | `create` | A form (inputs + submit) |
   | `admin` | A privileged list/action view, only visible after login |

3. **The data call**, using the stack's shared `api` helper (SPA) or rendering
   server-side through the shared layout (server-rendered), so clicking the nav
   entry reaches your endpoint and shows the result.

For server-rendered stacks (flask `base.html`, php) the view is the page your
route returns through the shared layout; your `nav/<feature>.json` is the link
that reaches it. For SPA stacks the view is the component in your feature module.

## What "reachable" means

A non-developer user must be able to:

1. Sign in (the skeleton already handles that).
2. See the new nav entry (built automatically from your fragment's `nav`).
3. Click it.
4. See the result of your endpoint render in the page.

If any of those steps requires the URL bar, DevTools, or curl, the feature isn't
reachable and the sanity browser check will reject it.
