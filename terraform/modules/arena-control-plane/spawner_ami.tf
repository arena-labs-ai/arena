# ── Pre-baked spawner AMI (EC2 Image Builder) ─────────────────────────────────
#
# Cold-start optimization for the scale-to-zero spawner ASG (see main.tf). On a
# stock ECS-optimized AMI, a freshly-booted spawner instance must pull the
# ~810 MB spawner image from ECR before the task can start (~30–75 s on the
# critical path), and the spawn's own docker-in-docker builds then pull template
# base images (python/node/php/…) too.
#
# This pipeline bakes a custom AMI = the ECS-optimized AL2023 AMI with the
# spawner image and the template base images already pulled into the local
# docker store. Booting from it removes the image pull from cold start (~90 s →
# ~60 s) and makes the spawn's inner builds start from a warm cache.
#
# Rollout is gated by var.spawner_use_baked_ami (default false) to avoid a
# chicken-and-egg on first apply — see that variable's description.
#
# Freshness: the heavy base layers (OS, node, chromium, apt deps) change rarely,
# so even a days-old AMI keeps most of the benefit — ECS pulls only the changed
# top layers of `:latest`. The pipeline rebakes weekly; wire a rebake into the
# spawner image's CI push if you want it always current.

# Latest baked AMI, looked up only once one exists and the flag is on.
data "aws_ami" "spawner_baked" {
  count       = var.spawner_use_baked_ami ? 1 : 0
  most_recent = true
  owners      = ["self"]

  filter {
    name   = "name"
    values = ["arena-spawner-baked-*"]
  }
  filter {
    name   = "state"
    values = ["available"]
  }
}

# ── IAM for the Image Builder build instance ──────────────────────────────────

resource "aws_iam_role" "spawner_ami_builder" {
  name = "arena-spawner-ami-builder"

  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = { Service = "ec2.amazonaws.com" }
      Action    = "sts:AssumeRole"
    }]
  })

  tags = { Name = "arena-spawner-ami-builder" }
}

# Required for Image Builder orchestration (SSM-driven) + ECR pulls during bake.
resource "aws_iam_role_policy_attachment" "spawner_ami_builder_core" {
  role       = aws_iam_role.spawner_ami_builder.name
  policy_arn = "arn:aws:iam::aws:policy/EC2InstanceProfileForImageBuilder"
}

resource "aws_iam_role_policy_attachment" "spawner_ami_builder_ssm" {
  role       = aws_iam_role.spawner_ami_builder.name
  policy_arn = "arn:aws:iam::aws:policy/AmazonSSMManagedInstanceCore"
}

resource "aws_iam_role_policy_attachment" "spawner_ami_builder_ecr" {
  role       = aws_iam_role.spawner_ami_builder.name
  policy_arn = "arn:aws:iam::aws:policy/EC2InstanceProfileForImageBuilderECRContainerBuilds"
}

resource "aws_iam_instance_profile" "spawner_ami_builder" {
  name = "arena-spawner-ami-builder"
  role = aws_iam_role.spawner_ami_builder.name
}

# ── Component: pull the images into the docker store, then clean ECS state ─────

resource "aws_imagebuilder_component" "spawner_image_cache" {
  name        = "arena-spawner-image-cache"
  platform    = "Linux"
  version     = "1.0.0"
  description = "Pre-pull the spawner image and template base images into the AMI's local docker store."

  data = <<-YAML
    name: arena-spawner-image-cache
    description: Warm the docker image cache for the spawner.
    schemaVersion: 1.0
    phases:
      - name: build
        steps:
          - name: StartDocker
            action: ExecuteBash
            inputs:
              commands:
                - set -eux
                # ECR credential helper so `docker pull` of the private spawner
                # image authenticates without depending on aws-cli being present.
                - dnf install -y amazon-ecr-credential-helper
                - mkdir -p /root/.docker
                - printf '{"credHelpers":{"%s.dkr.ecr.%s.amazonaws.com":"ecr-login"}}' "${local.account_id}" "${local.region}" > /root/.docker/config.json
                - systemctl enable --now docker
                - timeout 120 sh -c 'until docker info >/dev/null 2>&1; do sleep 2; done'
          - name: PullSpawnerImage
            action: ExecuteBash
            inputs:
              commands:
                - set -eux
                - docker pull ${aws_ecr_repository.spawner.repository_url}:latest
          - name: PullTemplateBaseImages
            action: ExecuteBash
            inputs:
              commands:
                # Best-effort: the spawn's docker-in-docker builds use these as
                # build bases. Pre-pulling warms the cache; a miss just means the
                # spawn pulls it at build time (current behavior), so don't fail
                # the bake on a transient Docker Hub hiccup.
                - set -ux
                - 'for img in python:3.12-slim node:20 node:20-slim php:8.3-cli debian:bookworm-slim composer:2 hashicorp/terraform:1.9; do docker pull "$img" || echo "warn: failed to pre-pull $img"; done'
          - name: CleanEcsState
            action: ExecuteBash
            inputs:
              commands:
                # The ECS agent must register fresh on each launched instance, so
                # strip any agent state captured into the snapshot. ecs.service
                # stays enabled — the launch-template user-data sets ECS_CLUSTER
                # and the agent starts on real boot.
                - set -ux
                - systemctl stop ecs || true
                - rm -rf /var/lib/ecs/data/* || true
                - rm -f /var/log/ecs/* || true
  YAML

  tags = { Name = "arena-spawner-image-cache" }
}

# ── Recipe / infra / distribution ─────────────────────────────────────────────

data "aws_ami" "spawner_base" {
  owners = ["amazon"]

  filter {
    name   = "name"
    values = ["al2023-ami-ecs-hvm-2023.0.20260615-kernel-6.1-x86_64"]
  }
}

resource "aws_imagebuilder_image_recipe" "spawner" {
  name         = "arena-spawner-baked"
  version      = "1.0.0"
  parent_image = data.aws_ami.spawner_base.id

  component {
    component_arn = aws_imagebuilder_component.spawner_image_cache.arn
  }

  # Match the runtime root volume so the snapshot has room for the cached layers.
  block_device_mapping {
    device_name = "/dev/xvda"
    ebs {
      volume_size           = var.spawner_volume_size_gb
      volume_type           = "gp3"
      delete_on_termination = true
    }
  }

  tags = { Name = "arena-spawner-baked" }
}

resource "aws_imagebuilder_infrastructure_configuration" "spawner" {
  name                          = "arena-spawner-baked"
  instance_profile_name         = aws_iam_instance_profile.spawner_ami_builder.name
  instance_types                = [var.spawner_ami_build_instance_type]
  subnet_id                     = aws_subnet.control_a.id
  security_group_ids            = [aws_security_group.spawner_instances.id]
  terminate_instance_on_failure = true

  tags = { Name = "arena-spawner-baked" }
}

resource "aws_imagebuilder_distribution_configuration" "spawner" {
  name = "arena-spawner-baked"

  distribution {
    region = local.region
    ami_distribution_configuration {
      # data.aws_ami.spawner_baked matches on this name prefix; the
      # {{ imagebuilder:buildDate }} suffix is Image Builder templating.
      name     = "arena-spawner-baked-{{ imagebuilder:buildDate }}"
      ami_tags = { Name = "arena-spawner-baked" }
    }
  }

  tags = { Name = "arena-spawner-baked" }
}

resource "aws_imagebuilder_image_pipeline" "spawner" {
  name                             = "arena-spawner-baked"
  image_recipe_arn                 = aws_imagebuilder_image_recipe.spawner.arn
  infrastructure_configuration_arn = aws_imagebuilder_infrastructure_configuration.spawner.arn
  distribution_configuration_arn   = aws_imagebuilder_distribution_configuration.spawner.arn
  status                           = "ENABLED"

  # No on-instance tests — the bake only pre-pulls images.
  image_tests_configuration {
    image_tests_enabled = false
  }

  # Weekly rebake keeps the cached `:latest` reasonably current. Trigger an
  # on-demand bake after a spawner image push with:
  #   aws imagebuilder start-image-pipeline-execution \
  #     --image-pipeline-arn <this pipeline arn>
  schedule {
    schedule_expression                = "cron(0 9 ? * SUN *)"
    pipeline_execution_start_condition = "EXPRESSION_MATCH_ONLY"
  }

  tags = { Name = "arena-spawner-baked" }
}
