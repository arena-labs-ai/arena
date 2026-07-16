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

  # Backend and frontend are independently gated. The NLB exists when either
  # is deployed; the API Gateway shell is always created so `instance_url`
  # is meaningful even when both are unset.
  deploy_backend  = var.backend_image_tag != "" && var.backend_port > 0
  deploy_frontend = var.frontend_image_tag != "" && var.frontend_port > 0
  deploy_nlb      = local.deploy_backend || local.deploy_frontend

  vpc_id          = data.terraform_remote_state.control_plane.outputs.lab_vpc_id
  vpc_cidr        = data.terraform_remote_state.control_plane.outputs.lab_vpc_cidr
  subnet_ids      = [data.terraform_remote_state.control_plane.outputs.lab_subnet_id]
  ecs_cluster_arn = data.terraform_remote_state.control_plane.outputs.lab_ecs_cluster_arn

  has_db    = var.database != "sqlite"
  has_redis = contains(var.extra_services, "redis")

  # Task sizing for the backend (which carries all sidecars):
  # base 256/512; bump to 512/1024 when any sidecar added;
  # bump to 1024/2048 when both DB and Redis are present.
  backend_task_cpu = local.has_db && local.has_redis ? 1024 : (local.has_db || local.has_redis ? 512 : 256)
  backend_task_mem = local.has_db && local.has_redis ? 2048 : (local.has_db || local.has_redis ? 1024 : 512)

  # NLB DNS for the BACKEND_URL env. Empty when backend isn't deployed (the
  # frontend can still come up; it just can't reach the API).
  backend_url = local.deploy_backend ? "http://${aws_lb.this[0].dns_name}:${var.backend_port}/api" : ""

  # Sidecar container definitions (backend task only) -------------------------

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
        "awslogs-group"         = aws_cloudwatch_log_group.backend.name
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
        "awslogs-group"         = aws_cloudwatch_log_group.backend.name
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
        "awslogs-group"         = aws_cloudwatch_log_group.backend.name
        "awslogs-region"        = var.aws_region
        "awslogs-stream-prefix" = "redis"
      }
    }
  }] : []

  sidecar_containers = concat(local.postgres_container, local.mysql_container, local.redis_container)

  # Environment variables injected into the backend container -----------------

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

  # Backend container depends_on: wait for DB/Redis to pass healthchecks ------

  app_depends_on = concat(
    var.database == "postgres" ? [{ containerName = "postgres", condition = "HEALTHY" }] : [],
    var.database == "mysql" ? [{ containerName = "mysql", condition = "HEALTHY" }] : [],
    local.has_redis ? [{ containerName = "redis", condition = "HEALTHY" }] : [],
  )
}

# ── Security groups ───────────────────────────────────────────────────────────
# NLB is L4 and has no security group of its own; ECS task SGs allow ingress
# from the shared lab VPC CIDR (which covers API Gateway VPC Link ENIs).

resource "aws_security_group" "backend_ecs" {
  count = local.deploy_backend ? 1 : 0

  name   = "${local.name}-backend-ecs"
  vpc_id = local.vpc_id

  ingress {
    description = "Backend port from within the lab VPC"
    from_port   = var.backend_port
    to_port     = var.backend_port
    protocol    = "tcp"
    cidr_blocks = [local.vpc_cidr]
  }

  egress {
    from_port   = 0
    to_port     = 0
    protocol    = "-1"
    cidr_blocks = ["0.0.0.0/0"]
  }

  tags = { Name = "${local.name}-backend-ecs" }
}

resource "aws_security_group" "frontend_ecs" {
  count = local.deploy_frontend ? 1 : 0

  name   = "${local.name}-frontend-ecs"
  vpc_id = local.vpc_id

  ingress {
    description = "Frontend port from within the lab VPC"
    from_port   = var.frontend_port
    to_port     = var.frontend_port
    protocol    = "tcp"
    cidr_blocks = [local.vpc_cidr]
  }

  egress {
    from_port   = 0
    to_port     = 0
    protocol    = "-1"
    cidr_blocks = ["0.0.0.0/0"]
  }

  tags = { Name = "${local.name}-frontend-ecs" }
}

resource "aws_security_group" "vpc_link" {
  count = local.deploy_nlb ? 1 : 0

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

# ── CloudWatch log groups ─────────────────────────────────────────────────────

resource "aws_cloudwatch_log_group" "backend" {
  name              = "/arena/${local.name}-backend"
  retention_in_days = 7

  tags = { Name = "${local.name}-backend" }
}

resource "aws_cloudwatch_log_group" "frontend" {
  name              = "/arena/${local.name}-frontend"
  retention_in_days = 7

  tags = { Name = "${local.name}-frontend" }
}

# ── Backend task definition + service ────────────────────────────────────────

resource "aws_ecs_task_definition" "backend" {
  count = local.deploy_backend ? 1 : 0

  family                   = "${local.name}-backend"
  requires_compatibilities = ["FARGATE"]
  network_mode             = "awsvpc"
  cpu                      = local.backend_task_cpu
  memory                   = local.backend_task_mem
  execution_role_arn       = aws_iam_role.exec.arn

  container_definitions = jsonencode(concat(
    [{
      name        = "backend"
      image       = var.backend_image_tag
      essential   = true
      environment = local.app_env
      dependsOn   = local.app_depends_on
      portMappings = [{
        containerPort = var.backend_port
        protocol      = "tcp"
      }]
      logConfiguration = {
        logDriver = "awslogs"
        options = {
          "awslogs-group"         = aws_cloudwatch_log_group.backend.name
          "awslogs-region"        = var.aws_region
          "awslogs-stream-prefix" = "backend"
        }
      }
    }],
    local.sidecar_containers,
  ))

  tags = { Name = "${local.name}-backend" }
}

resource "aws_ecs_service" "backend" {
  count = local.deploy_backend ? 1 : 0

  name            = "${local.name}-backend"
  cluster         = local.ecs_cluster_arn
  task_definition = aws_ecs_task_definition.backend[0].arn
  desired_count   = 1
  launch_type     = "FARGATE"

  network_configuration {
    subnets          = local.subnet_ids
    security_groups  = [aws_security_group.backend_ecs[0].id]
    assign_public_ip = true
  }

  load_balancer {
    target_group_arn = aws_lb_target_group.backend[0].arn
    container_name   = "backend"
    container_port   = var.backend_port
  }

  depends_on = [aws_lb_listener.backend]

  tags = { Name = "${local.name}-backend" }
}

# ── Frontend task definition + service ───────────────────────────────────────

resource "aws_ecs_task_definition" "frontend" {
  count = local.deploy_frontend ? 1 : 0

  family                   = "${local.name}-frontend"
  requires_compatibilities = ["FARGATE"]
  network_mode             = "awsvpc"
  cpu                      = 256
  memory                   = 512
  execution_role_arn       = aws_iam_role.exec.arn

  container_definitions = jsonencode([{
    name      = "frontend"
    image     = var.frontend_image_tag
    essential = true
    environment = [
      # NLB can't path-route; the backend listens on its own port and the
      # frontend's outgoing URLs keep their /api prefix so backend routes are unchanged.
      # Empty when the backend isn't deployed.
      { name = "BACKEND_URL", value = local.backend_url },
    ]
    portMappings = [{
      containerPort = var.frontend_port
      protocol      = "tcp"
    }]
    logConfiguration = {
      logDriver = "awslogs"
      options = {
        "awslogs-group"         = aws_cloudwatch_log_group.frontend.name
        "awslogs-region"        = var.aws_region
        "awslogs-stream-prefix" = "frontend"
      }
    }
  }])

  tags = { Name = "${local.name}-frontend" }
}

resource "aws_ecs_service" "frontend" {
  count = local.deploy_frontend ? 1 : 0

  name            = "${local.name}-frontend"
  cluster         = local.ecs_cluster_arn
  task_definition = aws_ecs_task_definition.frontend[0].arn
  desired_count   = 1
  launch_type     = "FARGATE"

  network_configuration {
    subnets          = local.subnet_ids
    security_groups  = [aws_security_group.frontend_ecs[0].id]
    assign_public_ip = true
  }

  load_balancer {
    target_group_arn = aws_lb_target_group.frontend[0].arn
    container_name   = "frontend"
    container_port   = var.frontend_port
  }

  depends_on = [aws_lb_listener.frontend]

  tags = { Name = "${local.name}-frontend" }
}

# ── Internal NLB ──────────────────────────────────────────────────────────────
# NLB is L4 → no path-based routing. We expose backend and frontend on
# separate listener ports and push /api vs / routing up to API Gateway.
# The NLB exists when either backend or frontend is deployed.

resource "aws_lb" "this" {
  count = local.deploy_nlb ? 1 : 0

  name               = local.name
  internal           = true
  load_balancer_type = "network"
  subnets            = local.subnet_ids

  tags = { Name = local.name }
}

resource "aws_lb_target_group" "backend" {
  count = local.deploy_backend ? 1 : 0

  name        = "${local.name}-backend"
  port        = var.backend_port
  protocol    = "TCP"
  target_type = "ip"
  vpc_id      = local.vpc_id

  health_check {
    protocol            = "HTTP"
    path                = "/api/health"
    port                = "traffic-port"
    healthy_threshold   = 2
    unhealthy_threshold = 2
    interval            = 30
  }

  tags = { Name = "${local.name}-backend" }
}

resource "aws_lb_target_group" "frontend" {
  count = local.deploy_frontend ? 1 : 0

  name        = "${local.name}-frontend"
  port        = var.frontend_port
  protocol    = "TCP"
  target_type = "ip"
  vpc_id      = local.vpc_id

  health_check {
    protocol            = "HTTP"
    path                = "/"
    port                = "traffic-port"
    healthy_threshold   = 2
    unhealthy_threshold = 2
    interval            = 30
  }

  tags = { Name = "${local.name}-frontend" }
}

resource "aws_lb_listener" "backend" {
  count = local.deploy_backend ? 1 : 0

  load_balancer_arn = aws_lb.this[0].arn
  port              = var.backend_port
  protocol          = "TCP"

  default_action {
    type             = "forward"
    target_group_arn = aws_lb_target_group.backend[0].arn
  }
}

resource "aws_lb_listener" "frontend" {
  count = local.deploy_frontend ? 1 : 0

  load_balancer_arn = aws_lb.this[0].arn
  port              = var.frontend_port
  protocol          = "TCP"

  default_action {
    type             = "forward"
    target_group_arn = aws_lb_target_group.frontend[0].arn
  }
}

# ── API Gateway HTTP API ──────────────────────────────────────────────────────
# The API + stage always exist so `instance_url` is meaningful. Integrations
# and routes are gated on the corresponding backend/frontend being deployed.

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
  count = local.deploy_nlb ? 1 : 0

  name               = local.name
  subnet_ids         = local.subnet_ids
  security_group_ids = [aws_security_group.vpc_link[0].id]

  tags = { Name = local.name }
}

# Backend integration: /api/* → NLB backend listener (port var.backend_port)
resource "aws_apigatewayv2_integration" "backend" {
  count = local.deploy_backend ? 1 : 0

  api_id             = aws_apigatewayv2_api.this.id
  integration_type   = "HTTP_PROXY"
  integration_uri    = aws_lb_listener.backend[0].arn
  integration_method = "ANY"
  connection_type    = "VPC_LINK"
  connection_id      = aws_apigatewayv2_vpc_link.this[0].id
}

# Frontend integration: everything else → NLB frontend listener (port var.frontend_port)
resource "aws_apigatewayv2_integration" "frontend" {
  count = local.deploy_frontend ? 1 : 0

  api_id             = aws_apigatewayv2_api.this.id
  integration_type   = "HTTP_PROXY"
  integration_uri    = aws_lb_listener.frontend[0].arn
  integration_method = "ANY"
  connection_type    = "VPC_LINK"
  connection_id      = aws_apigatewayv2_vpc_link.this[0].id
}

resource "aws_apigatewayv2_route" "api" {
  count = local.deploy_backend ? 1 : 0

  api_id    = aws_apigatewayv2_api.this.id
  route_key = "ANY /api/{proxy+}"
  target    = "integrations/${aws_apigatewayv2_integration.backend[0].id}"
}

resource "aws_apigatewayv2_route" "default" {
  count = local.deploy_frontend ? 1 : 0

  api_id    = aws_apigatewayv2_api.this.id
  route_key = "$default"
  target    = "integrations/${aws_apigatewayv2_integration.frontend[0].id}"
}
