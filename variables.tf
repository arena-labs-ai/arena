variable "region" {
  type        = string
  description = "Primary AWS region for the platform stack. Set via TF_VAR_region in CI. ACM for CloudFront is always us-east-1 regardless of this value."
}

variable "name" {
  type    = string
  default = "ares"
  # ForceNew on several resources (RDS, secrets), so keep it stable per env.
  description = "Resource name prefix."
}

variable "protect_databases" {
  type        = bool
  default     = true
  description = "Enable deletion protection on the platform databases."
}

variable "skip_database_final_snapshot" {
  type        = bool
  default     = false
  description = "Skip final RDS snapshots when databases are deleted. Enable only for disposable environments."
}

variable "platform_domain" {
  type        = string
  default     = "arena-labs.ai"
  description = "Custom apex domain for the platform (CloudFront). Empty disables the CF custom domain and serves on the default *.cloudfront.net URL. Zone must already exist in Route53."
}

variable "labs_domain" {
  type        = string
  default     = "punkhazard.click"
  description = "Registrable domain for untrusted lab instances. MUST be a different eTLD+1 from var.platform_domain — the cross-origin trust boundary depends on it. Empty disables the labs module entirely."

  validation {
    condition     = var.labs_domain == "" || var.labs_domain != var.platform_domain
    error_message = "labs_domain must differ from platform_domain when set. TF can't enforce eTLD+1 distinctness — that's on the operator."
  }
}

variable "email_allowlist_pattern" {
  type        = string
  default     = "^(admin@ares\\.local|.+@example\\.com)$"
  description = "Regex the API applies to the JWT `email` claim — non-matching tokens get 403. Mirrors the same-named var in `keycloak/variables.tf`. TODO: retire once we trust the Keycloak user_profile validator as the sole gate."
}

variable "oidc_audience" {
  type        = string
  default     = "arena-api"
  description = "Audience the API requires in the JWT `aud` claim (OIDC_AUDIENCE on the api task). Must match the audience Keycloak stamps — mirrors the same-named var in `keycloak/variables.tf`; keep the two in sync."
}

variable "tags" {
  type = map(string)
  default = {
    Project = "arena"
  }
}

variable "monthly_budget_usd" {
  type        = string
  description = "Monthly AWS cost budget cap, in USD. Alert thresholds are percentages of this. Set via TF_VAR_monthly_budget_usd in CI."
}

variable "cost_alert_emails" {
  type        = list(string)
  description = "Recipients of AWS budget and cost-anomaly alerts. Set via TF_VAR_cost_alert_emails in CI (JSON list, e.g. '[\"a@x.com\",\"b@y.com\"]')."
}
