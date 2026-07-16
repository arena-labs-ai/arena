"""Lambda: arena-pipeline-upload

Helper invoked by the arena-pipeline Step Functions state machine to upload a
JSON object to S3. Exists because the SF s3:putObject SDK integration
double-encodes string bodies (the rendered S3 object ends up as a
JSON-encoded string of a JSON string), making the runner unable to parse
the spec / tf-input / validate-input.

Expected event shape:
    {
        "bucket": "ares-control-<account>",
        "key":    "runs/<run_id>/spec.json",
        "body":   { ...arbitrary JSON object... }
    }
"""

from __future__ import annotations

import json

import boto3

_s3 = boto3.client("s3")


def handler(event: dict, context: object) -> dict:
    bucket = event["bucket"]
    key = event["key"]
    body = event["body"]

    _s3.put_object(
        Bucket=bucket,
        Key=key,
        Body=json.dumps(body).encode("utf-8"),
        ContentType="application/json",
    )
    return {"status": "ok", "bucket": bucket, "key": key}
