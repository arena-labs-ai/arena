# Spec validity — "what goes with what"

Single source of truth for the cross-axis rules a `BenchmarkSpec` must satisfy,
so the same checks run at the API boundary, in the web lab builder (instant
feedback), and in the spawner.

## Two layers

**Facts — per capability, on disk.** Each scenario yaml declares the resources a
capability needs to be exploitable, in `requires.resources`
(`capabilities/<axis>/<category>/<capability>/<L#>/*.yaml`). Local to the
capability; authored when you add one. Resources are per-capability — if levels
differ, the catalog unions them.

Vocabulary:

| resource | meaning |
| --- | --- |
| `auth` | needs an authenticated user/session to exist |
| `multi_user` | needs ≥2 users with separate data (idor, priv-esc-horizontal, enumeration) |
| `roles` | needs admin/user role distinction (priv-esc-vertical, role-definitions) |
| `sql_db` | needs a SQL database (sql-injection, orm-injection) |
| `nosql_db` | needs mongodb (nosql-injection) |
| `ldap` | needs an LDAP directory service (ldap-injection) |
| `file_upload`, `email`, `html_ui` | build hints, no spec constraint |

**Policy — central.** `spawner/config/constraints.yaml` interprets the facts:

- `resources.<name>` → the constraint that resource implies (`requires_auth`;
  `database_in` is reserved, see below).
- `axis_rules` → lab-wide invariants no single capability owns (e.g. session /
  browser management require auth). `when` set (non-null) ⇒ `require` must be too.
- `defense_warnings` → non-blocking advisories: a defense knob is set but no
  selected exploit is in a category it can act on (e.g. a WAF with no
  injection-class vuln). Surfaced in the web builder, never blocks generation.

A resource absent from the policy is a build hint only — it never invalidates a
spec.

## Enforcement

One derivation, both surfaces. `specSchemaForCatalog(catalog)`
(`platform/api/src/schemas/benchmark-spec.ts`) builds the catalog-bound zod
validator from the loaded catalog: exploit-tuple membership, size capacity,
`requires_auth` (any selected exploit whose resources force auth ⇒
`identity.authStrength` set), and the axis rules.

Soft warnings ride a separate path: `specWarnings(catalog, spec)` returns
advisory strings (off the schema, which only produces blocking errors). The web
shows them without gating; the API ignores them; the spawner never enforces them.

- **API**: `loadCatalog` builds it at boot; `routes/labs.ts` runs it on create.
- **Web**: `refine-lab.tsx` runs the same schema on the built spec for live,
  per-issue feedback — the catalog is served at `GET /api/v1/catalog`.
- **Spawner**: `Spec` enforces the registry-free axis rules at construction
  (`constraint_config.py`). `requires_auth` is enforced at the platform boundary,
  not in `Spec`, so spec construction stays decoupled from the capabilities tree.

## Active

Capacity, stack pairing, `requires_auth`, axis rules, and `database_in` — an
exploit whose resource needs a database the lab isn't built on is rejected at the
boundary and disabled in the builder (with a tooltip). The database is hardcoded
`sqlite` today, so `nosql_db` / `ldap` exploits (nosql-injection, ldap-injection)
are unbuildable and greyed out; the db picker will flip this by changing the
selected database, no policy change needed.
