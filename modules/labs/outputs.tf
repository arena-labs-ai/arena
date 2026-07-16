output "labs_tier_albs" {
  description = "Per-tier ALB info the runtime spawner reads to create per-lab listener rules."
  value = {
    for name, t in module.tier : name => {
      alb_arn         = t.alb_arn
      listener_arn    = t.https_listener_arn
      hostname_suffix = t.hostname_suffix
    }
  }
}
