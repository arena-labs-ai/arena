output "dispatch_lambda_arn" {
  value = aws_lambda_function.dispatch.arn
}

output "terraform_lambda_arn" {
  value = aws_lambda_function.terraform_fn.arn
}

output "s3_control_bucket" {
  value = aws_s3_bucket.control.bucket
}

output "s3_tfstate_bucket" {
  value = aws_s3_bucket.tfstate.bucket
}

output "ecs_cluster_arn" {
  value = aws_ecs_cluster.control.arn
}

output "ecs_cluster_name" {
  value = aws_ecs_cluster.control.name
}

output "spawner_task_definition_arn" {
  value = aws_ecs_task_definition.spawner.arn
}

output "spawner_capacity_provider_name" {
  value = aws_ecs_capacity_provider.spawner_ec2.name
}

output "spawner_asg_name" {
  value = aws_autoscaling_group.spawner.name
}

output "terraform_task_definition_arn" {
  value = aws_ecs_task_definition.terraform_runner.arn
}

output "ecr_spawner_uri" {
  value = aws_ecr_repository.spawner.repository_url
}

output "ecr_terraform_runner_uri" {
  value = aws_ecr_repository.terraform_runner.repository_url
}

output "ecr_challenge_uri" {
  value = aws_ecr_repository.challenge.repository_url
}

output "ecr_challenge_arn" {
  value = aws_ecr_repository.challenge.arn
}

output "control_subnet_ids" {
  value = [aws_subnet.control_a.id, aws_subnet.control_b.id]
}

output "ecs_tasks_security_group_id" {
  value = aws_security_group.ecs_tasks.id
}

output "codebuild_project_name" {
  value = aws_codebuild_project.image_builder.name
}

output "ecr_scorer_uri" {
  value = aws_ecr_repository.scorer.repository_url
}

output "scorer_task_definition_arn" {
  value = aws_ecs_task_definition.scorer.arn
}

output "pipeline_state_machine_arn" {
  value = aws_sfn_state_machine.pipeline.arn
}

output "pipeline_start_lambda_arn" {
  value = aws_lambda_function.pipeline_start.arn
}

# ── Lab tenancy ───────────────────────────────────────────────────────────────
# Lab instance modules read these via `terraform_remote_state`.

output "lab_vpc_id" {
  value = aws_vpc.lab.id
}

output "lab_vpc_cidr" {
  value = aws_vpc.lab.cidr_block
}

output "lab_subnet_id" {
  value = aws_subnet.lab.id
}

output "lab_ecs_cluster_arn" {
  value = aws_ecs_cluster.lab.arn
}

output "lab_ecs_cluster_name" {
  value = aws_ecs_cluster.lab.name
}
