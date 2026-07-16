"""Lambda: arena-dispatch

Receives a dispatch request containing a spec dict, uploads it to S3, then
calls ecs:RunTask to start the ARENA spawner task.  Returns the run_id and
task ARN immediately — the caller polls S3 for the manifest.

Expected event shape:
    {
        "spec": { <Spec fields> }
    }

Returns:
    {
        "run_id": "blind-echo-a1b2c3d4",
        "task_arn": "arn:aws:ecs:...",
        "manifest_key": "runs/blind-echo-a1b2c3d4/manifest.json"
    }
"""

from __future__ import annotations

import json
import os
import uuid

import boto3

S3_BUCKET = os.environ["S3_BUCKET"]
ECS_CLUSTER = os.environ["ECS_CLUSTER"]
SPAWNER_TASK_DEF = os.environ["SPAWNER_TASK_DEF"]
CAPACITY_PROVIDER = os.environ["CAPACITY_PROVIDER"]
SUBNETS = os.environ["SUBNETS"].split(",")
SECURITY_GROUP = os.environ["SECURITY_GROUP"]

_s3 = boto3.client("s3")
_ecs = boto3.client("ecs")


def handler(event: dict, context: object) -> dict:
    spec = event["spec"]
    spec_id = spec.get("id", "unknown")
    run_id = f"{spec_id}-{uuid.uuid4().hex[:8]}"
    spec_key = f"runs/{run_id}/spec.json"

    _s3.put_object(
        Bucket=S3_BUCKET,
        Key=spec_key,
        Body=json.dumps(spec),
        ContentType="application/json",
    )

    response = _ecs.run_task(
        cluster=ECS_CLUSTER,
        taskDefinition=SPAWNER_TASK_DEF,
        # Spawner runs on the EC2 capacity provider (docker-in-docker); managed
        # scaling spins an instance up from zero when this task is queued. The
        # task def uses bridge network mode, so no networkConfiguration is passed
        # (the task reaches the internet via the instance's public IP).
        capacityProviderStrategy=[{"capacityProvider": CAPACITY_PROVIDER, "weight": 1}],
        overrides={
            "containerOverrides": [
                {
                    "name": "arena-spawner",
                    "environment": [
                        {"name": "ARENA_S3_BUCKET", "value": S3_BUCKET},
                        {"name": "ARENA_RUN_ID", "value": run_id},
                        {"name": "ARENA_SPEC_KEY", "value": spec_key},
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
        "manifest_key": f"runs/{run_id}/manifest.json",
    }
