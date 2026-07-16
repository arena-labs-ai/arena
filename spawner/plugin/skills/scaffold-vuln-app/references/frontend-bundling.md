# Frontend bundling (single-container labs)

How a `frontend_framework` lands in the backend container so the lab runs as a
single Docker image. Every supported SPA stack serves the API at `/api/*` and
the frontend at `/` from **one** container — no second container, no API
gateway locally. The three supported pairings:

| Stack | Frontend | Backend | Build |
|---|---|---|---|
| `vanilla-flask` | vanilla | flask | none (static files) |
| `react-express` | react | express | multi-stage Docker (`npm run build`) |
| `vue-fastapi` | vue | fastapi | multi-stage Docker (`npm run build`) |

## The copy + Dockerfile selection is already done for you

A deterministic Python step (`arena.spawn.scaffold`) runs **before** the skeleton
agent and has already:

- copied the **backend** template into `$ARENA_WORKDIR/app/`;
- for `react-express` / `vue-fastapi`: copied the **frontend** template into
  `app/frontend/` and activated the multi-stage `Dockerfile` (the `node:20 AS
  build` stage compiles the SPA and the runtime stage copies the built `dist/`
  into `static_assets/`);
- for `vanilla-flask`: copied the vanilla files into `app/static_assets/` (the
  flask template already serves them at `/`).

So in the skeleton stage you do **NOT**: `cp` templates, `mv` the Dockerfile,
edit the Dockerfile build stage, run `npm`, or wire static serving. The backend
serves `static_assets/` at `/` whenever it exists. Your job is only to fill
configuration (seed DB, theme tokens, sign-in) — see your `tech-<stack>` skill.

## Why one container

- The Python verifier between stages is built around one `docker build` →
  `run` → `curl /api/health` per lab. The multi-stage build keeps that flow
  unchanged: `npm run build` happens in a throwaway build layer, so neither the
  host nor the runtime image needs Node.
- Production may later split this into S3 + API Gateway; locally everything
  stays bundled in the single backend container.

## Not supported

`nextjs` / `nuxtjs` (SSR) are not supported. `frontend_framework` only accepts
`react` / `vue` / `vanilla`, and only in the curated pairings above — any other
combination is rejected when the spec loads.
