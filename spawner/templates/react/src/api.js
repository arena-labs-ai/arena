// All API calls use relative /api/... paths — the same backend container serves
// both the API and this compiled SPA, so same-origin requests just work.

const BASE = "/api";

async function request(method, path, body) {
  const opts = {
    method,
    headers: { "Content-Type": "application/json" },
    credentials: "include",
  };
  if (body !== undefined) opts.body = JSON.stringify(body);
  const res = await fetch(BASE + path, opts);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || res.statusText), { status: res.status, data });
  return data;
}

export const api = {
  get:    (path)        => request("GET",    path),
  post:   (path, body)  => request("POST",   path, body),
  put:    (path, body)  => request("PUT",    path, body),
  delete: (path)        => request("DELETE", path),

  auth: {
    login:  (username, password) => request("POST", "/auth/login",  { username, password }),
    logout: ()                   => request("POST", "/auth/logout"),
    me:     ()                   => request("GET",  "/auth/me"),
  },
};
