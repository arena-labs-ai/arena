output "role_arn" {
  description = "ARN of the deployer IAM role to assume when running terraform apply."
  value       = aws_iam_role.deployer.arn
}

output "policy_arn" {
  description = "ARN of the managed IAM policy (attach to other identities if needed)."
  value       = aws_iam_policy.deployer.arn
}
