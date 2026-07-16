# Terraform / OpenTofu Conventions

For OpenTofu (`.tf`) code in this repo.

## Variables vs. locals

| Use         | When                                                                  |
| ----------- | --------------------------------------------------------------------- |
| `variable`  | Per-deployment config the operator might change (region, domain name) |
| `local`     | Platform shape, the same for every deployment (WAF tier catalog, naming prefixes, lookup maps) |
| Module input | Wiring values from one module to another at the root                  |

Adding a new WAF tier, port, or tag scheme is a **code change**, not a config knob — keep it in a `local`. Reserve `variable` for things an operator legitimately overrides per environment.

## Remove unused variables and outputs

- If a variable's value is never read, delete it. Don't carry it as scaffolding for a future feature.
- Same for outputs — only expose what another module / root / external consumer actually reads. Module outputs are surface area; surface area you don't use is just noise.
- When you remove a variable, propagate the deletion through every caller and every module that passed it through.

## State and root layout

- Prefer **one TF root** per logical lifecycle. Don't split state without a real reason (different provider, different apply cadence, cross-account boundary). Splitting forces `terraform_remote_state` or AWS data-source-by-tag workarounds; both are smells.
- Shared backend config follows the convention `ares-tofu-state-<ACCOUNT_ID>-<REGION>` (bucket), `ares-tofu-locks` (lock table). CI resolves the account id at runtime via `aws sts get-caller-identity` (see `.github/actions/tofu-setup/`); locally, copy `/backend-common.tfbackend.example` to `/backend-common.tfbackend` and fill in your account id. Per-root state key is set at init time via `-backend-config="key=..."`.
- Keycloak is rightly its own root: the `keycloak/keycloak` provider needs a running Keycloak to introspect, which only exists after the platform applies. Without that forcing function, stay in the main root.

## Module composition

- Pass values from one module to another via explicit module outputs, not by re-reading state across roots.
- Per-lab / per-tenant resources don't belong in TF. They belong in a runtime spawner that mutates listener rules and target groups at request time. TF owns the long-lived shape.

## Comments

Follow the same rule as the rest of the repo: comment only the non-obvious *why*. Don't narrate what a block of HCL does — the resource name and arguments already do that. Keep comments for:

- Constraints from AWS (e.g. WAFv2 log groups must be prefixed `aws-waf-logs-`).
- Constraints from the design that aren't visible at the call site (e.g. "fixed-response 404, never leak ALB DNS").
- The reason a value looks weird (e.g. why a particular SSL policy or rule priority).

## Formatting and validation

- `tofu fmt -recursive` before committing. CI doesn't yet enforce this, but it should converge.
- `tofu validate` after non-trivial changes. `tofu init -backend=false` is enough to validate without touching state.
- Don't commit `.terraform/`. `.terraform.lock.hcl` **is** committed — it pins provider versions.

## CI

- Plan runs on PR. Apply runs on push to `main` only.
- One workflow per root. Add a job when adding a new root.
- AWS auth is OIDC-federated via `aws-actions/configure-aws-credentials`. Never embed long-lived keys.

## Tags

- `default_tags` on the provider for repo-wide tags (e.g. `Project = "arena"`).
- Module-level merges for resource-specific tags (e.g. `Tier = var.tier_name`).
- Don't repeat the same merge call on every resource — pull it into a `local.tags` once per module.
