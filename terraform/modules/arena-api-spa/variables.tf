variable "spec_id" {
  type        = string
  default     = ""
  description = "Spec slug (e.g. \"blind-echo\"). Combined with challenge_id to form unique resource names. Empty falls back to a random-suffixed name."
}

variable "challenge_id" {
  type        = string
  description = "Instance name for this deployment. Combined with spec_id to form unique resource names. Empty falls back to a random-suffixed name."
}

variable "image_tag" {
  type        = string
  description = "Full ECR image URI for the backend. Empty skips the ECS task/service/NLB/integration."
}

variable "container_port" {
  type        = number
  default     = 5000
  description = "Port the backend container listens on. 0 (default) skips the ECS task/service/NLB/integration."
}

variable "healthcheck_path" {
  type        = string
  default     = "/api/health"
  description = "HTTP path on the backend that returns 2xx when healthy."
}

variable "frontend_dist" {
  type        = string
  default     = ""
  description = "Local path to the built frontend static assets directory. Empty skips the S3 upload."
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
