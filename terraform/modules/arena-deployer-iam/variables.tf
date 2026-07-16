variable "trusted_principals" {
  type        = list(string)
  description = "IAM principal ARNs allowed to assume the deployer role (users, roles, or AWS account roots)."
}

variable "ecr_repository_arn" {
  type        = string
  description = "ARN of the pre-existing ECR repository used for challenge images (e.g. arn:aws:ecr:us-east-2:123456789012:repository/ares/challenge)."
}

variable "name" {
  type        = string
  default     = "arena-deployer"
  description = "Name prefix for the IAM role and policy."
}
