# WAF tiers are part of the platform's shape, not per-deployment config.
# Adding a tier is a code change. The literal name `default` is special —
# it owns the labs apex and bare wildcard.
locals {
  waf_tiers = {
    default = {
      description         = "No WAF. Most labs."
      default_action      = "allow"
      managed_rule_groups = []
    }
    shielded = {
      description    = "AWS managed Common + SQLi rule sets."
      default_action = "allow"
      managed_rule_groups = [
        { name = "AWSManagedRulesCommonRuleSet", vendor_name = "AWS", priority = 1, override_action = "none" },
        { name = "AWSManagedRulesSQLiRuleSet", vendor_name = "AWS", priority = 2, override_action = "none" },
      ]
    }
  }
}

data "aws_route53_zone" "labs" {
  name = var.labs_domain
}

module "tier" {
  for_each    = local.waf_tiers
  source      = "../labs_tier"
  tier_name   = each.key
  tier_config = each.value

  labs_domain       = var.labs_domain
  zone_id           = data.aws_route53_zone.labs.zone_id
  vpc_id            = var.vpc_id
  public_subnet_ids = var.public_subnet_ids

  tags = var.tags
}
