output "instance_url" {
  description = "Public HTTPS URL of the deployed challenge (API Gateway invoke URL). Always returns the stage URL; if image_tag/container_port were missing the URL 404s."
  value       = aws_apigatewayv2_stage.default.invoke_url
}

output "demo_credentials" {
  description = "Credentials list echoed from input for operator use."
  value       = var.credentials
  sensitive   = true
}
