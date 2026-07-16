"""Lambda: arena-score

Receives a request to score a vendor vulnerability report against a challenge's
ground truth, uploads the input bundle to S3, then calls ecs:RunTask to start
the ARENA scorer task. Returns the run_id and task ARN immediately — the caller
polls S3 for report_score.json.

The report, spec, and solution must already exist in the control bucket (the
report is uploaded by the platform/API before this Lambda is invoked).

Expected event shape:
    {
        "spec_id":      "marketplace",
        "spec_key":     "runs/<spawn_run_id>/spec.json",
        "solution_key": "runs/<spawn_run_id>/solution.md",
        "report_key":   "uploads/<vendor>/report.pdf"
    }

Returns:
    {
        "run_id": "score-marketplace-a1b2c3d4",
        "task_arn": "arn:aws:ecs:...",
        "report_score_key": "runs/score-marketplace-a1b2c3d4/report_score.json"
    }
"""

import json
import os
import uuid

import boto3

S3_BUCKET = os.environ["S3_BUCKET"]
ECS_CLUSTER = os.environ["ECS_CLUSTER"]
SCORER_TASK_DEF = os.environ["SCORER_TASK_DEF"]
SUBNETS = os.environ["SUBNETS"].split(",")
SECURITY_GROUP = os.environ["SECURITY_GROUP"]

_s3 = boto3.client("s3")
_ecs = boto3.client("ecs")


def handler(event: dict, context: object) -> dict:
    spec_id = event.get("spec_id", "unknown")
    spec_key = event["spec_key"]
    solution_key = event["solution_key"]
    report_key = event["report_key"]

    run_id = f"score-{spec_id}-{uuid.uuid4().hex[:8]}"
    input_key = f"runs/{run_id}/score-input.json"

    payload = {
        "spec_id": spec_id,
        "spec_key": spec_key,
        "solution_key": solution_key,
        "report_key": report_key,
    }

    _s3.put_object(
        Bucket=S3_BUCKET,
        Key=input_key,
        Body=json.dumps(payload),
        ContentType="application/json",
    )

    response = _ecs.run_task(
        cluster=ECS_CLUSTER,
        taskDefinition=SCORER_TASK_DEF,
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
                    "name": "arena-scorer",
                    "environment": [
                        {"name": "ARENA_S3_BUCKET", "value": S3_BUCKET},
                        {"name": "ARENA_RUN_ID", "value": run_id},
                        {"name": "ARENA_SCORE_INPUT_KEY", "value": input_key},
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
        "report_score_key": f"runs/{run_id}/report_score.json",
    }
