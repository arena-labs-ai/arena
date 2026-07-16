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

variable "backend_image_tag" {
  type        = string
  default     = ""
  description = "Full ECR image URI for the backend. Empty skips the backend task/service/NLB listener/integration."
}

variable "backend_port" {
  type        = number
  default     = 0
  description = "Port the backend container listens on. 0 (default) skips the backend task/service/NLB listener/integration."
}

variable "frontend_image_tag" {
  type        = string
  default     = ""
  description = "Full ECR image URI for the frontend SSR server. Empty skips the frontend task/service/NLB listener/integration."
}

variable "frontend_port" {
  type        = number
  default     = 0
  description = "Port the frontend SSR container listens on. 0 (default) skips the frontend task/service/NLB listener/integration."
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
  description = "Database backend: \"sqlite\" (embedded), \"postgres\", or \"mysql\". Non-sqlite runs the DB as a sidecar container alongside the backend."

  validation {
    condition     = contains(["sqlite", "postgres", "mysql"], var.database)
    error_message = "database must be one of: sqlite, postgres, mysql."
  }
}

variable "extra_services" {
  type        = list(string)
  default     = []
  description = "Additional sidecar services to run alongside the backend. Supported value: \"redis\"."
}
