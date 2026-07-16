"""Lambda: arena-terraform

Receives a terraform apply/destroy request, uploads the inputs to S3, then
calls ecs:RunTask to start the ARENA terraform-runner task.  Returns the
run_id and task ARN immediately — the caller polls S3 for tf-output.json.

Expected event shape:
    {
        "action":       "apply" | "destroy",
        "spec_id":      "blind-echo",
        "module":       "arena-monolithic",          # terraform module name
        "vars":         { <terraform variable map> }, # maps to manifest.terraform.vars
        "spawn_run_id": "blind-echo-a1b2c3d4"        # optional; the runner uses
                                                     # this to locate side artifacts
                                                     # like runs/<spawn_run_id>/frontend.tar.gz
    }

Returns:
    {
        "run_id": "tf-blind-echo-a1b2c3d4",
        "task_arn": "arn:aws:ecs:...",
        "tf_output_key": "runs/tf-blind-echo-a1b2c3d4/tf-output.json"
    }
"""

from __future__ import annotations

import json
import os
import uuid

import boto3

S3_BUCKET = os.environ["S3_BUCKET"]
ECS_CLUSTER = os.environ["ECS_CLUSTER"]
TF_TASK_DEF = os.environ["TF_TASK_DEF"]
SUBNETS = os.environ["SUBNETS"].split(",")
SECURITY_GROUP = os.environ["SECURITY_GROUP"]

_s3 = boto3.client("s3")
_ecs = boto3.client("ecs")


def handler(event: dict, context: object) -> dict:
    action = event["action"]
    if action not in ("apply", "destroy"):
        raise ValueError(f"action must be 'apply' or 'destroy', got: {action!r}")

    spec_id = event.get("spec_id", "unknown")
    module = event["module"]
    vars_dict = event.get("vars", {})
    spawn_run_id = event.get("spawn_run_id")

    run_id = f"tf-{spec_id}-{uuid.uuid4().hex[:8]}"
    tf_input_key = f"runs/{run_id}/tf-input.json"

    tf_input = {"action": action, "spec_id": spec_id, "module": module, "vars": vars_dict}
    if spawn_run_id:
        tf_input["spawn_run_id"] = spawn_run_id

    _s3.put_object(
        Bucket=S3_BUCKET,
        Key=tf_input_key,
        Body=json.dumps(tf_input),
        ContentType="application/json",
    )

    response = _ecs.run_task(
        cluster=ECS_CLUSTER,
        taskDefinition=TF_TASK_DEF,
        launchType="FARGATE",
        networkConfiguration={
            "awsvpcConfiguration": {
                "subnets": SUBNETS,
                "securityGroups": [SECURITY_GROUP],
                "assignPublicIp": "ENABLED",
            }
        },
        overrides={
            "containerOverrides": [
                {
                    "name": "arena-terraform",
                    "environment": [
                        {"name": "ARENA_S3_BUCKET", "value": S3_BUCKET},
                        {"name": "ARENA_RUN_ID", "value": run_id},
                        {"name": "TF_INPUT_KEY", "value": tf_input_key},
                    ],
                }
            ]
        },
    )

    failures = response.get("failures", [])
    if failures:
        raise RuntimeError(f"ECS RunTask failures: {failures}")

    task_arn = response["tasks"][0]["taskArn"]
    return {
        "run_id": run_id,
        "task_arn": task_arn,
        "tf_output_key": f"runs/{run_id}/tf-output.json",
    }
