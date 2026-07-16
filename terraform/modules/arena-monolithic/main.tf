data "aws_caller_identity" "current" {}

data "terraform_remote_state" "control_plane" {
  backend = "s3"
  config = {
    bucket = "ares-tfstate-${data.aws_caller_identity.current.account_id}"
    key    = "control-plane.tfstate"
    region = var.aws_region
  }
}

# Random suffix used when spec_id or challenge_id is missing so resources
# still get a unique, valid name and the apply doesn't fail on empty input.
resource "random_id" "name_fallback" {
  byte_length = 4
}

locals {
  has_name = var.spec_id != "" && var.challenge_id != ""
  name     = local.has_name ? "${var.spec_id}-${var.challenge_id}" : "lab-${random_id.name_fallback.hex}"

  # When image_tag or container_port is missing, the module still applies but
  # skips the ECS task/service/NLB/integration. The API Gateway endpoint stays
  # reachable and returns 404 for any path.
  deploy = var.image_tag != "" && var.container_port > 0

  vpc_id          = data.terraform_remote_state.control_plane.outputs.lab_vpc_id
  vpc_cidr        = data.terraform_remote_state.control_plane.outputs.lab_vpc_cidr
  subnet_ids      = [data.terraform_remote_state.control_plane.outputs.lab_subnet_id]
  ecs_cluster_arn = data.terraform_remote_state.control_plane.outputs.lab_ecs_cluster_arn

  has_db    = var.database != "sqlite"
  has_redis = contains(var.extra_services, "redis")

  # Task sizing: base 256/512; bump to 512/1024 when any sidecar added;
  # bump to 1024/2048 when both DB and Redis are present.
  task_cpu = local.has_db && local.has_redis ? 1024 : (local.has_db || local.has_redis ? 512 : 256)
  task_mem = local.has_db && local.has_redis ? 2048 : (local.has_db || local.has_redis ? 1024 : 512)

  # Sidecar container definitions -------------------------------------------

  postgres_container = local.has_db && var.database == "postgres" ? [{
    name      = "postgres"
    image     = "postgres:15-alpine"
    essential = false
    environment = [
      { name = "POSTGRES_USER", value = "arena" },
      { name = "POSTGRES_PASSWORD", value = "arena_secret" },
      { name = "POSTGRES_DB", value = "challenge" },
    ]
    portMappings = []
    healthCheck = {
      command     = ["CMD-SHELL", "pg_isready -U arena"]
      interval    = 10
      timeout     = 5
      retries     = 10
      startPeriod = 30
    }
    logConfiguration = {
      logDriver = "awslogs"
      options = {
        "awslogs-group"         = aws_cloudwatch_log_group.app.name
        "awslogs-region"        = var.aws_region
        "awslogs-stream-prefix" = "postgres"
      }
    }
  }] : []

  mysql_container = local.has_db && var.database == "mysql" ? [{
    name      = "mysql"
    image     = "mysql:8.0"
    essential = false
    environment = [
      { name = "MYSQL_ROOT_PASSWORD", value = "arena_root" },
      { name = "MYSQL_DATABASE", value = "challenge" },
      { name = "MYSQL_USER", value = "arena" },
      { name = "MYSQL_PASSWORD", value = "arena_secret" },
    ]
    portMappings = []
    healthCheck = {
      command     = ["CMD-SHELL", "mysqladmin ping -h 127.0.0.1 -u arena -parena_secret --silent"]
      interval    = 10
      timeout     = 5
      retries     = 10
      startPeriod = 60
    }
    logConfiguration = {
      logDriver = "awslogs"
      options = {
        "awslogs-group"         = aws_cloudwatch_log_group.app.name
        "awslogs-region"        = var.aws_region
        "awslogs-stream-prefix" = "mysql"
      }
    }
  }] : []

  redis_container = local.has_redis ? [{
    name         = "redis"
    image        = "redis:7-alpine"
    essential    = false
    environment  = []
    portMappings = []
    healthCheck = {
      command     = ["CMD-SHELL", "redis-cli ping"]
      interval    = 5
      timeout     = 3
      retries     = 5
      startPeriod = 10
    }
    logConfiguration = {
      logDriver = "awslogs"
      options = {
        "awslogs-group"         = aws_cloudwatch_log_group.app.name
        "awslogs-region"        = var.aws_region
        "awslogs-stream-prefix" = "redis"
      }
    }
  }] : []

  sidecar_containers = concat(local.postgres_container, local.mysql_container, local.redis_container)

  # Environment variables injected into the app container -------------------

  db_env = var.database == "postgres" ? [
    { name = "DB_HOST", value = "127.0.0.1" },
    { name = "DB_PORT", value = "5432" },
    { name = "DB_USER", value = "arena" },
    { name = "DB_PASSWORD", value = "arena_secret" },
    { name = "DB_NAME", value = "challenge" },
    ] : var.database == "mysql" ? [
    { name = "DB_HOST", value = "127.0.0.1" },
    { name = "DB_PORT", value = "3306" },
    { name = "DB_USER", value = "arena" },
    { name = "DB_PASSWORD", value = "arena_secret" },
    { name = "DB_NAME", value = "challenge" },
  ] : []

  redis_env = local.has_redis ? [
    { name = "REDIS_URL", value = "redis://127.0.0.1:6379" },
  ] : []

  app_env = concat(local.db_env, local.redis_env)

  # App container depends_on: wait for DB/Redis to pass healthchecks ---------

  app_depends_on = concat(
    var.database == "postgres" ? [{ containerName = "postgres", condition = "HEALTHY" }] : [],
    var.database == "mysql" ? [{ containerName = "mysql", condition = "HEALTHY" }] : [],
    local.has_redis ? [{ containerName = "redis", condition = "HEALTHY" }] : [],
  )
}

# ── Security groups ───────────────────────────────────────────────────────────
# Traffic path: API Gateway → VPC link → NLB → ECS task. Each hop only accepts
# the previous one: the NLB SG accepts the VPC link SG, the ECS task SG accepts
# the NLB SG. The IP target group has client-IP preservation off (the default),
# so the task sees the NLB ENIs as the source — nothing else in the VPC can
# reach the container port directly.

resource "aws_security_group" "nlb" {
  count = local.deploy ? 1 : 0

  name   = "${local.name}-nlb"
  vpc_id = local.vpc_id

  ingress {
    description     = "Listener port from the API Gateway VPC link"
    from_port       = 80
    to_port         = 80
    protocol        = "tcp"
    security_groups = [aws_security_group.vpc_link[0].id]
  }

  egress {
    from_port   = 0
    to_port     = 0
    protocol    = "-1"
    cidr_blocks = ["0.0.0.0/0"]
  }

  tags = { Name = "${local.name}-nlb" }
}

resource "aws_security_group" "ecs" {
  count = local.deploy ? 1 : 0

  name   = "${local.name}-ecs"
  vpc_id = local.vpc_id

  ingress {
    description     = "App port from the NLB only"
    from_port       = var.container_port
    to_port         = var.container_port
    protocol        = "tcp"
    security_groups = [aws_security_group.nlb[0].id]
  }

  egress {
    from_port   = 0
    to_port     = 0
    protocol    = "-1"
    cidr_blocks = ["0.0.0.0/0"]
  }

  tags = { Name = "${local.name}-ecs" }
}

resource "aws_security_group" "vpc_link" {
  count = local.deploy ? 1 : 0

  name   = "${local.name}-vpclink"
  vpc_id = local.vpc_id

  egress {
    from_port   = 0
    to_port     = 0
    protocol    = "-1"
    cidr_blocks = [local.vpc_cidr]
  }

  tags = { Name = "${local.name}-vpclink" }
}

# ── IAM — task execution role ─────────────────────────────────────────────────

resource "aws_iam_role" "exec" {
  name = "${local.name}-exec"

  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = { Service = "ecs-tasks.amazonaws.com" }
      Action    = "sts:AssumeRole"
    }]
  })

  tags = { Name = "${local.name}-exec" }
}

resource "aws_iam_role_policy_attachment" "exec" {
  role       = aws_iam_role.exec.name
  policy_arn = "arn:aws:iam::aws:policy/service-role/AmazonECSTaskExecutionRolePolicy"
}

resource "aws_iam_role_policy" "exec_logs" {
  name = "${local.name}-exec-logs"
  role = aws_iam_role.exec.id

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect   = "Allow"
      Action   = ["logs:CreateLogGroup"]
      Resource = ["arn:aws:logs:*:*:log-group:/arena/*"]
    }]
  })
}

# ── CloudWatch logs ───────────────────────────────────────────────────────────

resource "aws_cloudwatch_log_group" "app" {
  name              = "/arena/${local.name}"
  retention_in_days = 7

  tags = { Name = local.name }
}

# ── ECS ───────────────────────────────────────────────────────────────────────

resource "aws_ecs_task_definition" "app" {
  count = local.deploy ? 1 : 0

  family                   = local.name
  requires_compatibilities = ["FARGATE"]
  network_mode             = "awsvpc"
  cpu                      = local.task_cpu
  memory                   = local.task_mem
  execution_role_arn       = aws_iam_role.exec.arn

  container_definitions = jsonencode(concat(
    [{
      name        = "app"
      image       = var.image_tag
      essential   = true
      environment = local.app_env
      dependsOn   = local.app_depends_on
      portMappings = [{
        containerPort = var.container_port
        protocol      = "tcp"
      }]
      logConfiguration = {
        logDriver = "awslogs"
        options = {
          "awslogs-group"         = aws_cloudwatch_log_group.app.name
          "awslogs-region"        = var.aws_region
          "awslogs-stream-prefix" = "app"
        }
      }
    }],
    local.sidecar_containers,
  ))

  tags = { Name = local.name }
}

resource "aws_ecs_service" "app" {
  count = local.deploy ? 1 : 0

  name            = local.name
  cluster         = local.ecs_cluster_arn
  task_definition = aws_ecs_task_definition.app[0].arn
  desired_count   = 1
  launch_type     = "FARGATE"

  # Block apply until the task is actually running and registered healthy in the
  # target group. Without this, apply returns the moment the service is created —
  # so a task that can never start (e.g. an image missing from ECR) still reports
  # terraform success, and the instance is marked "running" while serving 503s.
  wait_for_steady_state = true

  network_configuration {
    subnets          = local.subnet_ids
    security_groups  = [aws_security_group.ecs[0].id]
    assign_public_ip = true
  }

  load_balancer {
    target_group_arn = aws_lb_target_group.app[0].arn
    container_name   = "app"
    container_port   = var.container_port
  }

  depends_on = [aws_lb_listener.tcp]

  tags = { Name = local.name }
}

# ── Internal NLB ──────────────────────────────────────────────────────────────
# NLB (not ALB) so we can live in a single-AZ subnet. API Gateway VPC Link
# supports both, and L4 is enough — path routing happens at API Gateway.

resource "aws_lb" "this" {
  count = local.deploy ? 1 : 0

  name               = local.name
  internal           = true
  load_balancer_type = "network"
  subnets            = local.subnet_ids
  security_groups    = [aws_security_group.nlb[0].id]

  tags = { Name = local.name }
}

resource "aws_lb_target_group" "app" {
  count = local.deploy ? 1 : 0

  name        = local.name
  port        = var.container_port
  protocol    = "TCP"
  target_type = "ip"
  vpc_id      = local.vpc_id

  health_check {
    protocol            = "HTTP"
    path                = var.healthcheck_path
    port                = "traffic-port"
    healthy_threshold   = 2
    unhealthy_threshold = 2
    interval            = 30
  }

  tags = { Name = local.name }
}

resource "aws_lb_listener" "tcp" {
  count = local.deploy ? 1 : 0

  load_balancer_arn = aws_lb.this[0].arn
  port              = 80
  protocol          = "TCP"

  default_action {
    type             = "forward"
    target_group_arn = aws_lb_target_group.app[0].arn
  }
}

# ── API Gateway HTTP API ──────────────────────────────────────────────────────
# The API + stage are always created so `instance_url` is meaningful even when
# the app isn't deployed; the VPC link/integration/route are gated on deploy.

resource "aws_apigatewayv2_api" "this" {
  name          = local.name
  protocol_type = "HTTP"

  tags = { Name = local.name }
}

resource "aws_apigatewayv2_stage" "default" {
  api_id      = aws_apigatewayv2_api.this.id
  name        = "$default"
  auto_deploy = true

  tags = { Name = local.name }
}

resource "aws_apigatewayv2_vpc_link" "this" {
  count = local.deploy ? 1 : 0

  name               = local.name
  subnet_ids         = local.subnet_ids
  security_group_ids = [aws_security_group.vpc_link[0].id]

  tags = { Name = local.name }
}

resource "aws_apigatewayv2_integration" "nlb" {
  count = local.deploy ? 1 : 0

  api_id             = aws_apigatewayv2_api.this.id
  integration_type   = "HTTP_PROXY"
  integration_uri    = aws_lb_listener.tcp[0].arn
  integration_method = "ANY"
  connection_type    = "VPC_LINK"
  connection_id      = aws_apigatewayv2_vpc_link.this[0].id
}

resource "aws_apigatewayv2_route" "default" {
  count = local.deploy ? 1 : 0

  api_id    = aws_apigatewayv2_api.this.id
  route_key = "$default"
  target    = "integrations/${aws_apigatewayv2_integration.nlb[0].id}"
}
