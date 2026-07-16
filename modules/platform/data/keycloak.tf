# Separate instance to skip cross-database CREATE plumbing on first boot.
resource "random_password" "keycloak_master" {
  length  = 32
  special = false
}

resource "aws_db_subnet_group" "keycloak" {
  name       = "${var.name}-keycloak-db"
  subnet_ids = var.private_subnet_ids
  tags       = merge(var.tags, { Name = "${var.name}-keycloak-db" })
}

resource "aws_security_group" "keycloak_db" {
  name   = "${var.name}-keycloak-db"
  vpc_id = var.vpc_id
  tags   = merge(var.tags, { Name = "${var.name}-keycloak-db" })
}

resource "aws_vpc_security_group_egress_rule" "keycloak_db_all_egress" {
  security_group_id = aws_security_group.keycloak_db.id
  cidr_ipv4         = "0.0.0.0/0"
  ip_protocol       = "-1"
}

resource "aws_secretsmanager_secret" "keycloak_db_password" {
  name = "${var.name}/keycloak-db/password"
  tags = var.tags
}

resource "aws_secretsmanager_secret_version" "keycloak_db_password" {
  secret_id     = aws_secretsmanager_secret.keycloak_db_password.id
  secret_string = random_password.keycloak_master.result
}

resource "aws_db_instance" "keycloak" {
  identifier                = "ares-keycloak"
  engine                    = "postgres"
  engine_version            = var.engine_version
  instance_class            = "db.t4g.micro"
  allocated_storage         = 20
  max_allocated_storage     = 50
  storage_encrypted         = true
  db_name                   = "keycloak"
  username                  = "keycloak"
  password                  = random_password.keycloak_master.result
  db_subnet_group_name      = aws_db_subnet_group.keycloak.name
  vpc_security_group_ids    = [aws_security_group.keycloak_db.id]
  multi_az                  = false
  publicly_accessible       = false
  skip_final_snapshot       = var.skip_database_final_snapshot
  final_snapshot_identifier = "ares-keycloak-final"
  deletion_protection       = var.protect_databases
  backup_retention_period   = 7
  tags                      = var.tags

  lifecycle {
    # RDS auto minor version upgrades can bump engine_version out-of-band.
    # Ignore it so Terraform doesn't attempt an unsupported downgrade.
    # (Mirrors the guard on aws_db_instance.main.)
    ignore_changes = [engine_version]
  }
}

output "keycloak_endpoint" {
  value = aws_db_instance.keycloak.address
}

output "keycloak_port" {
  value = aws_db_instance.keycloak.port
}

output "keycloak_database_name" {
  value = aws_db_instance.keycloak.db_name
}

output "keycloak_username" {
  value = aws_db_instance.keycloak.username
}

output "keycloak_password_secret_arn" {
  value = aws_secretsmanager_secret.keycloak_db_password.arn
}

output "keycloak_security_group_id" {
  value = aws_security_group.keycloak_db.id
}
