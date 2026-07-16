module "network" {
  source = "./network"
  name   = var.name
  tags   = var.tags
}

module "edge" {
  source            = "./edge"
  name              = var.name
  vpc_id            = module.network.vpc_id
  public_subnet_ids = module.network.public_subnet_ids
  tags              = var.tags
}

module "cdn" {
  source              = "./cdn"
  name                = var.name
  alb_dns_name        = module.edge.alb_dns_name
  aliases             = var.domain == "" ? [] : [var.domain]
  acm_certificate_arn = var.domain == "" ? "" : module.dns[0].certificate_arn
  tags                = var.tags
}

module "dns" {
  count  = var.domain == "" ? 0 : 1
  source = "./dns"
  providers = {
    aws           = aws
    aws.us_east_1 = aws.us_east_1
  }
  domain                    = var.domain
  cloudfront_domain_name    = module.cdn.domain_name
  cloudfront_hosted_zone_id = module.cdn.hosted_zone_id
  tags                      = var.tags
}

locals {
  public_url = var.domain == "" ? module.cdn.url : "https://${var.domain}"
}

module "data" {
  source                       = "./data"
  name                         = var.name
  vpc_id                       = module.network.vpc_id
  private_subnet_ids           = module.network.private_subnet_ids
  protect_databases            = var.protect_databases
  skip_database_final_snapshot = var.skip_database_final_snapshot
  tags                         = var.tags
}

resource "aws_secretsmanager_secret" "database_url" {
  name = "${var.name}/db/url"
  tags = var.tags
}

resource "aws_secretsmanager_secret_version" "database_url" {
  secret_id = aws_secretsmanager_secret.database_url.id
  # sslmode=require: RDS Postgres rejects unencrypted connections (pg_hba.conf
  # has no entry for `no encryption`). postgres-js reads sslmode from the URL.
  secret_string = format(
    "postgres://%s:%s@%s:%d/%s?sslmode=require",
    module.data.username,
    module.data.password,
    module.data.endpoint,
    module.data.port,
    module.data.database_name,
  )
}

# Out-of-band so the password never enters TF state or plan output.
data "aws_secretsmanager_secret" "keycloak_admin_password" {
  name = "${var.name}/keycloak/admin-password"
}

module "services" {
  source                             = "./services"
  name                               = var.name
  vpc_id                             = module.network.vpc_id
  private_subnet_ids                 = module.network.private_subnet_ids
  alb_security_group_id              = module.edge.alb_security_group_id
  api_target_group_arn               = module.edge.api_target_group_arn
  keycloak_target_group_arn          = module.edge.keycloak_target_group_arn
  database_url_secret_arn            = aws_secretsmanager_secret.database_url.arn
  keycloak_db_password_secret_arn    = module.data.keycloak_password_secret_arn
  keycloak_admin_password_secret_arn = data.aws_secretsmanager_secret.keycloak_admin_password.arn
  keycloak_db_endpoint               = module.data.keycloak_endpoint
  keycloak_db_port                   = module.data.keycloak_port
  keycloak_db_name                   = module.data.keycloak_database_name
  keycloak_db_username               = module.data.keycloak_username
  public_url                         = local.public_url
  email_allowlist_pattern            = var.email_allowlist_pattern
  oidc_audience                      = var.oidc_audience
  tags                               = var.tags
}

# Composed here to break a circular dep: data needs the ECS SG, services
# needs the DB URL secret.
resource "aws_vpc_security_group_ingress_rule" "db_from_ecs" {
  security_group_id            = module.data.security_group_id
  referenced_security_group_id = module.services.ecs_security_group_id
  ip_protocol                  = "tcp"
  from_port                    = 5432
  to_port                      = 5432
  description                  = "Postgres from ECS tasks (app DB)"
}

resource "aws_vpc_security_group_ingress_rule" "keycloak_db_from_ecs" {
  security_group_id            = module.data.keycloak_security_group_id
  referenced_security_group_id = module.services.ecs_security_group_id
  ip_protocol                  = "tcp"
  from_port                    = 5432
  to_port                      = 5432
  description                  = "Postgres from ECS tasks (Keycloak DB)"
}
