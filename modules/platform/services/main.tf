terraform {
  required_version = "~> 1.10"
  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.0"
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

variable "alb_security_group_id" {
  type        = string
  description = "ALB security group; ECS tasks accept traffic only from it."
}

variable "database_url_secret_arn" {
  type        = string
  description = "Secrets Manager ARN that resolves to the full Postgres connection string."
}

variable "keycloak_db_password_secret_arn" {
  type        = string
  description = "Secrets Manager ARN holding the Keycloak DB user password."
}

variable "keycloak_admin_password_secret_arn" {
  type        = string
  description = "Secrets Manager ARN holding the Keycloak bootstrap admin password."
}

variable "public_url" {
  type        = string
  description = "Public HTTPS URL the platform is served at (e.g. https://d3xxx.cloudfront.net). Drives Keycloak hostname, OIDC issuer, and CORS origin."
}

variable "email_allowlist_pattern" {
  type        = string
  description = "Regex the API enforces on the JWT `email` claim. Set as EMAIL_ALLOWLIST_PATTERN on the api task. TODO: retire once we trust the Keycloak user_profile validator as the sole gate."
}

variable "oidc_audience" {
  type        = string
  description = "Audience the API requires in the JWT `aud` claim. Set as OIDC_AUDIENCE on the api task; must match the audience the Keycloak arena-api-audience mapper stamps."
}

variable "premium_lead_slack_webhook" {
  type        = string
  description = "Slack incoming-webhook URL that premium (\"Go Unlimited\") lead requests are posted to. Deploy secret; empty makes the endpoint no-op."
  default     = ""
  sensitive   = true
}

variable "keycloak_db_endpoint" {
  type = string
}

variable "keycloak_db_port" {
  type = number
}

variable "keycloak_db_name" {
  type = string
}

variable "keycloak_db_username" {
  type = string
}

variable "api_target_group_arn" {
  type = string
}

variable "keycloak_target_group_arn" {
  type = string
}

variable "tags" {
  type    = map(string)
  default = {}
}

# MUTABLE so the deploy workflow can repush `:latest` per commit. Rollback
# via the parallel `:sha-<sha>` tag.
resource "aws_ecr_repository" "api" {
  name                 = "${var.name}/api"
  image_tag_mutability = "MUTABLE"
  image_scanning_configuration {
    scan_on_push = true
  }
  tags = var.tags
}

# Holds our custom Keycloak image (stock upstream + the ARENA login theme; see
# platform/keycloak/Dockerfile). Same MUTABLE/`:latest` + `:sha-<sha>` pattern
# as the api repo. The keycloak task def points here once an image exists.
resource "aws_ecr_repository" "keycloak" {
  name                 = "${var.name}/keycloak"
  image_tag_mutability = "MUTABLE"
  image_scanning_configuration {
    scan_on_push = true
  }
  tags = var.tags
}

# Without a lifecycle policy these grow forever: every `:latest` repush orphans
# the previous image as untagged, and `:sha-<sha>` rollback tags accumulate. Drop
# superseded untagged layers quickly and keep the 20 most recent commits for
# rollback. Expiry never removes an in-use image by tag.
locals {
  ecr_lifecycle_policy = jsonencode({
    rules = [
      {
        rulePriority = 1
        description  = "Expire untagged images older than 3 days"
        selection = {
          tagStatus   = "untagged"
          countType   = "sinceImagePushed"
          countUnit   = "days"
          countNumber = 3
        }
        action = { type = "expire" }
      },
      {
        rulePriority = 2
        description  = "Keep only the 20 most recent sha-tagged images"
        selection = {
          tagStatus     = "tagged"
          tagPrefixList = ["sha-"]
          countType     = "imageCountMoreThan"
          countNumber   = 20
        }
        action = { type = "expire" }
      },
    ]
  })
}

resource "aws_ecr_lifecycle_policy" "api" {
  repository = aws_ecr_repository.api.name
  policy     = local.ecr_lifecycle_policy
}

resource "aws_ecr_lifecycle_policy" "keycloak" {
  repository = aws_ecr_repository.keycloak.name
  policy     = local.ecr_lifecycle_policy
}

resource "aws_ecs_cluster" "main" {
  name = var.name
  tags = var.tags
}

resource "aws_security_group" "tasks" {
  name   = "${var.name}-ecs-tasks"
  vpc_id = var.vpc_id
  tags   = merge(var.tags, { Name = "${var.name}-ecs-tasks" })
}

resource "aws_vpc_security_group_ingress_rule" "tasks_from_alb_api" {
  security_group_id            = aws_security_group.tasks.id
  referenced_security_group_id = var.alb_security_group_id
  ip_protocol                  = "tcp"
  from_port                    = 4000
  to_port                      = 4000
  description                  = "ALB to api (port 4000, serves SPA + JSON API)"
}

resource "aws_vpc_security_group_ingress_rule" "tasks_from_alb_keycloak" {
  security_group_id            = aws_security_group.tasks.id
  referenced_security_group_id = var.alb_security_group_id
  ip_protocol                  = "tcp"
  from_port                    = 8080
  to_port                      = 8080
  description                  = "ALB to keycloak (port 8080)"
}

resource "aws_vpc_security_group_egress_rule" "tasks_all_egress" {
  security_group_id = aws_security_group.tasks.id
  cidr_ipv4         = "0.0.0.0/0"
  ip_protocol       = "-1"
}

resource "aws_iam_role" "task_execution" {
  name = "${var.name}-task-execution"
  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = { Service = "ecs-tasks.amazonaws.com" }
      Action    = "sts:AssumeRole"
    }]
  })
  tags = var.tags
}

resource "aws_iam_role_policy_attachment" "task_execution_managed" {
  role       = aws_iam_role.task_execution.name
  policy_arn = "arn:aws:iam::aws:policy/service-role/AmazonECSTaskExecutionRolePolicy"
}

resource "aws_iam_role_policy" "task_execution_secrets" {
  name = "${var.name}-task-execution-secrets"
  role = aws_iam_role.task_execution.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect = "Allow"
      Action = ["secretsmanager:GetSecretValue"]
      Resource = [
        var.database_url_secret_arn,
        var.keycloak_db_password_secret_arn,
        var.keycloak_admin_password_secret_arn,
      ]
    }]
  })
}

resource "aws_iam_role" "task" {
  name = "${var.name}-task"
  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = { Service = "ecs-tasks.amazonaws.com" }
      Action    = "sts:AssumeRole"
    }]
  })
  tags = var.tags
}

# Resource names mirror the arena-control-plane module (function names are
# stable singletons; bucket is account-scoped; SFN is `arena-pipeline`).
# Kept inline rather than a cross-stack data lookup so this module can plan
# before the control plane exists.
resource "aws_iam_role_policy" "task_control_plane" {
  name = "${var.name}-task-control-plane"
  role = aws_iam_role.task.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Sid    = "InvokeControlLambdas"
        Effect = "Allow"
        Action = ["lambda:InvokeFunction"]
        Resource = [
          "arn:aws:lambda:${data.aws_region.current.region}:${data.aws_caller_identity.current.account_id}:function:arena-pipeline-start",
          "arn:aws:lambda:${data.aws_region.current.region}:${data.aws_caller_identity.current.account_id}:function:arena-terraform",
          "arn:aws:lambda:${data.aws_region.current.region}:${data.aws_caller_identity.current.account_id}:function:arena-score",
        ]
      },
      {
        Sid      = "DescribePipelineExecutions"
        Effect   = "Allow"
        Action   = ["states:DescribeExecution"]
        Resource = ["arn:aws:states:${data.aws_region.current.region}:${data.aws_caller_identity.current.account_id}:execution:arena-pipeline:*"]
      },
      {
        Sid      = "ReadControlBucket"
        Effect   = "Allow"
        Action   = ["s3:GetObject"]
        Resource = ["arn:aws:s3:::ares-control-${data.aws_caller_identity.current.account_id}/*"]
      },
      {
        # The API lists runs/<runId>/screenshots/ to surface verification images
        # on the lab page, and runs/<runId>/ when deleting a lab. ListBucket is a
        # bucket-level action, scoped to the runs/ prefix via condition.
        Sid      = "ListRunArtifacts"
        Effect   = "Allow"
        Action   = ["s3:ListBucket"]
        Resource = ["arn:aws:s3:::ares-control-${data.aws_caller_identity.current.account_id}"]
        Condition = {
          StringLike = { "s3:prefix" = ["runs/*"] }
        }
      },
      {
        # Deleting a lab removes its generated artifacts under runs/<runId>/
        # (solution.md, verification screenshots, manifest, frontend tarball, spec).
        Sid      = "DeleteRunArtifacts"
        Effect   = "Allow"
        Action   = ["s3:DeleteObject"]
        Resource = ["arn:aws:s3:::ares-control-${data.aws_caller_identity.current.account_id}/runs/*"]
      },
      {
        # The API signs presigned PUTs for browser-direct report uploads, so it
        # must itself hold PutObject on the uploads/ prefix it signs.
        Sid      = "WriteReportUploads"
        Effect   = "Allow"
        Action   = ["s3:PutObject"]
        Resource = ["arn:aws:s3:::ares-control-${data.aws_caller_identity.current.account_id}/uploads/*"]
      },
      {
        # Spawn pre-flight: detect a retention-expired lab image before terraform.
        Sid      = "CheckLabImageExists"
        Effect   = "Allow"
        Action   = ["ecr:DescribeImages"]
        Resource = ["arn:aws:ecr:${data.aws_region.current.region}:${data.aws_caller_identity.current.account_id}:repository/ares/challenge"]
      },
    ]
  })
}

resource "aws_cloudwatch_log_group" "api" {
  name              = "/ecs/${var.name}/api"
  retention_in_days = 14
  tags              = var.tags
}

resource "aws_cloudwatch_log_group" "keycloak" {
  name              = "/ecs/${var.name}/keycloak"
  retention_in_days = 14
  tags              = var.tags
}

resource "aws_ecs_task_definition" "api" {
  family                   = "${var.name}-api"
  cpu                      = "512"
  memory                   = "1024"
  network_mode             = "awsvpc"
  requires_compatibilities = ["FARGATE"]
  execution_role_arn       = aws_iam_role.task_execution.arn
  task_role_arn            = aws_iam_role.task.arn
  container_definitions = jsonencode([{
    name  = "api"
    image = "${aws_ecr_repository.api.repository_url}:latest"
    portMappings = [{
      containerPort = 4000
      protocol      = "tcp"
    }]
    environment = [
      { name = "API_PORT", value = "4000" },
      { name = "API_LOG_LEVEL", value = "info" },
      { name = "WEB_ORIGIN", value = var.public_url },
      { name = "OIDC_ISSUER", value = "${var.public_url}/auth/realms/ares" },
      { name = "OIDC_AUDIENCE", value = var.oidc_audience },
      { name = "EMAIL_ALLOWLIST_PATTERN", value = var.email_allowlist_pattern },
      # Control-plane wiring. The bucket name is account-scoped (see the
      # arena-control-plane module); the Lambdas are stable singletons.
      { name = "ARENA_CONTROL_S3_BUCKET", value = "ares-control-${data.aws_caller_identity.current.account_id}" },
      { name = "ARENA_PIPELINE_START_FUNCTION", value = "arena-pipeline-start" },
      { name = "ARENA_TERRAFORM_FUNCTION", value = "arena-terraform" },
      # Poller is per-task; safe only while desired_count = 1 (no leader election).
      { name = "ARENA_POLL_INTERVAL_MS", value = "5000" },
      { name = "ARENA_POLLER_ENABLED", value = "true" },
      { name = "PREMIUM_LEAD_SLACK_WEBHOOK", value = var.premium_lead_slack_webhook },
    ]
    secrets = [
      { name = "DATABASE_URL", valueFrom = var.database_url_secret_arn },
    ]
    logConfiguration = {
      logDriver = "awslogs"
      options = {
        awslogs-group         = aws_cloudwatch_log_group.api.name
        awslogs-region        = data.aws_region.current.region
        awslogs-stream-prefix = "api"
      }
    }
    healthCheck = {
      command     = ["CMD-SHELL", "wget -qO- http://127.0.0.1:4000/healthz || exit 1"]
      interval    = 10
      timeout     = 3
      retries     = 3
      startPeriod = 10
    }
  }])
  tags = var.tags
}

resource "aws_ecs_task_definition" "keycloak" {
  family                   = "${var.name}-keycloak"
  cpu                      = "1024"
  memory                   = "2048"
  network_mode             = "awsvpc"
  requires_compatibilities = ["FARGATE"]
  execution_role_arn       = aws_iam_role.task_execution.arn
  task_role_arn            = aws_iam_role.task.arn
  container_definitions = jsonencode([{
    name = "keycloak"
    # Our ECR image: stock Keycloak with the ARENA `arena` login theme baked in
    # (platform/keycloak/Dockerfile, built/pushed by the build-keycloak deploy
    # job). Themes are read at runtime so `command = ["start"]` is unchanged.
    # The realm is told to render this theme via login_theme="arena" on
    # keycloak_realm.arena (keycloak/main.tf), applied by infra-apply's keycloak
    # phase.
    image   = "${aws_ecr_repository.keycloak.repository_url}:latest"
    command = ["start"]
    portMappings = [{
      containerPort = 8080
      protocol      = "tcp"
    }]
    environment = [
      { name = "KC_DB", value = "postgres" },
      { name = "KC_DB_URL", value = "jdbc:postgresql://${var.keycloak_db_endpoint}:${tostring(var.keycloak_db_port)}/${var.keycloak_db_name}" },
      { name = "KC_DB_USERNAME", value = var.keycloak_db_username },
      # Full URL with /auth — pins https (ALB rewrites X-Forwarded-Proto so a
      # bare hostname would 403 "HTTPS required") and pins the path prefix
      # Keycloak advertises in issuer/token URLs (KC_HTTP_RELATIVE_PATH alone
      # isn't enough for the externally-visible URLs).
      { name = "KC_HOSTNAME", value = "${var.public_url}/auth" },
      { name = "KC_HOSTNAME_STRICT", value = "false" },
      # `forwarded` (RFC 7239), not `xforwarded`. The ALB rewrites
      # X-Forwarded-Proto to match its own listener (HTTP), so we'd see http
      # and emit non-Secure cookies. CloudFront sets `Forwarded: proto=https`
      # as a custom origin header; the ALB passes it through untouched.
      { name = "KC_PROXY_HEADERS", value = "forwarded" },
      { name = "KC_HTTP_ENABLED", value = "true" },
      { name = "KC_HTTP_RELATIVE_PATH", value = "/auth" },
      { name = "KC_HEALTH_ENABLED", value = "true" },
      { name = "KC_METRICS_ENABLED", value = "true" },
      { name = "KC_BOOTSTRAP_ADMIN_USERNAME", value = "admin" },
    ]
    secrets = [
      { name = "KC_DB_PASSWORD", valueFrom = var.keycloak_db_password_secret_arn },
      { name = "KC_BOOTSTRAP_ADMIN_PASSWORD", valueFrom = var.keycloak_admin_password_secret_arn },
    ]
    logConfiguration = {
      logDriver = "awslogs"
      options = {
        awslogs-group         = aws_cloudwatch_log_group.keycloak.name
        awslogs-region        = data.aws_region.current.region
        awslogs-stream-prefix = "keycloak"
      }
    }
    # No container-level healthCheck: the stock Keycloak image (UBI9-minimal
    # base) doesn't ship curl/wget and `/dev/tcp` in /bin/sh isn't reliable,
    # so bash-style probes silently fail and ECS would kill the task.
    # ECS falls back to the ALB target-group health check
    # (/auth/realms/master/.well-known/openid-configuration → 200), gated by
    # the service's health_check_grace_period_seconds=180.
  }])
  tags = var.tags
}

resource "aws_ecs_service" "api" {
  name            = "${var.name}-api"
  cluster         = aws_ecs_cluster.main.id
  task_definition = aws_ecs_task_definition.api.arn
  desired_count   = 1
  launch_type     = "FARGATE"
  network_configuration {
    subnets         = var.private_subnet_ids
    security_groups = [aws_security_group.tasks.id]
  }
  load_balancer {
    target_group_arn = var.api_target_group_arn
    container_name   = "api"
    container_port   = 4000
  }
  deployment_minimum_healthy_percent = 50
  deployment_maximum_percent         = 200
  tags                               = var.tags
}

resource "aws_ecs_service" "keycloak" {
  name            = "${var.name}-keycloak"
  cluster         = aws_ecs_cluster.main.id
  task_definition = aws_ecs_task_definition.keycloak.arn
  desired_count   = 1
  launch_type     = "FARGATE"
  network_configuration {
    subnets         = var.private_subnet_ids
    security_groups = [aws_security_group.tasks.id]
  }
  load_balancer {
    target_group_arn = var.keycloak_target_group_arn
    container_name   = "keycloak"
    container_port   = 8080
  }
  # ~60-120s cold boot (build + DB migrations + realm import); without grace
  # the ALB target group marks it unhealthy before it's up.
  health_check_grace_period_seconds  = 180
  deployment_minimum_healthy_percent = 50
  deployment_maximum_percent         = 200
  tags                               = var.tags
}

data "aws_region" "current" {}

data "aws_caller_identity" "current" {}

output "ecs_security_group_id" {
  value = aws_security_group.tasks.id
}
