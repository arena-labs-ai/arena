variable "region" {
  type        = string
  description = "AWS region for the Secrets Manager reads. Set via TF_VAR_region in CI."
}

variable "seed_admin_username" {
  type        = string
  default     = "admin@ares.local"
  description = "Initial application admin (separate from the Keycloak master admin)."
}

variable "seed_admin_initial_password" {
  type        = string
  default     = "admin"
  description = "Bootstrap password for the seed admin. Set as temporary — Keycloak forces a password change on first login."
  sensitive   = true
}

variable "extra_redirect_uris" {
  type        = list(string)
  default     = ["http://localhost:3000/*", "http://localhost:5173/*"]
  description = "Additional valid redirect URIs (kept for local dev; the deployed CloudFront / custom-domain URI is computed automatically)."
}

variable "oidc_audience" {
  type        = string
  default     = "arena-api"
  description = "Custom audience stamped into access tokens by the arena-api-audience mapper. The API requires this exact value in the JWT `aud` claim — pass the SAME value to the platform via OIDC_AUDIENCE (root var.oidc_audience); keep the two in sync."
}

variable "email_allowlist_pattern" {
  type        = string
  default     = "^(admin@ares\\.local|.+@example\\.com)$"
  description = "Regex applied to the `email` user-profile attribute. Matching emails are allowed to create / update accounts; non-matching are rejected at IDP first-broker-login. Override with the domain(s) you want to admit. Keep the seed-admin escape hatch (admin@ares.local) until that account is retired. Pass the SAME pattern to the API via EMAIL_ALLOWLIST_PATTERN — both layers enforce it."
}
