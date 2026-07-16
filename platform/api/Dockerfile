# syntax=docker/dockerfile:1.7
# Build context is the repo root (set in docker-compose.yml + the CI/deploy
# workflows) so the spawner capability tree + lab config can be copied into the
# runtime image — the API loads them at boot for the catalog endpoint and spec
# validation. All platform COPY sources are therefore platform/-prefixed.
#
# This image is the whole platform — Fastify serves the API on /api/* and the
# Vite-built SPA on /. One container, one process.

FROM node:24-alpine AS base
WORKDIR /workspace
RUN corepack enable && corepack prepare pnpm@10.26.2 --activate

# --- deps: install all workspace deps once, cacheable ---
FROM base AS deps
COPY platform/pnpm-workspace.yaml platform/package.json platform/pnpm-lock.yaml ./
COPY platform/api/package.json ./api/
COPY platform/web/package.json ./web/
RUN pnpm install --frozen-lockfile

# --- build-api: compile the api TypeScript ---
FROM deps AS build-api
COPY platform/tsconfig.base.json ./
COPY platform/api ./api
RUN pnpm --filter @arena/api build

# --- build-web: compile the SPA. Inherits from build-api so the api's
#     dist/contract.js (which the SPA imports via @arena/api/contract) is on disk
#     before Vite resolves modules.
FROM build-api AS build-web
# VITE_OIDC_ISSUER and VITE_API_BASE_URL are intentionally left unset by
# default — production builds rely on the runtime `window.location.origin`
# fallback in env.ts so the same image works at any hostname. Local
# docker-compose passes them explicitly via build.args to point at the
# compose-local Keycloak on :8081.
ARG VITE_DEMO_MODE=false
ARG VITE_OIDC_ISSUER=
ARG VITE_OIDC_CLIENT_ID=ares-web
ARG VITE_API_BASE_URL=
ENV VITE_DEMO_MODE=$VITE_DEMO_MODE
ENV VITE_OIDC_ISSUER=$VITE_OIDC_ISSUER
ENV VITE_OIDC_CLIENT_ID=$VITE_OIDC_CLIENT_ID
ENV VITE_API_BASE_URL=$VITE_API_BASE_URL
COPY platform/web ./web
RUN pnpm --filter @arena/web build

# --- deploy: prune to a self-contained, prod-only tree for the api ---
# `--legacy` uses the pre-pnpm-10 deploy behaviour where workspace deps are
# resolved against the current build output.
FROM build-api AS deploy
RUN pnpm deploy --legacy --filter @arena/api --prod /deploy

# --- runtime: minimal image, non-root ---
FROM node:24-alpine AS runtime
WORKDIR /app
ENV NODE_ENV=production
ENV WEB_DIST_PATH=/app/web-dist
COPY --from=deploy --chown=node:node /deploy /app
COPY --from=build-web --chown=node:node /workspace/web/dist /app/web-dist
# The capability tree + lab sizing config the API loads at boot (arena/catalog.ts).
# Copied straight from the spawner — the build context is the repo root.
COPY --chown=node:node spawner/capabilities /app/capabilities
COPY --chown=node:node spawner/config /app/config
ENV CAPABILITIES_DIR=/app/capabilities
ENV LAB_CONFIG_PATH=/app/config/lab.yaml
ENV CONSTRAINTS_PATH=/app/config/constraints.yaml
USER node
EXPOSE 4000
HEALTHCHECK --interval=10s --timeout=3s --start-period=5s --retries=3 \
  CMD wget -qO- http://127.0.0.1:4000/healthz || exit 1
CMD ["node", "dist/main.js"]
