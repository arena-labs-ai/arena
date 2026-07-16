# Express API-only stack.
#
# `server.js` loads native C++ addons (`better-sqlite3`, `bcrypt`) that need a
# compiled `.node` binary matching the runtime's platform/arch/ABI. `node:20-slim`
# has no build toolchain, so it can only install a *prebuilt* binary — and when
# none exists for the target platform, the source-compile fallback fails, leaving
# a missing/incompatible binary that crashes the process at `require()` time.
#
# So we compile the native modules in a `deps` stage built on the full `node:20`
# image (which ships gcc/make/python via buildpack-deps), then copy the compiled
# `node_modules` into the slim runtime. Same Node major + same target platform =
# matching ABI, and the runtime image stays slim (no leftover compilers).

# ---- deps stage: compile native modules with a real toolchain ----
FROM node:20 AS deps
WORKDIR /app
COPY package*.json ./
RUN npm install --production

# ---- runtime stage ----
FROM node:20-slim
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY . .
RUN mkdir -p /data /var/log
EXPOSE 5000
CMD ["node", "server.js"]
