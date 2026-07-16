variable "aws_region" {
  type    = string
  default = "us-west-2"
}

variable "anthropic_key_secret_name" {
  type        = string
  default     = "ares/anthropic-api-key"
  description = "Secrets Manager secret name holding the Anthropic API key (must exist before apply)."
}

variable "map_migrated_ssm_param" {
  type        = string
  default     = "/ares/map-migrated-tag"
  description = "SSM parameter name whose value is the AWS MAP agreement tag (map-migrated) applied to the Bedrock inference profiles. Value lives in SSM; must exist before apply."
}

variable "logfire_token_secret_name" {
  type        = string
  default     = "ares/logfire-token"
  description = "Secrets Manager secret name holding the Logfire write token (must exist before apply)."
}

variable "web_origins" {
  type = list(string)
  # Committed so the CORS rule is created by the bare `terraform apply` in
  # control-plane-apply.yml (no -var/tfvars) — otherwise browser report uploads
  # are CORS-blocked in prod. Empty disables the CORS rule.
  default     = ["http://localhost:3000", "https://arena-labs.ai"]
  description = "Web app origin(s) allowed to PUT report uploads directly to the control bucket via presigned URLs (CORS)."
}

# ── Spawner EC2 capacity (docker-in-docker) ───────────────────────────────────

variable "spawner_instance_type" {
  type    = string
  default = "c5.2xlarge"
  # The spawner task reserves 2 vCPU / 4 GB. A c5.xlarge (4 vCPU / 8 GB) registers
  # only ~7.7 GB to ECS, so a single 4 GB task left too little memory for a second
  # and concurrent builds failed to place with `RESOURCE:MEMORY`. c5.2xlarge
  # (8 vCPU / 16 GB) fits 2 tasks per instance with the same per-task build headroom.
  description = "EC2 instance type backing the spawner ECS capacity provider (8 vCPU / 16 GB fits 2 spawner tasks plus build headroom)."
}

variable "spawner_asg_max_size" {
  type    = number
  default = 4
  # With 2 tasks per c5.2xlarge instance, 4 instances support up to 8 concurrent
  # spawner runs. Managed scaling (target_capacity 100) packs instances fully and
  # scales out only as far as this ceiling, then back to min on idle.
  description = "Maximum number of EC2 instances in the spawner Auto Scaling Group."
}

variable "spawner_volume_size_gb" {
  type        = number
  default     = 100
  description = "Root EBS volume size (GiB) for spawner instances — docker image layers and build contexts are large."
}

variable "spawner_use_baked_ami" {
  type    = bool
  default = false
  # Two-step rollout (avoids a chicken-and-egg on first apply, when no baked AMI
  # exists yet): (1) apply with this `false` — the Image Builder pipeline is
  # created and the ASG keeps booting from the stock ECS-optimized AMI; (2) run
  # the pipeline once (`aws imagebuilder start-image-pipeline-execution`) to
  # produce the first `arena-spawner-baked-*` AMI; (3) flip this to `true` and
  # apply — the launch template now boots from the baked AMI, with the spawner
  # image and template base images already in the local docker store.
  description = "When true, the spawner ASG boots from the latest EC2 Image Builder baked AMI (spawner image pre-pulled) instead of the stock ECS-optimized AMI."
}

variable "spawner_ami_build_instance_type" {
  type        = string
  default     = "m5.large"
  description = "Instance type used by the Image Builder pipeline to bake the spawner AMI (only runs during a bake, then terminates)."
}
