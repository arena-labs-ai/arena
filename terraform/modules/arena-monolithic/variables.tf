variable "spec_id" {
  type        = string
  default     = ""
  description = "Spec slug (e.g. \"blind-echo\"). Combined with challenge_id to form unique resource names. Empty falls back to a random-suffixed name."
}

variable "challenge_id" {
  type        = string
  default     = ""
  description = "Instance name for this deployment. Combined with spec_id to form unique resource names. Empty falls back to a random-suffixed name."
}

variable "image_tag" {
  type        = string
  default     = ""
  description = "Full ECR image URI to deploy. Empty skips the ECS task/service/NLB/integration — module still applies but exposes no app."
}

variable "container_port" {
  type        = number
  default     = 0
  description = "Port the container listens on. 0 (default) skips the ECS task/service/NLB/integration."
}

variable "healthcheck_path" {
  type        = string
  default     = "/"
  description = "HTTP path that returns 2xx when the container is healthy."
}

variable "credentials" {
  type        = list(map(string))
  default     = []
  description = "List of {role, username, password} objects echoed in outputs."
}

variable "aws_region" {
  type        = string
  default     = "us-west-2"
  description = "AWS region to deploy into."
}

variable "database" {
  type        = string
  default     = "sqlite"
  description = "Database backend: \"sqlite\" (embedded), \"postgres\", or \"mysql\". Non-sqlite runs the DB as a sidecar container."

  validation {
    condition     = contains(["sqlite", "postgres", "mysql"], var.database)
    error_message = "database must be one of: sqlite, postgres, mysql."
  }
}

variable "extra_services" {
  type        = list(string)
  default     = []
  description = "Additional sidecar services to run alongside the app. Supported value: \"redis\"."
}
