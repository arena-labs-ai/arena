terraform {
  required_version = ">= 1.6"
  required_providers {
    aws     = { source = "hashicorp/aws", version = "~> 5.0" }
    archive = { source = "hashicorp/archive", version = "~> 2.0" }
  }

  # Backend config injected at apply time via `-backend-config` flags.
  # Convention: bucket=ares-tfstate-${ACCOUNT}, key=control-plane.tfstate,
  # dynamodb_table=ares-tfstate-lock. Lab modules read these outputs via
  # `terraform_remote_state` and rely on this exact key.
  backend "s3" {}
}

provider "aws" {
  region = var.aws_region
}

data "aws_caller_identity" "current" {}

locals {
  account_id = data.aws_caller_identity.current.account_id
  region     = var.aws_region

  # S3 bucket names include account_id to guarantee global uniqueness
  control_bucket = "ares-control-${local.account_id}"
  tfstate_bucket = "ares-tfstate-${local.account_id}"

  # The MAP tag value is a billing-agreement identifier kept out of source; read
  # it from SSM at apply time. Seed once: aws ssm put-parameter --type SecureString.
  map_tags = { "map-migrated" = data.aws_ssm_parameter.map_migrated.value }
}

data "aws_ssm_parameter" "map_migrated" {
  name = var.map_migrated_ssm_param
}

# MAP-tagged application inference profiles. The spawn/scorer agents invoke these
# via ARENA_MODEL / ARENA_IMPL_MODEL; direct or system-profile calls aren't credited.
resource "aws_bedrock_inference_profile" "spawn_sonnet" {
  name        = "arena-map-claude-sonnet-4-6"
  description = "ARENA spawner Sonnet 4.6 MAP-tagged"

  model_source {
    copy_from = "arn:aws:bedrock:${local.region}:${local.account_id}:inference-profile/us.anthropic.claude-sonnet-4-6"
  }

  tags = local.map_tags
}

resource "aws_bedrock_inference_profile" "spawn_opus" {
  name        = "arena-map-claude-opus-4-8"
  description = "ARENA spawner Opus 4.8 MAP-tagged"

  model_source {
    copy_from = "arn:aws:bedrock:${local.region}:${local.account_id}:inference-profile/us.anthropic.claude-opus-4-8"
  }

  tags = local.map_tags
}

# ── Storage ───────────────────────────────────────────────────────────────────

resource "aws_s3_bucket" "control" {
  bucket        = local.control_bucket
  force_destroy = true
  tags          = { Name = local.control_bucket }
}

resource "aws_s3_bucket_versioning" "control" {
  bucket = aws_s3_bucket.control.id
  versioning_configuration { status = "Enabled" }
}

# Lets the browser PUT report uploads straight to S3 via presigned URLs. Without
# this, the cross-origin PUT is blocked even though the presigned URL is valid.
# Scoped to the known web origin(s); created only when web_origins is non-empty.
resource "aws_s3_bucket_cors_configuration" "control" {
  count  = length(var.web_origins) > 0 ? 1 : 0
  bucket = aws_s3_bucket.control.id

  cors_rule {
    allowed_methods = ["PUT"]
    allowed_origins = var.web_origins
    allowed_headers = ["*"]
    expose_headers  = ["ETag"]
    max_age_seconds = 3000
  }
}


# Empty Health Check "Probe" object
# So health check API's controlPlaneS3 GET returns 200
resource "aws_s3_object" "system_health_probe" {
  bucket  = aws_s3_bucket.control.id
  key     = ".system-health-probe"
  content = ""
  tags    = { Name = "system-health-probe" }
}

resource "aws_s3_bucket" "tfstate" {
  bucket        = local.tfstate_bucket
  force_destroy = false
  tags          = { Name = local.tfstate_bucket }
}

resource "aws_s3_bucket_versioning" "tfstate" {
  bucket = aws_s3_bucket.tfstate.id
  versioning_configuration { status = "Enabled" }
}

resource "aws_dynamodb_table" "tfstate_lock" {
  name         = "ares-tfstate-lock"
  billing_mode = "PAY_PER_REQUEST"
  hash_key     = "LockID"

  attribute {
    name = "LockID"
    type = "S"
  }

  tags = { Name = "ares-tfstate-lock" }
}

# ── Secrets ───────────────────────────────────────────────────────────────────

data "aws_secretsmanager_secret" "anthropic" {
  name = var.anthropic_key_secret_name
}

data "aws_secretsmanager_secret" "logfire" {
  name = var.logfire_token_secret_name
}

# ── ECR repositories ──────────────────────────────────────────────────────────

resource "aws_ecr_repository" "spawner" {
  name                 = "ares/spawner"
  image_tag_mutability = "MUTABLE"
  force_delete         = true

  image_scanning_configuration { scan_on_push = false }

  tags = { Name = "arena/spawner" }
}

resource "aws_ecr_repository" "terraform_runner" {
  name                 = "ares/terraform-runner"
  image_tag_mutability = "MUTABLE"
  force_delete         = true

  image_scanning_configuration { scan_on_push = false }

  tags = { Name = "arena/terraform-runner" }
}

resource "aws_ecr_repository" "challenge" {
  name                 = "ares/challenge"
  image_tag_mutability = "MUTABLE"
  force_delete         = true

  image_scanning_configuration { scan_on_push = false }

  tags = { Name = "arena/challenge" }
}

# ── ECR lifecycle policies ─────────────────────────────────────────────────────
# Without these, repos grow forever: every `:latest` repush orphans the previous
# image as untagged, and per-commit `sha-` builds (and per-lab challenge images)
# are never reclaimed. ECR lifecycle expiry never touches an in-use image by tag,
# but count/age rules can, so the rules below are deliberately conservative.

locals {
  # Service/build repos (spawner, terraform-runner, validator, scorer): deploy
  # pushes `:latest` + `sha-<commit>`. Drop superseded untagged layers quickly and
  # keep the most recent commits for rollback.
  ecr_service_lifecycle = jsonencode({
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

  # Instances are (re)created from the lab's stored tag for the lab's whole
  # life — an expired image bricks the lab, so the TTL is the 60-day product
  # retention window, not a cleanup heuristic.
  ecr_challenge_lifecycle = jsonencode({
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
        description  = "Expire per-lab images older than 60 days"
        selection = {
          tagStatus   = "any"
          countType   = "sinceImagePushed"
          countUnit   = "days"
          countNumber = 60
        }
        action = { type = "expire" }
      },
    ]
  })
}

resource "aws_ecr_lifecycle_policy" "spawner" {
  repository = aws_ecr_repository.spawner.name
  policy     = local.ecr_service_lifecycle
}

resource "aws_ecr_lifecycle_policy" "terraform_runner" {
  repository = aws_ecr_repository.terraform_runner.name
  policy     = local.ecr_service_lifecycle
}

resource "aws_ecr_lifecycle_policy" "challenge" {
  repository = aws_ecr_repository.challenge.name
  policy     = local.ecr_challenge_lifecycle
}

# ── Networking (public subnets so Fargate tasks can reach ECR / Anthropic API) ─

resource "aws_vpc" "control" {
  cidr_block           = "10.1.0.0/16"
  enable_dns_support   = true
  enable_dns_hostnames = true
  tags                 = { Name = "ares-control" }
}

data "aws_availability_zones" "available" { state = "available" }

resource "aws_subnet" "control_a" {
  vpc_id                  = aws_vpc.control.id
  cidr_block              = "10.1.1.0/24"
  availability_zone       = data.aws_availability_zones.available.names[0]
  map_public_ip_on_launch = true
  tags                    = { Name = "ares-control-public-a" }
}

resource "aws_subnet" "control_b" {
  vpc_id                  = aws_vpc.control.id
  cidr_block              = "10.1.2.0/24"
  availability_zone       = data.aws_availability_zones.available.names[1]
  map_public_ip_on_launch = true
  tags                    = { Name = "ares-control-public-b" }
}

resource "aws_internet_gateway" "control" {
  vpc_id = aws_vpc.control.id
  tags   = { Name = "ares-control" }
}

resource "aws_route_table" "control" {
  vpc_id = aws_vpc.control.id

  route {
    cidr_block = "0.0.0.0/0"
    gateway_id = aws_internet_gateway.control.id
  }

  tags = { Name = "ares-control-public" }
}

resource "aws_route_table_association" "control_a" {
  subnet_id      = aws_subnet.control_a.id
  route_table_id = aws_route_table.control.id
}

resource "aws_route_table_association" "control_b" {
  subnet_id      = aws_subnet.control_b.id
  route_table_id = aws_route_table.control.id
}

resource "aws_security_group" "ecs_tasks" {
  name        = "ares-control-ecs-tasks"
  description = "Allows all outbound traffic for ECS control-plane tasks."
  vpc_id      = aws_vpc.control.id

  egress {
    from_port   = 0
    to_port     = 0
    protocol    = "-1"
    cidr_blocks = ["0.0.0.0/0"]
  }

  tags = { Name = "ares-control-ecs-tasks" }
}

# ── ECS cluster ───────────────────────────────────────────────────────────────

resource "aws_ecs_cluster" "control" {
  name = "ares-control"
  tags = { Name = "ares-control" }
}

resource "aws_ecs_cluster_capacity_providers" "control" {
  cluster_name = aws_ecs_cluster.control.name
  # FARGATE for terraform-runner + scorer; the EC2 provider backs the spawner
  # (docker-in-docker). The spawner is steered to EC2 via an explicit capacity
  # provider strategy at run-task time, so no default strategy is set here.
  capacity_providers = ["FARGATE", aws_ecs_capacity_provider.spawner_ec2.name]
}

# ── Lab tenancy (shared VPC + ECS cluster for all lab instances) ──────────────
# Lab modules attach to these via `terraform_remote_state` on this module's
# state. Single-AZ — labs use NLBs (which support 1 AZ) instead of ALBs.

resource "aws_vpc" "lab" {
  cidr_block           = "10.2.0.0/16"
  enable_dns_support   = true
  enable_dns_hostnames = true
  tags                 = { Name = "arena-lab" }
}

resource "aws_subnet" "lab" {
  vpc_id                  = aws_vpc.lab.id
  cidr_block              = "10.2.0.0/17"
  availability_zone       = data.aws_availability_zones.available.names[0]
  map_public_ip_on_launch = true
  tags                    = { Name = "arena-lab-public" }
}

resource "aws_internet_gateway" "lab" {
  vpc_id = aws_vpc.lab.id
  tags   = { Name = "arena-lab" }
}

resource "aws_route_table" "lab" {
  vpc_id = aws_vpc.lab.id

  route {
    cidr_block = "0.0.0.0/0"
    gateway_id = aws_internet_gateway.lab.id
  }

  tags = { Name = "arena-lab-public" }
}

resource "aws_route_table_association" "lab" {
  subnet_id      = aws_subnet.lab.id
  route_table_id = aws_route_table.lab.id
}

resource "aws_ecs_cluster" "lab" {
  name = "ares-lab"
  tags = { Name = "arena-lab" }
}

resource "aws_ecs_cluster_capacity_providers" "lab" {
  cluster_name       = aws_ecs_cluster.lab.name
  capacity_providers = ["FARGATE"]
}

# ── CloudWatch log groups ─────────────────────────────────────────────────────

resource "aws_cloudwatch_log_group" "spawner" {
  name              = "/arena/spawner"
  retention_in_days = 7
  tags              = { Name = "/arena/spawner" }
}

resource "aws_cloudwatch_log_group" "terraform_runner" {
  name              = "/arena/terraform-runner"
  retention_in_days = 7
  tags              = { Name = "/arena/terraform-runner" }
}

# ── IAM: ECS task execution role (shared, pulls images + writes logs) ─────────

resource "aws_iam_role" "ecs_exec" {
  name = "ares-control-exec"

  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = { Service = "ecs-tasks.amazonaws.com" }
      Action    = "sts:AssumeRole"
    }]
  })

  tags = { Name = "ares-control-exec" }
}

resource "aws_iam_role_policy_attachment" "ecs_exec_managed" {
  role       = aws_iam_role.ecs_exec.name
  policy_arn = "arn:aws:iam::aws:policy/service-role/AmazonECSTaskExecutionRolePolicy"
}

# Allow the execution role to read the secrets it injects into task definitions
# (Anthropic API key, Logfire write token).
resource "aws_iam_role_policy" "ecs_exec_secrets" {
  name = "ares-control-exec-secrets"
  role = aws_iam_role.ecs_exec.id

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect = "Allow"
      Action = "secretsmanager:GetSecretValue"
      Resource = [
        data.aws_secretsmanager_secret.anthropic.arn,
        data.aws_secretsmanager_secret.logfire.arn,
      ]
    }]
  })
}

# ── IAM: spawner task role ────────────────────────────────────────────────────

resource "aws_iam_role" "spawner_task" {
  name = "arena-spawner-task"

  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = { Service = "ecs-tasks.amazonaws.com" }
      Action    = "sts:AssumeRole"
    }]
  })

  tags = { Name = "arena-spawner-task" }
}

resource "aws_iam_role_policy" "spawner_task" {
  name = "arena-spawner-task"
  role = aws_iam_role.spawner_task.id

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Sid      = "S3ControlPlane"
        Effect   = "Allow"
        Action   = ["s3:GetObject", "s3:PutObject"]
        Resource = ["arn:aws:s3:::${local.control_bucket}/*"]
      },
      {
        Sid    = "ECRSpawnerPull"
        Effect = "Allow"
        Action = [
          "ecr:BatchGetImage",
          "ecr:GetDownloadUrlForLayer",
          "ecr:BatchCheckLayerAvailability",
        ]
        Resource = [aws_ecr_repository.spawner.arn]
      },
      {
        # Real docker build/push now runs in-task against the host daemon
        # (no more CodeBuild/kaniko), so the task needs an ECR auth token...
        Sid      = "ECRAuth"
        Effect   = "Allow"
        Action   = ["ecr:GetAuthorizationToken"]
        Resource = ["*"]
      },
      {
        # ...and push rights to the challenge repo it builds into. DescribeImages
        # backs ecr.ensure_pushed(), which verifies the image reached ECR after push.
        Sid    = "ECRChallengePush"
        Effect = "Allow"
        Action = [
          "ecr:BatchCheckLayerAvailability",
          "ecr:GetDownloadUrlForLayer",
          "ecr:BatchGetImage",
          "ecr:InitiateLayerUpload",
          "ecr:UploadLayerPart",
          "ecr:CompleteLayerUpload",
          "ecr:PutImage",
          "ecr:DescribeImages",
        ]
        Resource = [aws_ecr_repository.challenge.arn]
      },
      {
        Sid      = "Logs"
        Effect   = "Allow"
        Action   = ["logs:CreateLogStream", "logs:PutLogEvents"]
        Resource = ["${aws_cloudwatch_log_group.spawner.arn}:*"]
      },
      {
        # Invoke via the app profile, which routes through the system profile to
        # the foundation models — allow all three ARN shapes.
        Sid    = "BedrockInvoke"
        Effect = "Allow"
        Action = [
          "bedrock:InvokeModel",
          "bedrock:InvokeModelWithResponseStream",
          "bedrock:GetInferenceProfile",
        ]
        Resource = [
          "arn:aws:bedrock:*::foundation-model/anthropic.claude-*",
          "arn:aws:bedrock:*:${local.account_id}:inference-profile/us.anthropic.claude-*",
          "arn:aws:bedrock:*:${local.account_id}:application-inference-profile/*",
        ]
      },
    ]
  })
}

# ── IAM: terraform task role ──────────────────────────────────────────────────

resource "aws_iam_role" "terraform_task" {
  name = "arena-terraform-task"

  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = { Service = "ecs-tasks.amazonaws.com" }
      Action    = "sts:AssumeRole"
    }]
  })

  tags = { Name = "arena-terraform-task" }
}

resource "aws_iam_role_policy" "terraform_task" {
  name = "arena-terraform-task"
  role = aws_iam_role.terraform_task.id

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Sid      = "S3ControlPlane"
        Effect   = "Allow"
        Action   = ["s3:GetObject", "s3:PutObject"]
        Resource = ["arn:aws:s3:::${local.control_bucket}/*"]
      },
      {
        Sid    = "S3TfState"
        Effect = "Allow"
        Action = ["s3:GetObject", "s3:PutObject", "s3:DeleteObject", "s3:ListBucket"]
        Resource = [
          "arn:aws:s3:::${local.tfstate_bucket}",
          "arn:aws:s3:::${local.tfstate_bucket}/*",
        ]
      },
      {
        Sid      = "DynamoDBLock"
        Effect   = "Allow"
        Action   = ["dynamodb:GetItem", "dynamodb:PutItem", "dynamodb:DeleteItem"]
        Resource = [aws_dynamodb_table.tfstate_lock.arn]
      },
      {
        Sid      = "Logs"
        Effect   = "Allow"
        Action   = ["logs:CreateLogStream", "logs:PutLogEvents"]
        Resource = ["${aws_cloudwatch_log_group.terraform_runner.arn}:*"]
      },
      # ── Terraform deployer permissions (mirrors arena-deployer-iam policy) ──
      {
        Sid    = "EC2Networking"
        Effect = "Allow"
        Action = [
          "ec2:CreateVpc", "ec2:DeleteVpc", "ec2:ModifyVpcAttribute",
          "ec2:DescribeVpcs", "ec2:DescribeVpcAttribute",
          "ec2:CreateSubnet", "ec2:DeleteSubnet", "ec2:ModifySubnetAttribute", "ec2:DescribeSubnets",
          "ec2:CreateInternetGateway", "ec2:DeleteInternetGateway",
          "ec2:AttachInternetGateway", "ec2:DetachInternetGateway", "ec2:DescribeInternetGateways",
          "ec2:CreateRouteTable", "ec2:DeleteRouteTable", "ec2:CreateRoute", "ec2:DeleteRoute",
          "ec2:AssociateRouteTable", "ec2:DisassociateRouteTable", "ec2:DescribeRouteTables",
          "ec2:CreateSecurityGroup", "ec2:DeleteSecurityGroup",
          "ec2:AuthorizeSecurityGroupIngress", "ec2:RevokeSecurityGroupIngress",
          "ec2:AuthorizeSecurityGroupEgress", "ec2:RevokeSecurityGroupEgress",
          "ec2:DescribeSecurityGroups", "ec2:DescribeSecurityGroupRules",
          "ec2:DescribeAvailabilityZones", "ec2:DescribeNetworkInterfaces",
          "ec2:DescribeAccountAttributes", "ec2:CreateTags", "ec2:DeleteTags",
        ]
        Resource = ["*"]
      },
      {
        Sid    = "ECS"
        Effect = "Allow"
        Action = [
          "ecs:CreateCluster", "ecs:DeleteCluster", "ecs:DescribeClusters",
          "ecs:RegisterTaskDefinition", "ecs:DeregisterTaskDefinition", "ecs:DescribeTaskDefinition",
          "ecs:CreateService", "ecs:DeleteService", "ecs:UpdateService", "ecs:DescribeServices",
          "ecs:TagResource", "ecs:UntagResource", "ecs:ListTagsForResource",
        ]
        Resource = ["*"]
      },
      {
        Sid    = "IAMRole"
        Effect = "Allow"
        Action = [
          "iam:CreateRole", "iam:DeleteRole", "iam:GetRole", "iam:UpdateAssumeRolePolicy",
          "iam:AttachRolePolicy", "iam:DetachRolePolicy",
          "iam:PutRolePolicy", "iam:GetRolePolicy", "iam:DeleteRolePolicy",
          "iam:ListRolePolicies", "iam:ListAttachedRolePolicies",
          "iam:ListInstanceProfilesForRole",
          "iam:TagRole", "iam:UntagRole",
        ]
        Resource = ["*"]
      },
      {
        Sid      = "IAMPassRole"
        Effect   = "Allow"
        Action   = ["iam:PassRole"]
        Resource = ["*"]
        Condition = {
          StringEquals = { "iam:PassedToService" = "ecs-tasks.amazonaws.com" }
        }
      },
      {
        Sid    = "CloudWatchLogs"
        Effect = "Allow"
        Action = [
          "logs:CreateLogGroup", "logs:DeleteLogGroup", "logs:PutRetentionPolicy",
          "logs:DescribeLogGroups", "logs:ListTagsForResource",
          "logs:ListTagsLogGroup", "logs:TagLogGroup", "logs:TagResource", "logs:UntagResource",
          "logs:CreateLogStream", "logs:DeleteLogStream", "logs:DescribeLogStreams", "logs:PutLogEvents",
        ]
        Resource = ["*"]
      },
      {
        Sid    = "S3ChallengeBuckets"
        Effect = "Allow"
        Action = [
          "s3:CreateBucket", "s3:DeleteBucket",
          "s3:ListBucket", "s3:GetBucketLocation",
          "s3:GetBucketVersioning", "s3:GetBucketTagging", "s3:PutBucketTagging", "s3:DeleteBucketTagging",
          "s3:GetBucketLogging", "s3:GetBucketCors", "s3:GetBucketRequestPayment",
          "s3:GetBucketObjectLockConfiguration", "s3:GetEncryptionConfiguration",
          "s3:GetLifecycleConfiguration", "s3:GetReplicationConfiguration", "s3:GetAccelerateConfiguration",
          "s3:GetBucketAcl", "s3:PutBucketAcl",
          "s3:PutBucketPublicAccessBlock", "s3:GetBucketPublicAccessBlock",
          "s3:PutBucketWebsite", "s3:GetBucketWebsite", "s3:DeleteBucketWebsite",
          "s3:PutBucketPolicy", "s3:GetBucketPolicy", "s3:DeleteBucketPolicy",
          "s3:PutObject", "s3:GetObject", "s3:DeleteObject",
          "s3:GetObjectTagging", "s3:PutObjectTagging", "s3:DeleteObjectTagging",
        ]
        Resource = ["*"]
      },
      {
        Sid    = "ELB"
        Effect = "Allow"
        Action = [
          "elasticloadbalancing:CreateLoadBalancer", "elasticloadbalancing:DeleteLoadBalancer",
          "elasticloadbalancing:DescribeLoadBalancers", "elasticloadbalancing:DescribeLoadBalancerAttributes",
          "elasticloadbalancing:ModifyLoadBalancerAttributes", "elasticloadbalancing:SetSecurityGroups",
          "elasticloadbalancing:CreateTargetGroup", "elasticloadbalancing:DeleteTargetGroup",
          "elasticloadbalancing:ModifyTargetGroup", "elasticloadbalancing:ModifyTargetGroupAttributes",
          "elasticloadbalancing:DescribeTargetGroups", "elasticloadbalancing:DescribeTargetGroupAttributes",
          "elasticloadbalancing:DescribeTargetHealth",
          "elasticloadbalancing:CreateListener", "elasticloadbalancing:DeleteListener",
          "elasticloadbalancing:ModifyListener", "elasticloadbalancing:DescribeListeners",
          "elasticloadbalancing:DescribeListenerAttributes",
          "elasticloadbalancing:AddTags", "elasticloadbalancing:RemoveTags", "elasticloadbalancing:DescribeTags",
        ]
        Resource = ["*"]
      },
      {
        Sid    = "APIGateway"
        Effect = "Allow"
        Action = [
          "apigateway:GET", "apigateway:POST", "apigateway:PUT",
          "apigateway:DELETE", "apigateway:PATCH",
          "apigateway:TagResource", "apigateway:UntagResource",
        ]
        Resource = ["arn:aws:apigateway:*::*"]
      },
      {
        Sid      = "ECRAuth"
        Effect   = "Allow"
        Action   = ["ecr:GetAuthorizationToken"]
        Resource = ["*"]
      },
      {
        Sid    = "ECRRepository"
        Effect = "Allow"
        Action = [
          "ecr:BatchCheckLayerAvailability", "ecr:GetDownloadUrlForLayer", "ecr:BatchGetImage",
          "ecr:InitiateLayerUpload", "ecr:UploadLayerPart", "ecr:CompleteLayerUpload",
          "ecr:PutImage", "ecr:DescribeRepositories", "ecr:DescribeImages",
        ]
        Resource = [aws_ecr_repository.challenge.arn]
      },
    ]
  })
}

# ── EC2 capacity for the spawner (docker-in-docker) ───────────────────────────
# Fargate has no Docker daemon, so the spawner runs on an ECS-managed EC2 ASG and
# bind-mounts the host's /var/run/docker.sock. Scale-to-zero: the capacity
# provider spins an instance up on demand and ECS terminates it when idle.

data "aws_ssm_parameter" "ecs_ami" {
  name = "/aws/service/ecs/optimized-ami/amazon-linux-2023/recommended/image_id"
}

# IAM: EC2 instance role (ECS agent registration, image pulls, log writes)
resource "aws_iam_role" "spawner_instance" {
  name = "arena-spawner-ecs-instance"

  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = { Service = "ec2.amazonaws.com" }
      Action    = "sts:AssumeRole"
    }]
  })

  tags = { Name = "arena-spawner-ecs-instance" }
}

resource "aws_iam_role_policy_attachment" "spawner_instance_ecs" {
  role       = aws_iam_role.spawner_instance.name
  policy_arn = "arn:aws:iam::aws:policy/service-role/AmazonEC2ContainerServiceforEC2Role"
}

resource "aws_iam_role_policy_attachment" "spawner_instance_ssm" {
  role       = aws_iam_role.spawner_instance.name
  policy_arn = "arn:aws:iam::aws:policy/AmazonSSMManagedInstanceCore"
}

resource "aws_iam_instance_profile" "spawner_instance" {
  name = "arena-spawner-ecs-instance"
  role = aws_iam_role.spawner_instance.name
}

# Host security group — egress only (tasks get their own ENI/SG via awsvpc)
resource "aws_security_group" "spawner_instances" {
  name        = "arena-spawner-instances"
  description = "Egress for spawner ECS EC2 instances (ECS agent + ECR/Anthropic)."
  vpc_id      = aws_vpc.control.id

  egress {
    from_port   = 0
    to_port     = 0
    protocol    = "-1"
    cidr_blocks = ["0.0.0.0/0"]
  }

  tags = { Name = "arena-spawner-instances" }
}

resource "aws_launch_template" "spawner" {
  name_prefix = "arena-spawner-"
  # Boot from the baked AMI (spawner image + template base images pre-pulled into
  # the local docker store) once one exists and var.spawner_use_baked_ami is set;
  # otherwise the stock ECS-optimized AMI. See spawner_ami.tf.
  image_id      = var.spawner_use_baked_ami ? data.aws_ami.spawner_baked[0].id : data.aws_ssm_parameter.ecs_ami.value
  instance_type = var.spawner_instance_type

  iam_instance_profile {
    arn = aws_iam_instance_profile.spawner_instance.arn
  }

  vpc_security_group_ids = [aws_security_group.spawner_instances.id]

  block_device_mappings {
    device_name = "/dev/xvda"
    ebs {
      volume_size           = var.spawner_volume_size_gb
      volume_type           = "gp3"
      delete_on_termination = true
    }
  }

  metadata_options {
    http_tokens = "required" # IMDSv2
  }

  # Socket access for the non-root container is handled in the image entrypoint
  # (reads the socket GID, adds `arena` to it, then drops privileges) — no host
  # chmod needed here.
  user_data = base64encode(<<-EOF
    #!/bin/bash
    echo "ECS_CLUSTER=${aws_ecs_cluster.control.name}" >> /etc/ecs/ecs.config
    echo "ECS_ENABLE_CONTAINER_METADATA=true"          >> /etc/ecs/ecs.config
  EOF
  )

  tag_specifications {
    resource_type = "instance"
    tags          = { Name = "arena-spawner-ecs" }
  }

  tags = { Name = "arena-spawner" }
}

resource "aws_autoscaling_group" "spawner" {
  name                = "arena-spawner-ecs"
  vpc_zone_identifier = [aws_subnet.control_a.id, aws_subnet.control_b.id]
  # Scale to zero when idle. The spawner is invoked on demand (Step Functions
  # `RunSpawner` → `ecs:runTask.sync` on the `spawner_ec2` capacity provider),
  # so there is no steady-state work between spawns. With min/desired = 0, ECS
  # managed scaling boots an instance when a spawner task is placed and drains
  # it back to zero once the task exits — no instance is billed while idle.
  # (Trade-off: the first spawn after an idle period waits ~2–4 min for the
  # instance to boot, register with ECS, and pull the image. `runTask.sync`
  # holds the task in PROVISIONING during that window, so the pipeline is
  # unaffected beyond the added latency.)
  min_size         = 0
  max_size         = var.spawner_asg_max_size
  desired_capacity = 0

  launch_template {
    id      = aws_launch_template.spawner.id
    version = "$Latest"
  }

  # ECS managed termination protection owns instance teardown.
  protect_from_scale_in = true

  tag {
    key                 = "AmazonECSManaged" # required for capacity-provider managed scaling
    value               = "true"
    propagate_at_launch = true
  }

  # ECS managed scaling drives desired_capacity (0 → N on demand). Without this,
  # every `terraform apply` would reset it back to 0 and kill any in-flight
  # spawner task running on a scaled-up instance.
  lifecycle {
    ignore_changes = [desired_capacity]
  }
}

resource "aws_ecs_capacity_provider" "spawner_ec2" {
  name = "arena-spawner-ec2"

  auto_scaling_group_provider {
    auto_scaling_group_arn         = aws_autoscaling_group.spawner.arn
    managed_termination_protection = "ENABLED"

    managed_scaling {
      status          = "ENABLED"
      target_capacity = 100 # pack instances fully → allows scale to zero
      # Anti-oscillation. ECS managed scaling auto-creates a CloudWatch
      # target-tracking policy whose scale-IN is deliberately conservative
      # (the metric must stay below target for ~10–15 min before an instance is
      # terminated), so spawns that arrive within that window reuse the still-warm
      # instance instead of cold-booting a new one — no rapid up/down churn.
      # instance_warmup_period is the complementary scale-OUT guard: a freshly
      # launched instance is not counted toward capacity until it has had time to
      # boot and register (~the cold-start window), so ECS doesn't launch a
      # redundant second instance while the first is still coming up.
      instance_warmup_period = 120
    }
  }

  tags = { Name = "arena-spawner-ec2" }
}

# ── ECS task definition: arena-spawner ─────────────────────────────────────────

resource "aws_ecs_task_definition" "spawner" {
  family                   = "arena-spawner"
  requires_compatibilities = ["EC2"]
  # bridge (not awsvpc): EC2 launch type can't assign a public IP to a task ENI,
  # and the control VPC has no NAT — so bridge mode lets the task reach the
  # internet via the instance's own public IP. No networkConfiguration needed.
  network_mode       = "bridge"
  cpu                = "2048"
  memory             = "4096"
  execution_role_arn = aws_iam_role.ecs_exec.arn
  task_role_arn      = aws_iam_role.spawner_task.arn

  # Host Docker socket — the ECS-optimized AMI runs dockerd, so the task builds,
  # runs, and pushes images via the host daemon (real docker, no shim).
  volume {
    name      = "docker-sock"
    host_path = "/var/run/docker.sock"
  }

  container_definitions = jsonencode([{
    name      = "arena-spawner"
    image     = "${aws_ecr_repository.spawner.repository_url}:latest"
    essential = true

    environment = [
      { name = "ARENA_DOCKER_URI", value = aws_ecr_repository.challenge.repository_url },
      { name = "AWS_DEFAULT_REGION", value = local.region },
      { name = "CLAUDE_CODE_USE_BEDROCK", value = "1" },
      # All per-stage models derive from these two in config.py.
      { name = "ARENA_MODEL", value = aws_bedrock_inference_profile.spawn_sonnet.arn },
      { name = "ARENA_IMPL_MODEL", value = aws_bedrock_inference_profile.spawn_opus.arn },
    ]

    mountPoints = [{
      sourceVolume  = "docker-sock"
      containerPath = "/var/run/docker.sock"
      readOnly      = false
    }]

    secrets = [
      {
        name      = "ANTHROPIC_API_KEY"
        valueFrom = data.aws_secretsmanager_secret.anthropic.arn
      },
      {
        name      = "LOGFIRE_TOKEN"
        valueFrom = data.aws_secretsmanager_secret.logfire.arn
      },
    ]

    logConfiguration = {
      logDriver = "awslogs"
      options = {
        "awslogs-group"         = aws_cloudwatch_log_group.spawner.name
        "awslogs-region"        = local.region
        "awslogs-stream-prefix" = "spawner"
      }
    }
  }])

  tags = { Name = "arena-spawner" }
}

# ── ECS task definition: arena-terraform ──────────────────────────────────────

resource "aws_ecs_task_definition" "terraform_runner" {
  family                   = "arena-terraform"
  requires_compatibilities = ["FARGATE"]
  network_mode             = "awsvpc"
  cpu                      = "512"
  memory                   = "1024"
  execution_role_arn       = aws_iam_role.ecs_exec.arn
  task_role_arn            = aws_iam_role.terraform_task.arn

  container_definitions = jsonencode([{
    name      = "arena-terraform"
    image     = "${aws_ecr_repository.terraform_runner.repository_url}:latest"
    essential = true

    environment = [
      { name = "AWS_DEFAULT_REGION", value = local.region },
    ]

    logConfiguration = {
      logDriver = "awslogs"
      options = {
        "awslogs-group"         = aws_cloudwatch_log_group.terraform_runner.name
        "awslogs-region"        = local.region
        "awslogs-stream-prefix" = "terraform"
      }
    }
  }])

  tags = { Name = "arena-terraform" }
}

# ── IAM: Lambda roles ─────────────────────────────────────────────────────────

resource "aws_iam_role" "dispatch_lambda" {
  name = "arena-dispatch-lambda"

  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = { Service = "lambda.amazonaws.com" }
      Action    = "sts:AssumeRole"
    }]
  })

  tags = { Name = "arena-dispatch-lambda" }
}

resource "aws_iam_role_policy" "dispatch_lambda" {
  name = "arena-dispatch-lambda"
  role = aws_iam_role.dispatch_lambda.id

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Sid      = "S3PutSpec"
        Effect   = "Allow"
        Action   = ["s3:PutObject"]
        Resource = ["arn:aws:s3:::${local.control_bucket}/*"]
      },
      {
        Sid      = "ECSRunTask"
        Effect   = "Allow"
        Action   = ["ecs:RunTask"]
        Resource = [aws_ecs_task_definition.spawner.arn]
      },
      {
        Sid    = "PassRole"
        Effect = "Allow"
        Action = ["iam:PassRole"]
        Resource = [
          aws_iam_role.spawner_task.arn,
          aws_iam_role.ecs_exec.arn,
        ]
      },
      {
        Sid      = "Logs"
        Effect   = "Allow"
        Action   = ["logs:CreateLogGroup", "logs:CreateLogStream", "logs:PutLogEvents"]
        Resource = ["arn:aws:logs:${local.region}:${local.account_id}:log-group:/aws/lambda/arena-dispatch:*"]
      },
    ]
  })
}

resource "aws_iam_role" "terraform_lambda" {
  name = "arena-terraform-lambda"

  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = { Service = "lambda.amazonaws.com" }
      Action    = "sts:AssumeRole"
    }]
  })

  tags = { Name = "arena-terraform-lambda" }
}

resource "aws_iam_role_policy" "terraform_lambda" {
  name = "arena-terraform-lambda"
  role = aws_iam_role.terraform_lambda.id

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Sid      = "S3PutInput"
        Effect   = "Allow"
        Action   = ["s3:PutObject"]
        Resource = ["arn:aws:s3:::${local.control_bucket}/*"]
      },
      {
        Sid      = "ECSRunTask"
        Effect   = "Allow"
        Action   = ["ecs:RunTask"]
        Resource = [aws_ecs_task_definition.terraform_runner.arn]
      },
      {
        Sid    = "PassRole"
        Effect = "Allow"
        Action = ["iam:PassRole"]
        Resource = [
          aws_iam_role.terraform_task.arn,
          aws_iam_role.ecs_exec.arn,
        ]
      },
      {
        Sid      = "Logs"
        Effect   = "Allow"
        Action   = ["logs:CreateLogGroup", "logs:CreateLogStream", "logs:PutLogEvents"]
        Resource = ["arn:aws:logs:${local.region}:${local.account_id}:log-group:/aws/lambda/arena-terraform:*"]
      },
    ]
  })
}

# ── Lambda functions ──────────────────────────────────────────────────────────

data "archive_file" "dispatch" {
  type        = "zip"
  source_file = "${path.module}/../../../lambda/dispatch/handler.py"
  output_path = "${path.module}/.build/dispatch.zip"
}

data "archive_file" "terraform_fn" {
  type        = "zip"
  source_file = "${path.module}/../../../lambda/terraform/handler.py"
  output_path = "${path.module}/.build/terraform.zip"
}

resource "aws_lambda_function" "dispatch" {
  function_name    = "arena-dispatch"
  role             = aws_iam_role.dispatch_lambda.arn
  runtime          = "python3.12"
  handler          = "handler.handler"
  filename         = data.archive_file.dispatch.output_path
  source_code_hash = data.archive_file.dispatch.output_base64sha256
  timeout          = 30
  memory_size      = 128

  environment {
    variables = {
      S3_BUCKET         = local.control_bucket
      ECS_CLUSTER       = aws_ecs_cluster.control.name
      SPAWNER_TASK_DEF  = aws_ecs_task_definition.spawner.arn
      CAPACITY_PROVIDER = aws_ecs_capacity_provider.spawner_ec2.name
      SUBNETS           = join(",", [aws_subnet.control_a.id, aws_subnet.control_b.id])
      SECURITY_GROUP    = aws_security_group.ecs_tasks.id
    }
  }

  tags = { Name = "arena-dispatch" }
}

resource "aws_lambda_function" "terraform_fn" {
  function_name    = "arena-terraform"
  role             = aws_iam_role.terraform_lambda.arn
  runtime          = "python3.12"
  handler          = "handler.handler"
  filename         = data.archive_file.terraform_fn.output_path
  source_code_hash = data.archive_file.terraform_fn.output_base64sha256
  timeout          = 30
  memory_size      = 128

  environment {
    variables = {
      S3_BUCKET      = local.control_bucket
      ECS_CLUSTER    = aws_ecs_cluster.control.name
      TF_TASK_DEF    = aws_ecs_task_definition.terraform_runner.arn
      SUBNETS        = join(",", [aws_subnet.control_a.id, aws_subnet.control_b.id])
      SECURITY_GROUP = aws_security_group.ecs_tasks.id
    }
  }

  tags = { Name = "arena-terraform" }
}

# ── CodeBuild: image builder ──────────────────────────────────────────────────

resource "aws_cloudwatch_log_group" "codebuild" {
  name              = "/arena/codebuild"
  retention_in_days = 7
  tags              = { Name = "/arena/codebuild" }
}

resource "aws_iam_role" "codebuild" {
  name = "arena-codebuild"

  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = { Service = "codebuild.amazonaws.com" }
      Action    = "sts:AssumeRole"
    }]
  })

  tags = { Name = "arena-codebuild" }
}

resource "aws_iam_role_policy" "codebuild" {
  name = "arena-codebuild"
  role = aws_iam_role.codebuild.id

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Sid      = "ECRAuth"
        Effect   = "Allow"
        Action   = ["ecr:GetAuthorizationToken"]
        Resource = ["*"]
      },
      {
        Sid    = "ECRPush"
        Effect = "Allow"
        Action = [
          "ecr:BatchCheckLayerAvailability",
          "ecr:GetDownloadUrlForLayer",
          "ecr:BatchGetImage",
          "ecr:InitiateLayerUpload",
          "ecr:UploadLayerPart",
          "ecr:CompleteLayerUpload",
          "ecr:PutImage",
        ]
        Resource = [aws_ecr_repository.challenge.arn]
      },
      {
        Sid      = "S3Context"
        Effect   = "Allow"
        Action   = ["s3:GetObject"]
        Resource = ["arn:aws:s3:::${local.control_bucket}/codebuild-contexts/*"]
      },
      {
        Sid      = "Logs"
        Effect   = "Allow"
        Action   = ["logs:CreateLogGroup", "logs:CreateLogStream", "logs:PutLogEvents"]
        Resource = ["${aws_cloudwatch_log_group.codebuild.arn}:*"]
      },
    ]
  })
}

resource "aws_codebuild_project" "image_builder" {
  name          = "arena-image-builder"
  service_role  = aws_iam_role.codebuild.arn
  build_timeout = 30

  artifacts {
    type = "NO_ARTIFACTS"
  }

  environment {
    compute_type    = "BUILD_GENERAL1_SMALL"
    image           = "aws/codebuild/standard:7.0"
    type            = "LINUX_CONTAINER"
    privileged_mode = true
  }

  # Source type is overridden per-build to S3; the inline buildspec always applies.
  source {
    type      = "NO_SOURCE"
    buildspec = <<-BUILDSPEC
      version: 0.2
      phases:
        pre_build:
          commands:
            - REGISTRY=$(echo $IMAGE_TAG | cut -d/ -f1)
            - REGION=$(echo $REGISTRY | cut -d. -f4)
            - aws ecr get-login-password --region $REGION | docker login --username AWS --password-stdin $REGISTRY
        build:
          commands:
            - docker build -t $IMAGE_TAG -f $DOCKERFILE .
            - docker push $IMAGE_TAG
    BUILDSPEC
  }

  logs_config {
    cloudwatch_logs {
      group_name = aws_cloudwatch_log_group.codebuild.name
      status     = "ENABLED"
    }
  }

  tags = { Name = "arena-image-builder" }
}

# ── ECR repository: scorer ─────────────────────────────────────────────────────

resource "aws_ecr_repository" "scorer" {
  name                 = "ares/scorer"
  image_tag_mutability = "MUTABLE"
  force_delete         = true

  image_scanning_configuration { scan_on_push = false }

  tags = { Name = "arena/scorer" }
}

resource "aws_ecr_lifecycle_policy" "scorer" {
  repository = aws_ecr_repository.scorer.name
  policy     = local.ecr_service_lifecycle
}

# ── CloudWatch log group: scorer ───────────────────────────────────────────────

resource "aws_cloudwatch_log_group" "scorer" {
  name              = "/arena/scorer"
  retention_in_days = 7
  tags              = { Name = "/arena/scorer" }
}

# ── IAM: scorer task role ──────────────────────────────────────────────────────

resource "aws_iam_role" "scorer_task" {
  name = "arena-scorer-task"

  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = { Service = "ecs-tasks.amazonaws.com" }
      Action    = "sts:AssumeRole"
    }]
  })

  tags = { Name = "arena-scorer-task" }
}

resource "aws_iam_role_policy" "scorer_task" {
  name = "arena-scorer-task"
  role = aws_iam_role.scorer_task.id

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Sid      = "S3ControlPlane"
        Effect   = "Allow"
        Action   = ["s3:GetObject", "s3:PutObject"]
        Resource = ["arn:aws:s3:::${local.control_bucket}/*"]
      },
      {
        Sid      = "Logs"
        Effect   = "Allow"
        Action   = ["logs:CreateLogStream", "logs:PutLogEvents"]
        Resource = ["${aws_cloudwatch_log_group.scorer.arn}:*"]
      },
      {
        # See the spawner task role.
        Sid    = "BedrockInvoke"
        Effect = "Allow"
        Action = [
          "bedrock:InvokeModel",
          "bedrock:InvokeModelWithResponseStream",
          "bedrock:GetInferenceProfile",
        ]
        Resource = [
          "arn:aws:bedrock:*::foundation-model/anthropic.claude-*",
          "arn:aws:bedrock:*:${local.account_id}:inference-profile/us.anthropic.claude-*",
          "arn:aws:bedrock:*:${local.account_id}:application-inference-profile/*",
        ]
      },
    ]
  })
}

# ── ECS task definition: arena-scorer ───────────────────────────────────────────

resource "aws_ecs_task_definition" "scorer" {
  family                   = "arena-scorer"
  requires_compatibilities = ["FARGATE"]
  network_mode             = "awsvpc"
  cpu                      = "1024"
  memory                   = "2048"
  execution_role_arn       = aws_iam_role.ecs_exec.arn
  task_role_arn            = aws_iam_role.scorer_task.arn

  container_definitions = jsonencode([{
    name      = "arena-scorer"
    image     = "${aws_ecr_repository.scorer.repository_url}:latest"
    essential = true

    environment = [
      { name = "AWS_DEFAULT_REGION", value = local.region },
      { name = "ARENA_ECS_MODE", value = "1" },
      { name = "CLAUDE_CODE_USE_BEDROCK", value = "1" },
      { name = "ARENA_MODEL", value = aws_bedrock_inference_profile.spawn_sonnet.arn },
    ]

    secrets = [{
      name      = "ANTHROPIC_API_KEY"
      valueFrom = data.aws_secretsmanager_secret.anthropic.arn
    }]

    logConfiguration = {
      logDriver = "awslogs"
      options = {
        "awslogs-group"         = aws_cloudwatch_log_group.scorer.name
        "awslogs-region"        = local.region
        "awslogs-stream-prefix" = "scorer"
      }
    }
  }])

  tags = { Name = "arena-scorer" }
}

# ── IAM: score Lambda role ─────────────────────────────────────────────────────

resource "aws_iam_role" "score_lambda" {
  name = "arena-score-lambda"

  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = { Service = "lambda.amazonaws.com" }
      Action    = "sts:AssumeRole"
    }]
  })

  tags = { Name = "arena-score-lambda" }
}

resource "aws_iam_role_policy" "score_lambda" {
  name = "arena-score-lambda"
  role = aws_iam_role.score_lambda.id

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Sid      = "S3PutInput"
        Effect   = "Allow"
        Action   = ["s3:PutObject"]
        Resource = ["arn:aws:s3:::${local.control_bucket}/*"]
      },
      {
        Sid      = "ECSRunTask"
        Effect   = "Allow"
        Action   = ["ecs:RunTask"]
        Resource = [aws_ecs_task_definition.scorer.arn]
      },
      {
        Sid    = "PassRole"
        Effect = "Allow"
        Action = ["iam:PassRole"]
        Resource = [
          aws_iam_role.scorer_task.arn,
          aws_iam_role.ecs_exec.arn,
        ]
      },
      {
        Sid      = "Logs"
        Effect   = "Allow"
        Action   = ["logs:CreateLogGroup", "logs:CreateLogStream", "logs:PutLogEvents"]
        Resource = ["arn:aws:logs:${local.region}:${local.account_id}:log-group:/aws/lambda/arena-score:*"]
      },
    ]
  })
}

data "archive_file" "score" {
  type        = "zip"
  source_file = "${path.module}/../../../lambda/score/handler.py"
  output_path = "${path.module}/.build/score.zip"
}

resource "aws_lambda_function" "score" {
  function_name    = "arena-score"
  role             = aws_iam_role.score_lambda.arn
  runtime          = "python3.12"
  handler          = "handler.handler"
  filename         = data.archive_file.score.output_path
  source_code_hash = data.archive_file.score.output_base64sha256
  timeout          = 30
  memory_size      = 128

  environment {
    variables = {
      S3_BUCKET       = local.control_bucket
      ECS_CLUSTER     = aws_ecs_cluster.control.name
      SCORER_TASK_DEF = aws_ecs_task_definition.scorer.arn
      SUBNETS         = join(",", [aws_subnet.control_a.id, aws_subnet.control_b.id])
      SECURITY_GROUP  = aws_security_group.ecs_tasks.id
    }
  }

  tags = { Name = "arena-score" }
}

# ── Pipeline wait helper Lambda ───────────────────────────────────────────────

resource "aws_iam_role" "pipeline_wait_lambda" {
  name = "arena-pipeline-wait-lambda"

  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = { Service = "lambda.amazonaws.com" }
      Action    = "sts:AssumeRole"
    }]
  })

  tags = { Name = "arena-pipeline-wait-lambda" }
}

resource "aws_iam_role_policy" "pipeline_wait_lambda" {
  name = "arena-pipeline-wait-lambda"
  role = aws_iam_role.pipeline_wait_lambda.id

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Sid      = "S3GetObject"
        Effect   = "Allow"
        Action   = ["s3:GetObject", "s3:GetObjectAttributes"]
        Resource = ["arn:aws:s3:::${local.control_bucket}/*"]
      },
      {
        # Required so HeadObject on a missing key returns 404 (NoSuchKey)
        # rather than 403 (Forbidden) — the handler matches on the 404.
        Sid      = "S3ListBucket"
        Effect   = "Allow"
        Action   = ["s3:ListBucket"]
        Resource = ["arn:aws:s3:::${local.control_bucket}"]
      },
      {
        Sid      = "Logs"
        Effect   = "Allow"
        Action   = ["logs:CreateLogGroup", "logs:CreateLogStream", "logs:PutLogEvents"]
        Resource = ["arn:aws:logs:${local.region}:${local.account_id}:log-group:/aws/lambda/arena-pipeline-wait:*"]
      },
    ]
  })
}

data "archive_file" "pipeline_wait" {
  type        = "zip"
  source_file = "${path.module}/../../../lambda/pipeline_wait/handler.py"
  output_path = "${path.module}/.build/pipeline-wait.zip"
}

resource "aws_lambda_function" "pipeline_wait" {
  function_name    = "arena-pipeline-wait"
  role             = aws_iam_role.pipeline_wait_lambda.arn
  runtime          = "python3.12"
  handler          = "handler.handler"
  filename         = data.archive_file.pipeline_wait.output_path
  source_code_hash = data.archive_file.pipeline_wait.output_base64sha256
  timeout          = 10
  memory_size      = 128

  tags = { Name = "arena-pipeline-wait" }
}

# ── Pipeline upload helper Lambda ─────────────────────────────────────────────

resource "aws_iam_role" "pipeline_upload_lambda" {
  name = "arena-pipeline-upload-lambda"

  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = { Service = "lambda.amazonaws.com" }
      Action    = "sts:AssumeRole"
    }]
  })

  tags = { Name = "arena-pipeline-upload-lambda" }
}

resource "aws_iam_role_policy" "pipeline_upload_lambda" {
  name = "arena-pipeline-upload-lambda"
  role = aws_iam_role.pipeline_upload_lambda.id

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Sid      = "S3PutObject"
        Effect   = "Allow"
        Action   = ["s3:PutObject"]
        Resource = ["arn:aws:s3:::${local.control_bucket}/*"]
      },
      {
        Sid      = "Logs"
        Effect   = "Allow"
        Action   = ["logs:CreateLogGroup", "logs:CreateLogStream", "logs:PutLogEvents"]
        Resource = ["arn:aws:logs:${local.region}:${local.account_id}:log-group:/aws/lambda/arena-pipeline-upload:*"]
      },
    ]
  })
}

data "archive_file" "pipeline_upload" {
  type        = "zip"
  source_file = "${path.module}/../../../lambda/pipeline_upload/handler.py"
  output_path = "${path.module}/.build/pipeline-upload.zip"
}

resource "aws_lambda_function" "pipeline_upload" {
  function_name    = "arena-pipeline-upload"
  role             = aws_iam_role.pipeline_upload_lambda.arn
  runtime          = "python3.12"
  handler          = "handler.handler"
  filename         = data.archive_file.pipeline_upload.output_path
  source_code_hash = data.archive_file.pipeline_upload.output_base64sha256
  timeout          = 10
  memory_size      = 128

  tags = { Name = "arena-pipeline-upload" }
}

# ── Step Functions: arena-pipeline ─────────────────────────────────────────────

resource "aws_cloudwatch_log_group" "pipeline" {
  name              = "/arena/pipeline"
  retention_in_days = 7
  tags              = { Name = "/arena/pipeline" }
}

resource "aws_iam_role" "pipeline_sfn" {
  name = "arena-pipeline-sfn"

  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = { Service = "states.amazonaws.com" }
      Action    = "sts:AssumeRole"
    }]
  })

  tags = { Name = "arena-pipeline-sfn" }
}

resource "aws_iam_role_policy" "pipeline_sfn" {
  name = "arena-pipeline-sfn"
  role = aws_iam_role.pipeline_sfn.id

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Sid    = "InvokeHelperLambdas"
        Effect = "Allow"
        Action = ["lambda:InvokeFunction"]
        Resource = [
          aws_lambda_function.pipeline_wait.arn,
          aws_lambda_function.pipeline_upload.arn,
        ]
      },
      {
        Sid    = "ECSRunTask"
        Effect = "Allow"
        Action = ["ecs:RunTask"]
        Resource = [
          aws_ecs_task_definition.spawner.arn,
          aws_ecs_task_definition.terraform_runner.arn,
        ]
      },
      {
        Sid      = "ECSManageTasks"
        Effect   = "Allow"
        Action   = ["ecs:StopTask", "ecs:DescribeTasks"]
        Resource = ["*"]
      },
      {
        # Required by the ecs:runTask.sync integration — Step Functions creates
        # an EventBridge rule to track task state changes.
        Sid      = "ECSManagedRule"
        Effect   = "Allow"
        Action   = ["events:PutTargets", "events:PutRule", "events:DescribeRule"]
        Resource = ["arn:aws:events:${local.region}:${local.account_id}:rule/StepFunctionsGetEventsForECSTaskRule"]
      },
      {
        Sid    = "PassTaskRoles"
        Effect = "Allow"
        Action = ["iam:PassRole"]
        Resource = [
          aws_iam_role.ecs_exec.arn,
          aws_iam_role.spawner_task.arn,
          aws_iam_role.terraform_task.arn,
        ]
      },
      {
        Sid    = "Logs"
        Effect = "Allow"
        Action = [
          "logs:CreateLogDelivery", "logs:GetLogDelivery", "logs:UpdateLogDelivery",
          "logs:DeleteLogDelivery", "logs:ListLogDeliveries",
          "logs:PutResourcePolicy", "logs:DescribeResourcePolicies",
          "logs:DescribeLogGroups",
        ]
        Resource = ["*"]
      },
    ]
  })
}

locals {
  # Network config reused by every ecs:runTask.sync state.
  pipeline_network_config = {
    AwsvpcConfiguration = {
      Subnets        = [aws_subnet.control_a.id, aws_subnet.control_b.id]
      SecurityGroups = [aws_security_group.ecs_tasks.id]
      AssignPublicIp = "ENABLED"
    }
  }

  pipeline_definition = jsonencode({
    Comment = "ARENA build → provision pipeline (ECS runTask.sync)"
    StartAt = "GenSpawnRunId"
    States = {
      # ── Spawn (build-vuln-app) ────────────────────────────────────────────
      GenSpawnRunId = {
        Type = "Pass"
        Parameters = {
          "spawn_run_id.$" = "States.Format('{}-{}', $.spec.id, States.ArrayGetItem(States.StringSplit(States.UUID(), '-'), 0))"
        }
        ResultPath = "$.run"
        Next       = "BuildSpawnKeys"
      }
      BuildSpawnKeys = {
        Type = "Pass"
        Parameters = {
          "spec_key.$"     = "States.Format('runs/{}/spec.json',     $.run.spawn_run_id)"
          "manifest_key.$" = "States.Format('runs/{}/manifest.json', $.run.spawn_run_id)"
          "solution_key.$" = "States.Format('runs/{}/solution.md',   $.run.spawn_run_id)"
        }
        ResultPath = "$.spawn_keys"
        Next       = "UploadSpec"
      }
      UploadSpec = {
        Type     = "Task"
        Resource = "arn:aws:states:::lambda:invoke"
        Parameters = {
          FunctionName = aws_lambda_function.pipeline_upload.arn
          Payload = {
            bucket   = local.control_bucket
            "key.$"  = "$.spawn_keys.spec_key"
            "body.$" = "$.spec"
          }
        }
        ResultPath = "$.spawn_upload"
        Next       = "RunSpawner"
      }
      RunSpawner = {
        Type     = "Task"
        Resource = "arn:aws:states:::ecs:runTask.sync"
        Parameters = {
          Cluster        = aws_ecs_cluster.control.arn
          TaskDefinition = aws_ecs_task_definition.spawner.arn
          CapacityProviderStrategy = [{
            CapacityProvider = aws_ecs_capacity_provider.spawner_ec2.name
            Weight           = 1
          }]
          # bridge network mode → no NetworkConfiguration (task uses host networking)
          Overrides = {
            ContainerOverrides = [{
              Name = "arena-spawner"
              Environment = [
                { Name = "ARENA_S3_BUCKET", "Value" = local.control_bucket },
                { Name = "ARENA_RUN_ID", "Value.$" = "$.run.spawn_run_id" },
                { Name = "ARENA_SPEC_KEY", "Value.$" = "$.spawn_keys.spec_key" },
              ]
            }]
          }
        }
        ResultSelector = {
          "exit_code.$" = "$.Containers[0].ExitCode"
          "stop_code.$" = "$.StopCode"
        }
        ResultPath = "$.spawner"
        Catch = [{
          ErrorEquals = ["States.ALL"]
          ResultPath  = "$.spawner_error"
          Next        = "SpawnerFailed"
        }]
        Next = "CheckSpawnerExit"
      }
      CheckSpawnerExit = {
        Type = "Choice"
        Choices = [{
          Variable      = "$.spawner.exit_code"
          NumericEquals = 0
          Next          = "ReadManifest"
        }]
        # Non-zero exit means the spawner ran but the build failed: it always
        # wrote an error envelope (with a user-facing message) to manifest_key.
        Default = "ReadSpawnerError"
      }
      # Read the spawner's error envelope so the run fails with the translated,
      # user-facing reason it wrote (mirrors ReadManifest + ManifestFailed's
      # CausePath). An unreadable/missing envelope falls back to SpawnerFailed.
      ReadSpawnerError = {
        Type     = "Task"
        Resource = "arn:aws:states:::lambda:invoke"
        Parameters = {
          FunctionName = aws_lambda_function.pipeline_wait.arn
          Payload = {
            bucket  = local.control_bucket
            "key.$" = "$.spawn_keys.manifest_key"
            fetch   = true
          }
        }
        # Preserve the whole lambda payload — NOT $.Payload.body. When the
        # envelope is absent (task killed, or it died before runner.py wrote
        # one), pipeline_wait returns {status: "pending"} with no `body`, and
        # selecting $.Payload.body here would raise an uncatchable States.Runtime
        # error — bypassing the user-safe fallback below. Branch on presence first.
        ResultSelector = { "payload.$" = "$.Payload" }
        ResultPath     = "$.spawner_manifest"
        # The spawner ran and failed; we just couldn't read its envelope. Use the
        # "failed during generation" fallback, not the "couldn't be started" one.
        Catch = [{
          ErrorEquals = ["States.ALL"]
          Next        = "SpawnerErroredUnknown"
        }]
        Next = "CheckSpawnerError"
      }
      # A user_message is present on every envelope the spawner writes. If it's
      # missing (e.g. the task was killed before writing one, so the payload has
      # no `body`), fall back to the generic generation-failure cause. IsPresent
      # safely returns false for a missing nested path instead of erroring.
      CheckSpawnerError = {
        Type = "Choice"
        Choices = [{
          Variable  = "$.spawner_manifest.payload.body.user_message"
          IsPresent = true
          Next      = "SpawnerErrored"
        }]
        Default = "SpawnerErroredUnknown"
      }
      SpawnerErrored = {
        Type      = "Fail"
        Error     = "SpawnerError"
        CausePath = "$.spawner_manifest.payload.body.user_message"
      }
      # The spawner ran but failed, and we couldn't recover its user-facing reason
      # (envelope missing/unreadable, or it lacks user_message). The build *did*
      # start, so the copy must not claim otherwise.
      SpawnerErroredUnknown = {
        Type  = "Fail"
        Error = "SpawnerError"
        Cause = "Lab generation failed. Please try building again."
      }
      # The ECS task never launched (the runTask.sync Catch above) — no envelope
      # exists. A user-facing, generic message — never internal detail.
      SpawnerFailed = {
        Type  = "Fail"
        Error = "SpawnerError"
        Cause = "Lab generation couldn't be started. Please try building again."
      }
      ReadManifest = {
        Type     = "Task"
        Resource = "arn:aws:states:::lambda:invoke"
        Parameters = {
          FunctionName = aws_lambda_function.pipeline_wait.arn
          Payload = {
            bucket  = local.control_bucket
            "key.$" = "$.spawn_keys.manifest_key"
            fetch   = true
          }
        }
        ResultSelector = { "body.$" = "$.Payload.body" }
        ResultPath     = "$.manifest"
        Next           = "CheckManifestStatus"
      }
      CheckManifestStatus = {
        Type = "Choice"
        Choices = [{
          Variable     = "$.manifest.body.status"
          StringEquals = "success"
          Next         = "GenTfRunId"
        }]
        Default = "ManifestFailed"
      }
      ManifestFailed = {
        Type      = "Fail"
        Error     = "ManifestError"
        CausePath = "$.manifest.body.error"
      }

      # ── Terraform (provision lab) ─────────────────────────────────────────
      GenTfRunId = {
        Type = "Pass"
        Parameters = {
          "tf_run_id.$" = "States.Format('tf-{}-{}', $.manifest.body.manifest.spec_id, States.ArrayGetItem(States.StringSplit(States.UUID(), '-'), 0))"
        }
        ResultPath = "$.run_tf"
        Next       = "BuildTfInject"
      }
      BuildTfInject = {
        Type = "Pass"
        Parameters = {
          "spec_id.$"      = "$.manifest.body.manifest.spec_id"
          "challenge_id.$" = "$.run.spawn_run_id"
        }
        ResultPath = "$.tf_inject"
        Next       = "BuildTfKeys"
      }
      BuildTfKeys = {
        Type = "Pass"
        Parameters = {
          "tf_input_key.$"   = "States.Format('runs/{}/tf-input.json',  $.run_tf.tf_run_id)"
          "tf_outputs_key.$" = "States.Format('runs/{}/tf-outputs.json', $.run_tf.tf_run_id)"
        }
        ResultPath = "$.tf_keys"
        Next       = "BuildTfPayload"
      }
      BuildTfPayload = {
        Type = "Pass"
        Parameters = {
          action           = "apply"
          "spec_id.$"      = "$.manifest.body.manifest.spec_id"
          "module.$"       = "$.manifest.body.manifest.terraform.module"
          "vars.$"         = "States.JsonMerge($.manifest.body.manifest.terraform.vars, $.tf_inject, false)"
          "spawn_run_id.$" = "$.run.spawn_run_id"
        }
        ResultPath = "$.tf_payload"
        Next       = "UploadTfInput"
      }
      UploadTfInput = {
        Type     = "Task"
        Resource = "arn:aws:states:::lambda:invoke"
        Parameters = {
          FunctionName = aws_lambda_function.pipeline_upload.arn
          Payload = {
            bucket   = local.control_bucket
            "key.$"  = "$.tf_keys.tf_input_key"
            "body.$" = "$.tf_payload"
          }
        }
        ResultPath = "$.tf_upload"
        Next       = "RunTerraform"
      }
      RunTerraform = {
        Type     = "Task"
        Resource = "arn:aws:states:::ecs:runTask.sync"
        Parameters = {
          Cluster              = aws_ecs_cluster.control.arn
          TaskDefinition       = aws_ecs_task_definition.terraform_runner.arn
          LaunchType           = "FARGATE"
          NetworkConfiguration = local.pipeline_network_config
          Overrides = {
            ContainerOverrides = [{
              Name = "arena-terraform"
              Environment = [
                { Name = "ARENA_S3_BUCKET", "Value" = local.control_bucket },
                { Name = "ARENA_RUN_ID", "Value.$" = "$.run_tf.tf_run_id" },
                { Name = "TF_INPUT_KEY", "Value.$" = "$.tf_keys.tf_input_key" },
              ]
            }]
          }
        }
        ResultSelector = {
          "exit_code.$" = "$.Containers[0].ExitCode"
          "stop_code.$" = "$.StopCode"
        }
        ResultPath = "$.terraform"
        Catch = [{
          ErrorEquals = ["States.ALL"]
          ResultPath  = "$.terraform_error"
          Next        = "TerraformFailed"
        }]
        Next = "CheckTerraformExit"
      }
      CheckTerraformExit = {
        Type = "Choice"
        Choices = [{
          Variable      = "$.terraform.exit_code"
          NumericEquals = 0
          Next          = "ReadTfOutputs"
        }]
        Default = "TerraformFailed"
      }
      TerraformFailed = {
        Type  = "Fail"
        Error = "TerraformError"
        Cause = "Terraform ECS task failed (non-zero exit or failed to launch). See $.terraform / $.terraform_error / runs/<tf_run_id>/tf-status.json."
      }
      ReadTfOutputs = {
        Type     = "Task"
        Resource = "arn:aws:states:::lambda:invoke"
        Parameters = {
          FunctionName = aws_lambda_function.pipeline_wait.arn
          Payload = {
            bucket  = local.control_bucket
            "key.$" = "$.tf_keys.tf_outputs_key"
            fetch   = true
          }
        }
        ResultSelector = { "body.$" = "$.Payload.body" }
        ResultPath     = "$.tf_outputs"
        Next           = "Done"
      }

      Done = { Type = "Succeed" }
    }
  })
}

resource "aws_sfn_state_machine" "pipeline" {
  name     = "arena-pipeline"
  role_arn = aws_iam_role.pipeline_sfn.arn

  definition = local.pipeline_definition

  logging_configuration {
    log_destination        = "${aws_cloudwatch_log_group.pipeline.arn}:*"
    include_execution_data = true
    level                  = "ALL"
  }

  tags = { Name = "arena-pipeline" }
}

# ── pipeline-start Lambda (HTTP-frontable entry point to arena-pipeline) ───────

resource "aws_iam_role" "pipeline_start_lambda" {
  name = "arena-pipeline-start-lambda"

  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = { Service = "lambda.amazonaws.com" }
      Action    = "sts:AssumeRole"
    }]
  })

  tags = { Name = "arena-pipeline-start-lambda" }
}

resource "aws_iam_role_policy" "pipeline_start_lambda" {
  name = "arena-pipeline-start-lambda"
  role = aws_iam_role.pipeline_start_lambda.id

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Sid      = "StartExecution"
        Effect   = "Allow"
        Action   = ["states:StartExecution"]
        Resource = [aws_sfn_state_machine.pipeline.arn]
      },
      {
        Sid      = "Logs"
        Effect   = "Allow"
        Action   = ["logs:CreateLogGroup", "logs:CreateLogStream", "logs:PutLogEvents"]
        Resource = ["arn:aws:logs:${local.region}:${local.account_id}:log-group:/aws/lambda/arena-pipeline-start:*"]
      },
    ]
  })
}

data "archive_file" "pipeline_start" {
  type        = "zip"
  source_file = "${path.module}/../../../lambda/pipeline_start/handler.py"
  output_path = "${path.module}/.build/pipeline-start.zip"
}

resource "aws_lambda_function" "pipeline_start" {
  function_name    = "arena-pipeline-start"
  role             = aws_iam_role.pipeline_start_lambda.arn
  runtime          = "python3.12"
  handler          = "handler.handler"
  filename         = data.archive_file.pipeline_start.output_path
  source_code_hash = data.archive_file.pipeline_start.output_base64sha256
  timeout          = 30
  memory_size      = 128

  environment {
    variables = {
      STATE_MACHINE_ARN = aws_sfn_state_machine.pipeline.arn
    }
  }

  tags = { Name = "arena-pipeline-start" }
}
