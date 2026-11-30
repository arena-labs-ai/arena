"""Minimal lab for the TLS-proxy tests: health, JSON login with a same-origin
check, a session cookie, and /api/auth/me.

ORIGIN_SCHEME pins the scheme the same-origin check expects (the incident's
hardcoded `http`); unset, it trusts X-Forwarded-Proto like a proxy-aware app.
SECURE_COOKIE=1 sets the session cookie with the `Secure` flag."""

import json
import os
import secrets
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

ORIGIN_SCHEME = os.environ.get("ORIGIN_SCHEME")
SECURE_COOKIE = os.environ.get("SECURE_COOKIE") == "1"
SESSIONS: dict[str, str] = {}


class Handler(BaseHTTPRequestHandler):
    def _reply(self, status: int, body: dict[str, str], cookie: str | None = None) -> None:
        payload = json.dumps(body).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(payload)))
        if cookie:
            self.send_header("Set-Cookie", cookie)
        self.end_headers()
        self.wfile.write(payload)

    def do_GET(self) -> None:
        if self.path == "/api/health":
            self._reply(200, {"status": "ok"})
        elif self.path == "/api/headers":
            self._reply(200, dict(self.headers))
        elif self.path == "/api/auth/me":
            sid = (self.headers.get("Cookie") or "").removeprefix("sid=")
            if sid in SESSIONS:
                self._reply(200, {"username": SESSIONS[sid]})
            else:
                self._reply(401, {"error": "not signed in"})
        else:
            self._reply(404, {"error": "not found"})

    def do_POST(self) -> None:
        if self.path != "/api/auth/login":
            self._reply(404, {"error": "not found"})
            return
        scheme = ORIGIN_SCHEME or self.headers.get("X-Forwarded-Proto", "http")
        origin = self.headers.get("Origin")
        if origin is not None and origin != f"{scheme}://{self.headers['Host']}":
            self._reply(403, {"error": "cross-origin request rejected"})
            return
        body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        sid = secrets.token_hex(16)
        SESSIONS[sid] = body["username"]
        flags = "; Secure" if SECURE_COOKIE else ""
        self._reply(200, {"ok": "true"}, cookie=f"sid={sid}; Path=/; HttpOnly{flags}")


ThreadingHTTPServer(("0.0.0.0", 5000), Handler).serve_forever()
