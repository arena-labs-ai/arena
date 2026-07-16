#!/usr/bin/env bash
# Run with AWS credentials for the target account already configured
# (e.g. `aws sso login`, or export AWS_PROFILE=<your-profile>).
# set -euo pipefail
REGION=${AWS_REGION:-us-west-2}
ACCOUNT=$(aws sts get-caller-identity --query Account --output text)

import_resource() {
  local addr=$1 id=$2
  printf "[import] %-65s" "$addr"
  result=$(terraform import "$addr" "$id" 2>&1)
  if echo "$result" | grep -q "will henceforth be managed\|already exists"; then
    echo "OK"
  else
    echo "FAILED: $(echo "$result" | grep -oE 'Error:[^|]*' | head -1)"
  fi
}

# S3 buckets + versioning
import_resource aws_s3_bucket.control            "ares-control-${ACCOUNT}"
import_resource aws_s3_bucket.tfstate            "ares-tfstate-${ACCOUNT}"
import_resource aws_s3_bucket_versioning.control "ares-control-${ACCOUNT}"
import_resource aws_s3_bucket_versioning.tfstate "ares-tfstate-${ACCOUNT}"

# IAM roles
import_resource aws_iam_role.ecs_exec         "ares-control-exec"
import_resource aws_iam_role.spawner_task     "arena-spawner-task"
import_resource aws_iam_role.terraform_task   "arena-terraform-task"
import_resource aws_iam_role.dispatch_lambda  "arena-dispatch-lambda"
import_resource aws_iam_role.terraform_lambda "arena-terraform-lambda"
import_resource aws_iam_role.codebuild        "arena-codebuild"

# IAM inline policies
import_resource aws_iam_role_policy.ecs_exec_secrets  "ares-control-exec:ares-control-exec-secrets"
import_resource aws_iam_role_policy.spawner_task      "arena-spawner-task:arena-spawner-task"
import_resource aws_iam_role_policy.terraform_task    "arena-terraform-task:arena-terraform-task"
import_resource aws_iam_role_policy.dispatch_lambda   "arena-dispatch-lambda:arena-dispatch-lambda"
import_resource aws_iam_role_policy.terraform_lambda  "arena-terraform-lambda:arena-terraform-lambda"
import_resource aws_iam_role_policy.codebuild         "arena-codebuild:arena-codebuild"

# ECR
import_resource aws_ecr_repository.spawner          "ares/spawner"
import_resource aws_ecr_repository.terraform_runner "ares/terraform-runner"

# Secrets Manager (create if missing — will be created by terraform apply)
SM_ARN=$(aws secretsmanager describe-secret --secret-id "ares/anthropic-api-key" \
  --region $REGION --query 'ARN' --output text 2>/dev/null || echo "")
if [[ -n "$SM_ARN" ]]; then
  import_resource aws_secretsmanager_secret.anthropic "$SM_ARN"
  SM_VER=$(aws secretsmanager describe-secret --secret-id "ares/anthropic-api-key" \
    --region $REGION --query 'VersionIdsToStages' --output json | python3 -c \
    "import sys,json; stages=json.load(sys.stdin); print(next(v for v,s in stages.items() if 'AWSCURRENT' in s))" 2>/dev/null || echo "")
  [[ -n "$SM_VER" ]] && import_resource aws_secretsmanager_secret_version.anthropic "${SM_ARN}|${SM_VER}"
else
  echo "[skip] aws_secretsmanager_secret.anthropic — does not exist, will be created by apply"
fi

# Lambda (create if missing — will be created by terraform apply)
for fn in arena-dispatch arena-terraform; do
  exists=$(aws lambda get-function --function-name $fn --region $REGION --query 'Configuration.FunctionName' --output text 2>/dev/null || echo "")
  if [[ -n "$exists" ]]; then
    tf_addr="aws_lambda_function.$([ "$fn" = "arena-dispatch" ] && echo dispatch || echo terraform_fn)"
    import_resource "$tf_addr" "$fn"
  else
    echo "[skip] $fn — does not exist, will be created by apply"
  fi
done

# DynamoDB / CodeBuild — will be created by terraform apply if missing
echo ""
echo "Import complete. Run: terraform plan -var-file=vars.hcl"
echo "Resources not yet in AWS will show as 'will be created' — run apply to create them."
