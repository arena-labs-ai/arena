"use strict";

// Shared core for the Express app: the DB singleton, auth helpers, and the
// fragment loaders that auto-discover per-feature routes / schema / seed.
//
// Both `server.js` and every per-feature route fragment under `routes/` require
// from here. `core` never requires `server`, so there is no circular import:
// fragments do `const { db, requireAuth } = require("../core");`.

const Database = require("better-sqlite3");
const bcrypt = require("bcrypt");
const fs = require("fs");
const path = require("path");

const APP_DIR = __dirname;
const DB_PATH = process.env.DB_PATH || "/data/app.db";

// ── Database ──────────────────────────────────────────────────────────────────

fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
const db = new Database(DB_PATH);
db.pragma("journal_mode = WAL");

function _applySqlDir(subdir) {
  // Run every `*.sql` file in APP_DIR/<subdir> in sorted (deterministic) order.
  // Feature fragments own one file each (e.g. schema/orders.sql); `_base.sql`
  // sorts first so the skeleton's base tables/seed land before feature ones.
  const dir = path.join(APP_DIR, subdir);
  if (!fs.existsSync(dir)) return;
  const files = fs
    .readdirSync(dir)
    .filter((f) => f.endsWith(".sql"))
    .sort();
  for (const f of files) {
    const script = fs.readFileSync(path.join(dir, f), "utf8");
    if (script.trim()) db.exec(script);
  }
}

function initDb() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id       INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT    UNIQUE NOT NULL,
      password TEXT    NOT NULL,
      role     TEXT    NOT NULL DEFAULT 'user'
    )
  `);
  // Feature tables: each feature owns schema/<feature>.sql
  _applySqlDir("schema");
  // User seed is written by the skeleton (it needs bcrypt password hashing, so
  // it lives below as a single-writer step that runs before feature seeds).
  seedUsers();
  // Feature seed data: each feature owns seed/<feature>.sql
  _applySqlDir("seed");
}

function seedUsers() {
  // Overridden/filled by the skeleton stage with INSERT OR IGNORE statements.
  // Default is a no-op so an unscaffolded template still boots.
  // --- AGENT (skeleton): seed users below ---
  // Use: bcrypt.hashSync("plaintext", 10)
  // db.prepare("INSERT OR IGNORE INTO users (username, password, role) VALUES (?, ?, ?)")
  //   .run("admin@example.com", bcrypt.hashSync("Admin123!", 10), "admin");
}

// ── Auth helpers ──────────────────────────────────────────────────────────────

function currentUser(req) {
  if (!req.session.userId) return null;
  return db.prepare("SELECT * FROM users WHERE id = ?").get(req.session.userId) || null;
}

function requireAuth(req, res, next) {
  if (!currentUser(req)) return res.status(401).json({ error: "unauthorized" });
  next();
}

// ── Fragment loaders ──────────────────────────────────────────────────────────

function registerFeatureRoutes(app) {
  // Require every routes/<feature>.js and call its register(app).
  // Each feature owns one file that exports `function register(app) { ... }`.
  // Loaded in sorted order; files starting with `_` are skipped. Features
  // never edit server.js.
  const routesDir = path.join(APP_DIR, "routes");
  if (!fs.existsSync(routesDir)) return;
  const files = fs
    .readdirSync(routesDir)
    .filter((f) => f.endsWith(".js") && !f.startsWith("_"))
    .sort();
  for (const f of files) {
    const register = require(path.join(routesDir, f));
    if (typeof register === "function") register(app);
  }
}

module.exports = {
  db,
  currentUser,
  requireAuth,
  initDb,
  registerFeatureRoutes,
};
