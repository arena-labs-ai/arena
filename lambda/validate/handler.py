"""Lambda: arena-validate

Receives a request to validate a solution against a running lab, uploads the
input bundle to S3, then calls ecs:RunTask to start the ARENA validator task.
Returns the run_id and task ARN immediately — the caller polls S3 for
validation.json.

Expected event shape:
    {
        "spec_id":      "identity-collapse",
        "lab_url":      "http://<lab>",
        "manifest_key": "runs/<spawn_run_id>/manifest.json",
        "solution_key": "runs/<spawn_run_id>/solution.md",
        "local_container": "arena-val"   # optional, only for localhost labs
    }

Returns:
    {
        "run_id": "val-identity-collapse-a1b2c3d4",
        "task_arn": "arn:aws:ecs:...",
        "validation_key": "runs/val-identity-collapse-a1b2c3d4/validation.json"
    }
"""

from __future__ import annotations

import json
import os
import uuid

import boto3

S3_BUCKET = os.environ["S3_BUCKET"]
ECS_CLUSTER = os.environ["ECS_CLUSTER"]
VALIDATOR_TASK_DEF = os.environ["VALIDATOR_TASK_DEF"]
SUBNETS = os.environ["SUBNETS"].split(",")
SECURITY_GROUP = os.environ["SECURITY_GROUP"]

_s3 = boto3.client("s3")
_ecs = boto3.client("ecs")


def handler(event: dict, context: object) -> dict:
    spec_id = event.get("spec_id", "unknown")
    lab_url = event["lab_url"]
    manifest_key = event["manifest_key"]
    solution_key = event["solution_key"]
    local_container = event.get("local_container")

    run_id = f"val-{spec_id}-{uuid.uuid4().hex[:8]}"
    input_key = f"runs/{run_id}/validate-input.json"

    payload = {
        "lab_url": lab_url,
        "manifest_key": manifest_key,
        "solution_key": solution_key,
    }
    if local_container:
        payload["local_container"] = local_container

    _s3.put_object(
        Bucket=S3_BUCKET,
        Key=input_key,
        Body=json.dumps(payload),
        ContentType="application/json",
    )

    response = _ecs.run_task(
        cluster=ECS_CLUSTER,
        taskDefinition=VALIDATOR_TASK_DEF,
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
                    "name": "arena-validator",
                    "environment": [
                        {"name": "ARENA_S3_BUCKET", "value": S3_BUCKET},
                        {"name": "ARENA_RUN_ID", "value": run_id},
                        {"name": "ARENA_VALIDATE_INPUT_KEY", "value": input_key},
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
        "validation_key": f"runs/{run_id}/validation.json",
    }
