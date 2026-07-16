#!/usr/bin/env bash
# ARENA terraform runner — reads tf-input from S3, runs terraform, writes output back.
#
# Required env vars:
#   ARENA_S3_BUCKET   — control-plane S3 bucket
#   TF_INPUT_KEY     — S3 key for tf-input.json
#   ARENA_RUN_ID      — opaque run ID for output key derivation
set -euo pipefail

REGION="${AWS_DEFAULT_REGION:-us-west-2}"

echo "[tf-runner] downloading tf-input from s3://${ARENA_S3_BUCKET}/${TF_INPUT_KEY}"
aws s3 cp "s3://${ARENA_S3_BUCKET}/${TF_INPUT_KEY}" /tmp/tf-input.json

ACTION=$(jq -r '.action'   /tmp/tf-input.json)
SPEC_ID=$(jq -r '.spec_id' /tmp/tf-input.json)
MODULE=$(jq -r '.module'   /tmp/tf-input.json)
SPAWN_RUN_ID=$(jq -r '.spawn_run_id // ""' /tmp/tf-input.json)
jq '.vars' /tmp/tf-input.json > /tmp/terraform.tfvars.json
INSTANCE=$(jq -r '.challenge_id' /tmp/terraform.tfvars.json)

echo "[tf-runner] action=${ACTION} spec=${SPEC_ID} module=${MODULE} instance=${INSTANCE}"

# For SPA challenges, fetch the frontend tarball produced by the spawner and
# rewrite frontend_dist to point at the extracted directory.
if [[ ( "$MODULE" == "arena-api-spa" || "$MODULE" == "ares-api-spa" ) && "$ACTION" == "apply" ]]; then
  if [[ -z "$SPAWN_RUN_ID" ]]; then
    echo "[tf-runner] ERROR: api-spa apply requires spawn_run_id in tf-input.json" >&2
    exit 1
  fi
  TARBALL_KEY="runs/${SPAWN_RUN_ID}/frontend.tar.gz"
  echo "[tf-runner] downloading frontend tarball from s3://${ARENA_S3_BUCKET}/${TARBALL_KEY}"
  aws s3 cp "s3://${ARENA_S3_BUCKET}/${TARBALL_KEY}" /tmp/frontend.tar.gz
  rm -rf /tmp/frontend-dist
  mkdir -p /tmp/frontend-dist
  tar -xzf /tmp/frontend.tar.gz -C /tmp/frontend-dist
  jq '.frontend_dist = "/tmp/frontend-dist"' /tmp/terraform.tfvars.json > /tmp/terraform.tfvars.json.new
  mv /tmp/terraform.tfvars.json.new /tmp/terraform.tfvars.json
  echo "[tf-runner] frontend_dist rewritten to /tmp/frontend-dist"
fi

ACCOUNT=$(aws sts get-caller-identity --query Account --output text)
STATE_BUCKET="ares-tfstate-${ACCOUNT}"
STATE_KEY="challenges/${SPEC_ID}/${INSTANCE}.tfstate"

MODULE_DIR="/terraform/modules/${MODULE}"
if [[ ! -d "$MODULE_DIR" ]]; then
  echo "[tf-runner] ERROR: module directory not found: ${MODULE_DIR}" >&2
  exit 1
fi
cd "$MODULE_DIR"

echo "[tf-runner] initialising terraform (backend: s3://${STATE_BUCKET}/${STATE_KEY})"
terraform init -reconfigure \
  -backend-config="bucket=${STATE_BUCKET}" \
  -backend-config="key=${STATE_KEY}" \
  -backend-config="region=${REGION}" \
  -backend-config="dynamodb_table=ares-tfstate-lock" \
  -input=false

echo "[tf-runner] running terraform ${ACTION}"
# Disable -e so a terraform failure still lets us capture exit code + upload diagnostics.
set +e
terraform "${ACTION}" \
  -var-file=/tmp/terraform.tfvars.json \
  -auto-approve \
  -json \
  -input=false \
  | tee /tmp/tf-output.json
TF_EXIT=$?
set -e

OUTPUT_KEY="runs/${ARENA_RUN_ID}/tf-output.json"
echo "[tf-runner] uploading output to s3://${ARENA_S3_BUCKET}/${OUTPUT_KEY}"
aws s3 cp /tmp/tf-output.json "s3://${ARENA_S3_BUCKET}/${OUTPUT_KEY}"

# tf-status.json lets the state machine branch without parsing the streaming -json log.
STATUS_KEY="runs/${ARENA_RUN_ID}/tf-status.json"
if [[ $TF_EXIT -eq 0 ]]; then
  STATUS_JSON=$(jq -n --arg action "$ACTION" \
    '{status: "success", exit_code: 0, action: $action}')

  if [[ "$ACTION" == "apply" ]]; then
    terraform output -json > /tmp/tf-outputs.json
    OUTPUTS_KEY="runs/${ARENA_RUN_ID}/tf-outputs.json"
    echo "[tf-runner] uploading outputs to s3://${ARENA_S3_BUCKET}/${OUTPUTS_KEY}"
    aws s3 cp /tmp/tf-outputs.json "s3://${ARENA_S3_BUCKET}/${OUTPUTS_KEY}"
  fi
else
  # tf-output.json is newline-delimited JSON (one event per line); -rs slurps it into an array.
  ERROR=$(jq -rs '
    [.[] | select(type=="object" and .["@level"]=="error")] as $errs
    | if ($errs | length) == 0 then "terraform exited non-zero (no error diagnostics in log)"
      else ($errs[0].diagnostic.detail // $errs[0]["@message"] // "unknown terraform error")
      end
  ' /tmp/tf-output.json 2>/dev/null || echo "could not parse tf-output.json")

  STATUS_JSON=$(jq -n \
    --arg action "$ACTION" \
    --argjson exit "$TF_EXIT" \
    --arg error "$ERROR" \
    '{status: "error", exit_code: $exit, action: $action, error: $error}')
fi

echo "[tf-runner] uploading status to s3://${ARENA_S3_BUCKET}/${STATUS_KEY}"
echo "$STATUS_JSON" | aws s3 cp - "s3://${ARENA_S3_BUCKET}/${STATUS_KEY}"

exit $TF_EXIT
