"""Lambda: arena-pipeline-start

Receives a spec and starts an execution of the arena-pipeline Step Functions
state machine. Returns the execution ARN immediately — the caller polls SF
(or its S3 outputs) for completion.

Expected event shape:
    {
        "spec": { <Spec fields> },
        "execution_name": "optional-name"   # auto-derived from spec.id otherwise
    }

Returns:
    {
        "execution_arn": "arn:aws:states:...:execution:arena-pipeline:identity-collapse-a1b2c3d4",
        "execution_name": "identity-collapse-a1b2c3d4",
        "start_date": "2026-05-15T10:00:00+00:00"
    }
"""

from __future__ import annotations

import json
import os
import re
import uuid

import boto3

STATE_MACHINE_ARN = os.environ["STATE_MACHINE_ARN"]

_sfn = boto3.client("stepfunctions")

# Step Functions execution names: alphanumerics + - _ . ( ) only, max 80 chars.
_NAME_SAFE = re.compile(r"[^A-Za-z0-9_.\-]")


def handler(event: dict, context: object) -> dict:
    spec = event["spec"]
    spec_id = spec.get("id", "unknown")

    requested_name = event.get("execution_name")
    if requested_name:
        name = _NAME_SAFE.sub("-", requested_name)[:80]
    else:
        name = f"{_NAME_SAFE.sub('-', spec_id)[:71]}-{uuid.uuid4().hex[:8]}"

    response = _sfn.start_execution(
        stateMachineArn=STATE_MACHINE_ARN,
        name=name,
        input=json.dumps({"spec": spec}),
    )

    return {
        "execution_arn": response["executionArn"],
        "execution_name": name,
        "start_date": response["startDate"].isoformat(),
    }
