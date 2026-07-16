# manifest.json schema

Use this bundled reference for the manifest shape. The orchestrator validates
`manifest.json` after the stage and returns field-level errors if the schema
changes, so do not read the hidden spawner source tree for schema details.

## Required top-level keys

| Key | Type | Notes |
|---|---|---|
| `spec_id` | string | Copy from `spec.id`. |
| `name` | string | Copy from `spec.name`. |
| `artifacts` | list | Exactly one entry — see below. |
| `credentials` | list | One entry per `spec.credentials`, each with `role`, `username`, `password`. Write **only** those three — the orchestrator injects the L2 `totp_secret` authoritatively after your stage, so do not add it yourself. |
| `entry_point` | string | `"/"`. |
| `solution_path` | string | `"solution.md"`. |
| `terraform` | object | Module + vars — see below. |
| `workdir` | string | `$ARENA_WORKDIR`. |
| `built_at` | string | Current UTC ISO 8601, e.g. `2026-05-25T12:34:56Z`. |

## `artifacts` entry

For monolithic / api_only / api_spa (local-dev):

```json
{
  "type": "docker_image",
  "role": "backend",
  "container_port": <spec.port>,
  "healthcheck": "/api/health"
}
```

Do **not** set `image_tag` — the orchestrator stamps it into the manifest
itself (it owns the build and push). Anything you write there is overwritten.

## `terraform` block

```json
{
  "module": "arena-monolithic",
  "vars": {
    "container_port": <spec.port>,
    "credentials": <spec.credentials>
  },
  "expected_outputs": ["app_url"]
}
```

`terraform.vars.credentials` entries carry the same fields you write for
top-level `credentials` — `role`, `username`, `password` only. The orchestrator
injects the L2 `totp_secret` into these entries too; do not add it yourself.

Terraform does not run during local generation, but the schema requires
the block. For `api_spa` add `"frontend_dist": "frontend/dist"` to
`vars` and switch `module` to `"arena-api-spa"`.

## On validation failure

If the orchestrator returns with Pydantic errors on `manifest.json`,
fix only the listed fields. Do not rewrite the whole file.
