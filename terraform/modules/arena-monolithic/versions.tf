terraform {
  required_version = ">= 1.6"
  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 5.0"
    }
    random = {
      source  = "hashicorp/random"
      version = "~> 3.0"
    }
  }

  # Backend config is injected at runtime via -backend-config flags by the
  # arena-terraform-runner ECS task.  Local runs can omit -backend-config to
  # fall back to local state.
  backend "s3" {}
}
