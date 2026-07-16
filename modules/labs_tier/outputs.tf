output "alb_arn" {
  value = aws_lb.tier.arn
}

output "https_listener_arn" {
  value       = aws_lb_listener.https.arn
  description = "HTTPS:443 listener ARN. The spawner attaches per-lab host-header rules to this."
}

output "hostname_suffix" {
  value       = local.hostname_suffix
  description = "DNS suffix labs in this tier sit under. Default tier: labs_domain. Other tiers: <tier>.<labs_domain>."
}
