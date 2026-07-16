provider "aws" {
  region = var.region
  default_tags {
    tags = var.tags
  }
}

# CloudFront requires its ACM cert in us-east-1. Always declared so child
# modules can receive it via configuration_aliases even when not instantiated.
provider "aws" {
  alias  = "us_east_1"
  region = "us-east-1"
  default_tags {
    tags = var.tags
  }
}

module "platform" {
  source = "./modules/platform"
  providers = {
    aws           = aws
    aws.us_east_1 = aws.us_east_1
  }
  name                         = var.name
  domain                       = var.platform_domain
  email_allowlist_pattern      = var.email_allowlist_pattern
  oidc_audience                = var.oidc_audience
  protect_databases            = var.protect_databases
  skip_database_final_snapshot = var.skip_database_final_snapshot
  tags                         = var.tags
}

module "labs" {
  count  = var.labs_domain == "" ? 0 : 1
  source = "./modules/labs"

  labs_domain       = var.labs_domain
  vpc_id            = module.platform.vpc_id
  public_subnet_ids = module.platform.public_subnet_ids
  tags              = var.tags
}

module "cost_monitoring" {
  source = "./modules/cost_monitoring"

  name               = var.name
  monthly_budget_usd = var.monthly_budget_usd
  alert_emails       = var.cost_alert_emails
  tags               = var.tags
}

output "url" {
  value       = module.platform.url
  description = "Public HTTPS URL of the platform — bookmark this."
}

output "dns_name_servers" {
  value       = module.platform.dns_name_servers
  description = "Hosted-zone NS records. Empty unless var.platform_domain is set."
}

output "labs_tier_albs" {
  value       = length(module.labs) == 0 ? {} : module.labs[0].labs_tier_albs
  description = "Per-tier ALB info the runtime spawner reads. Empty until var.labs_domain is set."
}
