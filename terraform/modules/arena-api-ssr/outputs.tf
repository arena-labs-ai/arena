output "instance_url" {
  description = "Public HTTPS URL of the deployed challenge (API Gateway invoke URL). Routes / to frontend SSR and /api/* to backend when each is deployed."
  value       = aws_apigatewayv2_stage.default.invoke_url
}

output "demo_credentials" {
  description = "Credentials list echoed from input for operator use."
  value       = var.credentials
  sensitive   = true
}
