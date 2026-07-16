"""Lambda: arena-pipeline-wait

Helper invoked by the arena-pipeline Step Functions state machine to poll S3 for
the output of a previous step.

Two modes:

- HEAD (default): returns {status: "ready" | "pending"} based on HeadObject.
- FETCH (fetch=true): if the object exists, returns
  {status: "ready", body: <parsed JSON>}; otherwise {status: "pending"}.

Expected event shape:
    {
        "bucket": "ares-control-<account>",
        "key":    "runs/<run_id>/manifest.json",
        "fetch":  true   # optional, default false
    }
"""

from __future__ import annotations

import json

import boto3
from botocore.exceptions import ClientError

_s3 = boto3.client("s3")


def handler(event: dict, context: object) -> dict:
    bucket = event["bucket"]
    key = event["key"]
    fetch = bool(event.get("fetch", False))

    try:
        if fetch:
            resp = _s3.get_object(Bucket=bucket, Key=key)
            raw = resp["Body"].read().decode("utf-8")
            return {"status": "ready", "body": json.loads(raw)}
        _s3.head_object(Bucket=bucket, Key=key)
        return {"status": "ready"}
    except ClientError as exc:
        code = exc.response.get("Error", {}).get("Code")
        if code in ("404", "NoSuchKey", "NotFound"):
            return {"status": "pending"}
        raise
