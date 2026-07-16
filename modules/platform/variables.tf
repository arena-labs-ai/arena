variable "name" {
  type        = string
  description = "Physical resource name prefix. Keep stable until data-bearing resources are migrated."
}

variable "domain" {
  type        = string
  default     = ""
  description = "Custom apex domain. Empty = serve on the default CloudFront URL. When set, the hosted zone must already exist in Route53."
}

variable "email_allowlist_pattern" {
  type        = string
  description = "Passed through to the api ECS task as EMAIL_ALLOWLIST_PATTERN. TODO: retire once we trust the Keycloak user_profile validator as the sole gate."
}

variable "oidc_audience" {
  type        = string
  description = "Passed through to the api ECS task as OIDC_AUDIENCE — the audience it requires in the JWT `aud` claim. Must match the audience Keycloak stamps."
}

variable "protect_databases" {
  type        = bool
  description = "Enable deletion protection on the platform databases."
}

variable "skip_database_final_snapshot" {
  type        = bool
  description = "Skip final RDS snapshots when databases are deleted."
}

variable "tags" {
  type    = map(string)
  default = {}
}
