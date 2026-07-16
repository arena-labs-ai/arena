terraform {
  required_version = "~> 1.10"
  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.0"
    }
    random = {
      source  = "hashicorp/random"
      version = "~> 3.9"
    }
  }
}

variable "name" {
  type = string
}

variable "vpc_id" {
  type = string
}

variable "private_subnet_ids" {
  type = list(string)
}

variable "instance_class" {
  type    = string
  default = "db.t4g.small"
}

variable "engine_version" {
  type    = string
  default = "17.4"
}

variable "multi_az" {
  type        = bool
  default     = false
  description = "Off in dev, on in staging/prod (M5)."
}

variable "tags" {
  type    = map(string)
  default = {}
}

resource "random_password" "master" {
  length  = 32
  special = false
}

resource "aws_db_subnet_group" "main" {
  name       = "${var.name}-db"
  subnet_ids = var.private_subnet_ids
  tags       = merge(var.tags, { Name = "${var.name}-db" })
}

resource "aws_security_group" "db" {
  name   = "${var.name}-db"
  vpc_id = var.vpc_id
  tags   = merge(var.tags, { Name = "${var.name}-db" })
}

resource "aws_vpc_security_group_egress_rule" "db_all_egress" {
  security_group_id = aws_security_group.db.id
  cidr_ipv4         = "0.0.0.0/0"
  ip_protocol       = "-1"
}

resource "aws_secretsmanager_secret" "db_password" {
  name = "${var.name}/db/password"
  tags = var.tags
}

resource "aws_secretsmanager_secret_version" "db_password" {
  secret_id     = aws_secretsmanager_secret.db_password.id
  secret_string = random_password.master.result
}

resource "aws_db_instance" "main" {
  # identifier, db_name, and username are ForceNew — changing them replaces the DB.
  identifier                = "ares-postgres"
  engine                    = "postgres"
  engine_version            = var.engine_version
  instance_class            = var.instance_class
  allocated_storage         = 20
  max_allocated_storage     = 100
  storage_encrypted         = true
  db_name                   = "ares"
  username                  = "ares"
  password                  = random_password.master.result
  db_subnet_group_name      = aws_db_subnet_group.main.name
  vpc_security_group_ids    = [aws_security_group.db.id]
  multi_az                  = var.multi_az
  publicly_accessible       = false
  skip_final_snapshot       = var.skip_database_final_snapshot
  final_snapshot_identifier = "ares-postgres-final"
  deletion_protection       = var.protect_databases
  backup_retention_period   = 7
  tags                      = var.tags

  lifecycle {
    # RDS auto minor version upgrades can bump engine_version out-of-band.
    # Ignore it so Terraform doesn't attempt an unsupported downgrade.
    ignore_changes = [engine_version]
  }
}

output "endpoint" {
  value = aws_db_instance.main.address
}

output "port" {
  value = aws_db_instance.main.port
}

output "database_name" {
  value = aws_db_instance.main.db_name
}

output "username" {
  value = aws_db_instance.main.username
}

output "password" {
  value     = random_password.master.result
  sensitive = true
}

output "security_group_id" {
  value = aws_security_group.db.id
}
