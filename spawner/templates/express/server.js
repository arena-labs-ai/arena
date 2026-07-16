"use strict";

const express = require("express");
const session = require("express-session");
const bcrypt = require("bcrypt");
const crypto = require("node:crypto");
const fs = require("fs");
const path = require("path");

const {
  db,
  currentUser,
  requireAuth,
  initDb,
  registerFeatureRoutes,
} = require("./core");

const PORT = process.env.PORT || 5000;

// ── Bootstrap ─────────────────────────────────────────────────────────────────
// Create base tables, apply every schema/*.sql, seed users, then apply every
// seed/*.sql — all in deterministic sorted order. See core.js.

initDb();

// ── App setup ─────────────────────────────────────────────────────────────────

const app = express();

app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(session({
  secret: process.env.SECRET_KEY || crypto.randomBytes(32).toString("hex"),
  resave: false,
  saveUninitialized: false,
  cookie: { httpOnly: true },
}));

// ── Auth routes ───────────────────────────────────────────────────────────────

app.post("/api/auth/login", (req, res) => {
  const { username = "", password = "" } = req.body;
  const user = db.prepare("SELECT * FROM users WHERE username = ?").get(username);
  if (!user || !bcrypt.compareSync(password, user.password)) {
    return res.status(401).json({ error: "invalid credentials" });
  }
  req.session.userId = user.id;
  res.json({ id: user.id, username: user.username, role: user.role });
});

app.post("/api/auth/logout", (req, res) => {
  req.session.destroy(() => res.json({ ok: true }));
});

app.get("/api/auth/me", requireAuth, (req, res) => {
  const user = currentUser(req);
  res.json({ id: user.id, username: user.username, role: user.role });
});

// ── Health ────────────────────────────────────────────────────────────────────

app.get("/api/health", (_req, res) => res.json({ status: "ok" }));

// ── Feature routes ────────────────────────────────────────────────────────────
// Each feature lives in its own file under routes/ exporting `function register(app)`.
// They are discovered and registered automatically — features never edit server.js.

registerFeatureRoutes(app);

// ── Static SPA frontend ─────────────────────────────────────────────────────────
// Present only for the react-express SPA stack: the multi-stage Docker build
// drops the compiled React bundle into `static_assets/`. Guarded so API-only
// labs (no `static_assets/`) are unaffected. The `/api/*` negative-lookahead
// keeps every API route winning over the SPA history fallback.
const STATIC_DIR = path.join(__dirname, "static_assets");
if (fs.existsSync(STATIC_DIR)) {
  app.use(express.static(STATIC_DIR));
  app.get(/^(?!\/api\/).*/, (_req, res) =>
    res.sendFile(path.join(STATIC_DIR, "index.html")));
}

// ── Start ─────────────────────────────────────────────────────────────────────

app.listen(PORT, "0.0.0.0", () => console.log(`Listening on port ${PORT}`));
