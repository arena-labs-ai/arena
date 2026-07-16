"""Discovery + teardown for live ARENA challenge labs.

Reads tfstate from s3://ares-tfstate-<account>/challenges/<spec>/<instance>.tfstate
to find live labs. For destroy, replays the most recent successful `apply`
tf-input.json from s3://ares-control-<account>/runs/tf-<spec>-*/ with action
flipped to "destroy".
"""

import json
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Any, Iterator

import boto3


@dataclass
class LiveLab:
    spec_id: str
    instance: str
    state_key: str
    resource_count: int
    instance_url: str | None
    modified: datetime

    @property
    def age(self) -> str:
        delta = datetime.now(timezone.utc) - self.modified
        days, secs = delta.days, delta.seconds
        if days > 0:
            return f"{days}d"
        if secs >= 3600:
            return f"{secs // 3600}h"
        if secs >= 60:
            return f"{secs // 60}m"
        return f"{secs}s"


@dataclass
class LabsContext:
    s3: Any
    tfstate_bucket: str
    control_bucket: str

    @classmethod
    def discover(cls) -> "LabsContext":
        session = boto3.Session()
        acct = session.client("sts").get_caller_identity()["Account"]
        return cls(
            s3=session.client("s3"),
            tfstate_bucket=f"ares-tfstate-{acct}",
            control_bucket=f"ares-control-{acct}",
        )


def list_labs(ctx: LabsContext, *, include_empty: bool = False) -> list[LiveLab]:
    paginator = ctx.s3.get_paginator("list_objects_v2")
    labs: list[LiveLab] = []
    for page in paginator.paginate(Bucket=ctx.tfstate_bucket, Prefix="challenges/"):
        for obj in page.get("Contents", []) or []:
            key = obj["Key"]
            if not key.endswith(".tfstate"):
                continue
            parts = key.split("/")
            if len(parts) != 3:
                continue
            spec_id = parts[1]
            instance = parts[2].removesuffix(".tfstate")
            body = ctx.s3.get_object(Bucket=ctx.tfstate_bucket, Key=key)["Body"].read()
            try:
                state = json.loads(body)
            except json.JSONDecodeError:
                continue
            resources = state.get("resources", []) or []
            if not resources and not include_empty:
                continue
            outputs = state.get("outputs", {}) or {}
            instance_url = (outputs.get("instance_url") or {}).get("value")
            labs.append(
                LiveLab(
                    spec_id=spec_id,
                    instance=instance,
                    state_key=key,
                    resource_count=len(resources),
                    instance_url=instance_url,
                    modified=obj["LastModified"],
                )
            )
    labs.sort(key=lambda lab: (lab.spec_id, lab.instance))
    return labs


def _iter_successful_applies(ctx: LabsContext) -> Iterator[dict]:
    """Yield tf-input.json bodies for successful apply runs, newest first."""
    paginator = ctx.s3.get_paginator("list_objects_v2")
    candidates: list[tuple[datetime, str]] = []
    for page in paginator.paginate(Bucket=ctx.control_bucket, Prefix="runs/tf-"):
        for obj in page.get("Contents", []) or []:
            key = obj["Key"]
            if key.endswith("/tf-input.json"):
                candidates.append((obj["LastModified"], key[: -len("tf-input.json")]))
    candidates.sort(reverse=True)
    for _, run_prefix in candidates:
        tf_input = json.loads(
            ctx.s3.get_object(Bucket=ctx.control_bucket, Key=run_prefix + "tf-input.json")[
                "Body"
            ].read()
        )
        if tf_input.get("action") != "apply":
            continue
        try:
            status = json.loads(
                ctx.s3.get_object(
                    Bucket=ctx.control_bucket, Key=run_prefix + "tf-status.json"
                )["Body"].read()
            )
        except ctx.s3.exceptions.NoSuchKey:
            continue
        if status.get("status") != "success":
            continue
        yield tf_input


def find_apply_input(ctx: LabsContext, instance: str) -> dict:
    """Return the tf-input.json of the most recent successful apply for `instance`."""
    for tf_input in _iter_successful_applies(ctx):
        if tf_input.get("vars", {}).get("challenge_id") == instance:
            return tf_input
    raise LookupError(f"no successful apply tf-input found for instance={instance!r}")


def index_apply_inputs(ctx: LabsContext) -> dict[str, dict]:
    """Map challenge_id → most recent successful apply tf-input.json, single S3 pass."""
    result: dict[str, dict] = {}
    for tf_input in _iter_successful_applies(ctx):
        instance = tf_input.get("vars", {}).get("challenge_id")
        if instance and instance not in result:
            result[instance] = tf_input
    return result


def build_destroy_event(apply_input: dict) -> dict:
    event = {
        "action": "destroy",
        "spec_id": apply_input.get("spec_id", "unknown"),
        "module": apply_input["module"],
        "vars": apply_input.get("vars", {}),
    }
    if "spawn_run_id" in apply_input:
        event["spawn_run_id"] = apply_input["spawn_run_id"]
    return event


def format_table(labs: list[LiveLab]) -> str:
    if not labs:
        return "(no live labs)"
    rows = [("SPEC", "INSTANCE", "RES", "AGE", "URL")]
    rows += [
        (lab.spec_id, lab.instance, str(lab.resource_count), lab.age, lab.instance_url or "-")
        for lab in labs
    ]
    widths = [max(len(r[i]) for r in rows) for i in range(len(rows[0]))]
    out = []
    for i, row in enumerate(rows):
        out.append("  ".join(cell.ljust(widths[j]) for j, cell in enumerate(row)))
        if i == 0:
            out.append("  ".join("-" * w for w in widths))
    return "\n".join(out)


def lab_to_dict(lab: LiveLab) -> dict:
    return {
        "spec_id": lab.spec_id,
        "instance": lab.instance,
        "state_key": lab.state_key,
        "resource_count": lab.resource_count,
        "instance_url": lab.instance_url,
        "modified": lab.modified.isoformat(),
    }
