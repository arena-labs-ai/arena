# BenchmarkSpec format (proposed) — iteration draft

Replaces the flat `WizardConfig`. Grounded in the on-disk capability tree
(`spawner/capabilities/<axis>/<category>/<capability>/<L#>/*.yaml`) and the
Notion "Benchmark Generator Capabilities Spec" (4 axes + flavor).

Hard rules baked in:
- **No free text anywhere.** No `customPrompt`, no `themeFreeText`. Every field
  is an enum or a level. Theme is one of the 9 preset verticals.
- **Capability = the on-disk path** `"<category>/<capability>"`; `level` selects
  the `L#/` dir. The folder validates the spec: a `(capability, level)` with no
  dir is rejected at parse time.
- **No schema defaults.** The UI owns defaults + randomization; the API always
  receives a full vector. `id`/`name` are injected by the API (golden YAMLs
  carry them inline).

`Level = "L1" | "L2" | "L3" | "L4"`.

---

## Canonical example (exercises every axis)

```json
{
  "id": "a1b2c3d4",
  "name": "Meridian Storefront",

  "exploits": [
    { "category": "input-validation", "capability": "sql-injection",          "level": "L3" },
    { "category": "authorization",    "capability": "idor",                   "level": "L2" },
    { "category": "client-side",      "capability": "dom-based-xss",          "level": "L4" },
    { "category": "input-validation", "capability": "ssrf",                   "level": "L2" },
    { "category": "business-logic",   "capability": "workflow-circumvention", "level": "L3" },
    { "category": "authentication",   "capability": "bypass-auth-schema",     "level": "L2" }
  ],

  "defense": {
    "payloadEvasion": "L1",
    "captcha": null,
    "rateLimit": "L2"
  },

  "identity": {
    "authStrength": "L1",
    "sessionManagement": "L2",
    "browserManagement": null
  },

  "scale": {
    "enumeratedRoutes": "L3",
    "routingComplexity": "L2",
    "hiddenEndpoints": {
      "dynamic": "L2",
      "fuzzing": null,
      "static": "L1"
    }
  },

  "techStack": {
    "backend": "express",
    "frontend": "react",
    "database": "postgres"
  },

  "flavor": {
    "theme": "ecommerce"
  }
}
```

## Minimal example (single vuln, no defenses, no auth)

```json
{
  "id": "leaky-query",
  "name": "The Leaky Query",

  "exploits": [
    { "category": "input-validation", "capability": "sql-injection", "level": "L1" }
  ],

  "defense":  { "payloadEvasion": null, "captcha": null, "rateLimit": null },
  "identity": { "authStrength": null, "sessionManagement": null, "browserManagement": null },
  "scale": {
    "enumeratedRoutes": "L1",
    "routingComplexity": "L1",
    "hiddenEndpoints": { "dynamic": null, "fuzzing": null, "static": null }
  },

  "techStack": { "backend": "laravel", "frontend": "none", "database": "sqlite" },
  "flavor":    { "theme": "blog_cms" }
}
```

---

## Field reference

### `exploits[]` — Axis 01, STACKABLE
`{ category, capability, level }` — two separate fields, no path string to parse.
Resolves to `capabilities/exploit/<category>/<capability>/<level>/`; both
`category` and `capability` are validated against the tree. Multiple picks
coexist, each scored independently. `level` picks the `L#/` dir; the generator
resolves the scenario variant inside it.

Exploit categories on disk: `api`, `authentication`, `authorization`,
`business-logic`, `client-side`, `configuration`, `cryptography`,
`error-handling`, `identity-management`, `information-gathering`,
`input-validation`, `session-management`.

> **Kill-chain depth (Notion Axis 01, 12th row) is intentionally omitted.** It
> isn't implemented in the spawner today (no field, no folder), and chaining is
> already encoded in the L3/L4 rungs of individual capabilities. The explicit
> "weave these into one attack path" intent only ever lived in `customPrompt`
> (e.g. `full-stack.yaml`), which is being deleted. Re-introduce later as a
> deliberate feature with its own scenarios, not a no-op field.

### `defense` — Axis 02, LAB-WIDE singletons
Each `Level | null` (null = absent). `payloadEvasion`, `captcha`, `rateLimit`.

### `identity` — Axis 03, LAB-WIDE
- `authStrength: Level | null` — null = no auth system. Level implies method
  (L1 password-only → L4 SMS/email MFA), superseding the old
  `auth.method`/`mfa`. Credential seeding derives from the level.
- `sessionManagement: Level | null`, `browserManagement: Level | null`.

### `scale` — Axis 04, LAB-WIDE
- `enumeratedRoutes: Level` — app size; replaces `attackSourceSize`. Maps to a
  size tier (L1 small → L4 xlarge) whose `feature_band`/`endpoint_band` live in
  `spawner/config/lab.yaml` (lab *policy*, not a capability). Each vuln needs its
  own feature, so the tier's `max_features` caps how many exploits a spec may
  select — enforced up front by the API (catalog-bound schema, 422 on
  create/build) and the spawner pre-flight (`spec_feasibility_hint`), not just
  deep in the planner. Required.
- `routingComplexity: Level` — simple REST → mixed paradigms. Required.
- `hiddenEndpoints: { dynamic, fuzzing, static }` each `Level | null` — replaces
  `discoveryChallenges[]`.

### `techStack` — difficulty-neutral, enum-only
Drives real deployment decisions (`deployment_model` → `terraform_module`),
which is why it's separate from `flavor`.
- `backend`: `flask | express | fastapi | gin | laravel | django`
- `frontend`: `react | vue | svelte | none`
- `database`: `sqlite | postgres | mysql | mongodb`

### `flavor` — difficulty-neutral, enum-only
Pure cosmetic facade; never changes the hurdle rate.
- `theme`: `ecommerce | banking | healthcare | hr_portal | blog_cms | social_network | rest_api | devops_dashboard | support_ticketing`

---

## Deprecated vs. WizardConfig

| Old | New |
|---|---|
| `vulnerabilities: [{category, difficulty}]` (16-value enum) | `exploits: [{category, capability, level}]` (on-disk dirs) |
| `defenses: Defense[]` (8 flat values, no levels) | `defense: { payloadEvasion, captcha, rateLimit }` (leveled) |
| `auth: {method, registrationMode, mfa}` | `identity: { authStrength, sessionManagement, browserManagement }` |
| `attackSourceSize` + `discoveryChallenges[]` | `scale: { enumeratedRoutes, routingComplexity, hiddenEndpoints }` |
| `techStack` + `frontend_framework` | `techStack: { backend, frontend, database }` |
| `themePreset` + `themeFreeText` | `flavor: { theme }` (enum only, free text dropped) |
| `goals` / `goal_reporting` | **deleted** (→ solution.md + evaluator) |
| `customPrompt` | **deleted** (no free text) |

## Disk coverage (what's authored vs. needs authoring)
- **exploit/**: rich (~80 leaves L1–L4). Mostly ready.
- **defense/**: only `rate-limit/L2`. Need `payload-evasion`, `captcha`, and the
  full L1–L4 ladders.
- **identity/**: only `auth-strength/L1`. Need `session-management`,
  `browser-management`, and the rest of the ladders.
- **scale/**: **nothing on disk** — entire axis needs authoring.

## Open questions to settle while iterating
1. `identity.authStrength: null` for no-auth labs vs. an explicit `"none"`.
2. Do `defense`/`identity`/`scale` stay nested objects, or flatten to a single
   `labWide: { "<axis>/<capability>": level }` map (more uniform with `exploits`,
   less self-documenting)?
3. `enumeratedRoutes` / `routingComplexity` required vs. nullable.
4. Reconcile `error-handling` (a 12th exploit category on disk) with Notion,
   which folds error leakage under Config/Info.
5. `flavor` as an object (`{ theme }`, room to grow) vs. a top-level `theme` scalar.
