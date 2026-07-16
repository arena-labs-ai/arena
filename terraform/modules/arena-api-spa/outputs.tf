output "instance_url" {
  description = "API Gateway URL — single public entry point. / serves the S3 frontend; /api routes to the backend (when deployed)."
  value       = aws_apigatewayv2_stage.default.invoke_url
}

output "demo_credentials" {
  description = "Credentials list echoed from input for operator use."
  value       = var.credentials
  sensitive   = true
}

output "s3_bucket" {
  description = "Name of the S3 bucket where the frontend assets are deployed."
  value       = aws_s3_bucket.frontend.id
}

output "backend_service_url" {
  description = "Internal NLB DNS name for the backend service. Empty when the backend isn't deployed."
  value       = length(aws_lb.this) > 0 ? "http://${aws_lb.this[0].dns_name}" : ""
}
