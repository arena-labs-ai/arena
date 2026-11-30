import asyncio
import json
import logging
import shutil
import sys
import tempfile
from pathlib import Path

from .logging_config import configure_logging
from .spec import Spec

logger = logging.getLogger("arena")


# Required terraform.vars keys per module. spec_id and challenge_id are
# injected by the CLI itself, so they're excluded here.
_REQUIRED_TF_VARS: dict[str, set[str]] = {
    "arena-monolithic": {"image_tag", "container_port", "credentials"},
    "arena-api-spa":    {"image_tag", "container_port", "frontend_dist", "credentials"},
    "arena-api-ssr":    {"backend_image_tag", "backend_port", "frontend_image_tag", "credentials"},
}


def _require_spec_path(arg: str) -> Path:
    p = Path(arg)
    if not p.exists():
        logger.error("spec not found: %s", p)
        sys.exit(1)
    return p


def _invoke_lambda(function_name: str, payload: dict) -> dict:
    import boto3

    client = boto3.client("lambda")
    response = client.invoke(
        FunctionName=function_name,
        InvocationType="RequestResponse",
        Payload=json.dumps(payload),
    )
    raw = response["Payload"].read()
    if response.get("FunctionError"):
        logger.error("Lambda error: %s", raw.decode())
        sys.exit(1)
    return json.loads(raw)


def _validate_tf_vars(module: str, vars_dict: dict) -> None:
    required = _REQUIRED_TF_VARS.get(module)
    if required is None:
        logger.warning("no required-vars schema for module %r — skipping validation", module)
        return
    missing = required - vars_dict.keys()
    if missing:
        logger.error("manifest.terraform.vars missing keys for %s: %s", module, sorted(missing))
        sys.exit(1)


def _cmd_spawn(spec_path: Path) -> None:
    from .observability import configure_observability
    from .spawn.errors import SpawnError, user_facing_message
    from .spawn.pipeline import spawn

    configure_observability()
    spec = Spec.from_yaml(spec_path)
    logger.info("spawning %r (%s)", spec.id, spec.name)
    logger.info(
        "stack=%s framework=%s model=%s vulns=%s",
        spec.stack.id.value,
        spec.framework,
        spec.deployment_model,
        spec.vulnerability_tokens,
    )

    try:
        manifest = asyncio.run(spawn(spec))
    except SpawnError as exc:
        # One structured marker line the local-spawn bridge
        # (platform/api/src/local-spawn.ts) parses to surface the same
        # user-facing reason the production pipeline gets from the S3 envelope.
        # A single JSON payload is far less fragile than free-text scraping.
        logger.error(
            "BUILD_FAILED %s",
            json.dumps({"reason": exc.reason, "message": user_facing_message(exc)}),
        )
        if exc.workdir:
            logger.error("workdir preserved at: %s", exc.workdir)
        sys.exit(1)

    logger.info("SUCCESS")
    logger.info("%s", json.dumps(manifest.model_dump(mode="json"), indent=2))


def _cmd_remote_spawn(spec_path: Path) -> None:
    import yaml

    from .remote import client
    from .remote.auth import AuthError
    from .remote.client import RemoteError
    from .remote.settings import ARENA_API_URL

    try:
        spec = Spec.from_yaml(spec_path)
    except (ValueError, yaml.YAMLError, OSError) as exc:
        logger.error("invalid spec: %s", exc)
        sys.exit(1)

    logger.info("spawning %r (%s) on the ARENA platform", spec.id, spec.name)
    try:
        lab = client.create_lab(spec)
        lab_id = lab.get("id")
        if not isinstance(lab_id, str) or not lab_id:
            raise RemoteError("the platform did not return a lab id")
        logger.info("created lab %s — starting build", lab_id)
        client.build_lab(lab_id)
        final = client.poll_lab(
            lab_id, report=lambda status: logger.info("  build status: %s", status)
        )
    except (AuthError, RemoteError) as exc:
        logger.error("%s", exc)
        sys.exit(1)

    logger.info("SUCCESS")
    logger.info("  lab id: %s", lab_id)
    logger.info("  url:    %s/labs/%s", ARENA_API_URL, lab_id)
    logger.info("  status: %s", final.get("status"))


def _dispatch_spawn(spawn_args: list[str]) -> None:
    local = "--local" in spawn_args
    positional = [arg for arg in spawn_args if arg != "--local"]
    if len(positional) != 1:
        logger.error(_USAGE)
        sys.exit(1)
    spec_path = _require_spec_path(positional[0])
    if local:
        _cmd_spawn(spec_path)
    else:
        _cmd_remote_spawn(spec_path)


def _cmd_dispatch(spec_path: Path) -> None:
    from . import config as cfg

    function_name = cfg.DISPATCH_FUNCTION
    spec = Spec.from_yaml(spec_path)
    logger.info("dispatching %r via Lambda %r", spec.id, function_name)

    result = _invoke_lambda(function_name, {"spec": spec.model_dump(mode="json", by_alias=True)})
    logger.info("dispatched")
    logger.info("  run_id:       %s", result["run_id"])
    logger.info("  task_arn:     %s", result["task_arn"])
    logger.info("  manifest_key: %s", result["manifest_key"])


def _cmd_pipeline(spec_path: Path) -> None:
    from . import config as cfg

    function_name = cfg.PIPELINE_FUNCTION
    spec = Spec.from_yaml(spec_path)
    logger.info("starting pipeline for %r via Lambda %r", spec.id, function_name)

    result = _invoke_lambda(function_name, {"spec": spec.model_dump(mode="json", by_alias=True)})
    logger.info("execution started")
    logger.info("  execution_arn:  %s", result["execution_arn"])
    logger.info("  execution_name: %s", result["execution_name"])
    logger.info("  start_date:     %s", result["start_date"])
    logger.info("")
    logger.info("watch progress with:")
    logger.info("  aws stepfunctions describe-execution --execution-arn %s", result["execution_arn"])


def _cmd_terraform(action: str, run_id: str, instance_name: str) -> None:
    import boto3

    from . import config as cfg

    function_name = cfg.TERRAFORM_FUNCTION
    bucket = cfg.S3_BUCKET
    if not bucket:
        logger.error("ARENA_S3_BUCKET env var is required")
        sys.exit(1)

    # Fetch manifest from S3
    s3 = boto3.client("s3")
    manifest_key = f"runs/{run_id}/manifest.json"
    try:
        raw = s3.get_object(Bucket=bucket, Key=manifest_key)["Body"].read()
    except s3.exceptions.NoSuchKey:
        logger.error("manifest not found at s3://%s/%s", bucket, manifest_key)
        sys.exit(1)

    data = json.loads(raw)
    # Accept both a bare manifest and the {status, manifest} envelope from runner.py
    manifest = data.get("manifest", data)

    if data.get("status") == "error":
        logger.error("run %r failed during spawn: %s", run_id, data.get("error"))
        sys.exit(1)

    spec_id = manifest.get("spec_id", "unknown")
    tf = manifest.get("terraform", {})
    module = tf.get("module")
    vars_dict = dict(tf.get("vars", {}))

    if not module:
        logger.error("manifest has no terraform.module field")
        sys.exit(1)

    # spec_id + instance name together uniquely identify all AWS resource names
    vars_dict["spec_id"] = spec_id
    vars_dict["challenge_id"] = instance_name

    _validate_tf_vars(module, vars_dict)

    logger.info("terraform %s run=%r spec=%r instance=%r module=%r", action, run_id, spec_id, instance_name, module)

    result = _invoke_lambda(function_name, {
        "action":        action,
        "spec_id":       spec_id,
        "module":        module,
        "vars":          vars_dict,
        "spawn_run_id":  run_id,
    })
    logger.info("triggered")
    logger.info("  run_id:        %s", result["run_id"])
    logger.info("  task_arn:      %s", result["task_arn"])
    logger.info("  tf_output_key: %s", result["tf_output_key"])


def _cmd_score(
    solution_path: Path,
    report_path: Path,
    *,
    spec_arg: str | None,
    out: str | None,
    difficulty: str,
) -> None:
    from . import config as cfg
    from .observability import configure_observability
    from .scorer import _run_score

    configure_observability()
    for p in (solution_path, report_path):
        if not p.exists():
            logger.error("not found: %s", p)
            sys.exit(1)

    skill_src = Path(__file__).resolve().parent.parent / "skills" / "score-report"
    if not (skill_src / "SKILL.md").exists():
        logger.error("score-report skill not found at %s", skill_src)
        sys.exit(1)

    with tempfile.TemporaryDirectory(prefix="arena-score-local-") as tmp:
        tmp_path = Path(tmp)
        # Stage skill discovery + inputs under cwd so the SDK can read them.
        skills_dir = tmp_path / ".claude" / "skills"
        skills_dir.mkdir(parents=True)
        (skills_dir / "score-report").symlink_to(skill_src, target_is_directory=True)

        local_solution = tmp_path / "solution.md"
        local_report = tmp_path / f"report{report_path.suffix}"
        score_out = tmp_path / "report_score.json"
        shutil.copyfile(solution_path, local_solution)
        shutil.copyfile(report_path, local_report)

        # The spec is optional. With one, vulns are weighted by their declared
        # difficulty; without one, the skill derives the gradable list from
        # solution.md and treats every vuln at `difficulty`. We do NOT parse
        # solution.md in Python — its layout is arbitrary; the LLM handles it.
        local_spec: Path | None = None
        if spec_arg:
            spec_path = Path(spec_arg)
            # Validate through Spec in both cases so a malformed/incomplete spec
            # is rejected here, not silently passed on to the scorer.
            if spec_path.suffix in (".yaml", ".yml"):
                spec = Spec.from_yaml(spec_path)
            else:
                spec = Spec.model_validate(json.loads(spec_path.read_text(encoding="utf-8")))
            spec_dict = spec.model_dump(mode="json", by_alias=True)
            local_spec = tmp_path / "spec.json"
            local_spec.write_text(json.dumps(spec_dict, indent=2), encoding="utf-8")
            logger.info("using spec %s (difficulty-weighted)", spec_path)
        else:
            logger.warning(
                "no spec given — gradable vulns will be read from solution.md at flat "
                "difficulty=%r; scoring is NOT difficulty-aware. Pass --spec for real weighting.",
                difficulty,
            )

        logger.info("scoring report %s against %s", report_path.name, solution_path.name)
        try:
            score = asyncio.run(
                _run_score(
                    report_path=local_report,
                    report_filename=report_path.name,
                    solution_path=local_solution,
                    spec_path=local_spec,
                    score_out=score_out,
                    wallclock_seconds=cfg.SCORE_WALLCLOCK_SECONDS,
                    cwd=str(tmp_path),
                    default_difficulty=difficulty,
                    label=solution_path.parent.name or "score",
                )
            )
        except Exception as exc:  # noqa: BLE001
            logger.error("scoring failed: %s", exc)
            sys.exit(1)

        out_path = Path(out) if out else Path.cwd() / "report_score.json"
        shutil.copyfile(score_out, out_path)

    found = sum(1 for f in score.findings if f.status == "found")
    logger.info("SUCCESS — score=%.1f / 100 (%d/%d vulns found)", score.score, found, len(score.findings))
    for f in score.findings:
        logger.info("  %s %s %s pts", f.vuln_id, f.status, f.points_awarded)
    if score.extra_findings:
        logger.info("extra (informational): %s", [e.title for e in score.extra_findings])
    logger.info("written to %s", out_path)


def _parse_opt(args: list[str], name: str) -> tuple[str | None, list[str]]:
    """Pull `--name value` out of args; return (value, remaining positional args)."""
    if name in args:
        i = args.index(name)
        if i + 1 >= len(args):
            logger.error("%s requires a value", name)
            sys.exit(1)
        return args[i + 1], args[:i] + args[i + 2 :]
    return None, args


_USAGE = """\
usage:
  arena <spec.yaml>                              spawn a lab remotely on the ARENA platform
  arena spawn <spec.yaml>                        spawn a lab remotely (same as the bare form)
  arena spawn --local <spec.yaml>                spawn a lab locally (needs the [local] extra)
  arena score <solution.md> <report> [opts]     local report scoring (LLM)
       opts: --spec <spec.yaml|json>  -o <out.json>  --difficulty <L1|L2|L3|L4>
  arena dispatch <spec.yaml>                     remote spawn via Lambda
  arena pipeline <spec.yaml>                     build → deploy → validate via Step Functions
  arena terraform apply <run_id> <instance>      deploy challenge via Lambda
  arena terraform destroy <run_id> <instance>    teardown challenge via Lambda
  arena labs list [--include-empty] [--json]     list live challenge labs
  arena labs destroy <instance> [--yes]          destroy one lab via arena-terraform Lambda
  arena labs destroy-all [--yes]                 destroy every live lab
  arena models check [--provider <name>]         one-token request to each registry model (paid, < $0.01)
"""


def _cmd_labs(args: list[str]) -> None:
    from . import config as cfg
    from . import labs as labs_mod

    if not args:
        logger.error("usage: arena labs list|destroy|destroy-all ...")
        sys.exit(1)

    function_name = cfg.TERRAFORM_FUNCTION
    sub, rest = args[0], args[1:]
    ctx = labs_mod.LabsContext.discover()

    if sub == "list":
        include_empty = "--include-empty" in rest
        as_json = "--json" in rest
        items = labs_mod.list_labs(ctx, include_empty=include_empty)
        if as_json:
            print(json.dumps([labs_mod.lab_to_dict(lab) for lab in items], indent=2))
        else:
            print(labs_mod.format_table(items))
        return

    if sub == "destroy":
        if not rest or rest[0].startswith("--"):
            logger.error("usage: arena labs destroy <instance> [--yes]")
            sys.exit(1)
        instance = rest[0]
        confirm = "--yes" in rest[1:]
        try:
            apply_input = labs_mod.find_apply_input(ctx, instance)
        except LookupError as e:
            logger.error("%s", e)
            sys.exit(1)
        _destroy_one(labs_mod, instance, apply_input, confirm=confirm, function_name=function_name, verbose=True)
        return

    if sub == "destroy-all":
        confirm = "--yes" in rest
        items = labs_mod.list_labs(ctx, include_empty=False)
        if not items:
            logger.info("no live labs")
            return
        logger.info("live labs (%d):", len(items))
        print(labs_mod.format_table(items))
        index = labs_mod.index_apply_inputs(ctx)
        for lab in items:
            lab_input = index.get(lab.instance)
            if lab_input is None:
                logger.error("skip %s: no successful apply tf-input found", lab.instance)
                continue
            _destroy_one(labs_mod, lab.instance, lab_input, confirm=confirm, function_name=function_name, verbose=False)
        if not confirm:
            logger.info("dry-run — pass --yes to invoke %s Lambda for each", function_name)
        return

    logger.error("unknown labs subcommand: %s", sub)
    sys.exit(1)


def _destroy_one(labs_mod, instance: str, apply_input: dict, *, confirm: bool, function_name: str, verbose: bool) -> None:
    event = labs_mod.build_destroy_event(apply_input)
    if verbose:
        logger.info("destroy event for %s:", instance)
        print(json.dumps(event, indent=2))
    if not confirm:
        if verbose:
            logger.info("dry-run — pass --yes to invoke %s Lambda", function_name)
        else:
            logger.info("[dry-run] would destroy %s via module=%s", instance, event["module"])
        return
    result = _invoke_lambda(function_name, event)
    if verbose:
        logger.info("triggered")
        logger.info("  run_id:        %s", result["run_id"])
        logger.info("  task_arn:      %s", result["task_arn"])
        logger.info("  tf_output_key: %s", result["tf_output_key"])
    else:
        logger.info("[invoked] %s -> run_id=%s", instance, result["run_id"])


def _cmd_models(args: list[str]) -> None:
    from dotenv import load_dotenv

    from .harness.model_registry import check_endpoints, model_registry

    load_dotenv()
    provider, rest = _parse_opt(args, "--provider")
    if rest != ["check"]:
        logger.error("usage: arena models check [--provider openrouter|bedrock|anthropic]")
        sys.exit(1)
    model_ids = [
        model_id
        for model_id in model_registry().models
        if provider is None or model_id.startswith(f"{provider}:")
    ]
    if not model_ids:
        logger.error("no registry models for provider %r", provider)
        sys.exit(1)
    checks = asyncio.run(check_endpoints(model_ids))
    for check in checks:
        status = "ok" if check.responded else "FAIL"
        detail = f"served by {check.served_by}, ${check.cost_usd:.6f}" if check.responded else check.error
        print(f"{status:<4}  {check.model_id:<46}  {check.endpoint:<14}  {detail}")
    if not all(check.responded for check in checks):
        sys.exit(1)


def main() -> None:
    configure_logging()
    args = sys.argv[1:]

    if not args:
        logger.error(_USAGE)
        sys.exit(1)

    if args[0] == "spawn":
        _dispatch_spawn(args[1:])

    elif args[0] == "score":
        rest = args[1:]
        spec_arg, rest = _parse_opt(rest, "--spec")
        out, rest = _parse_opt(rest, "-o")
        difficulty, rest = _parse_opt(rest, "--difficulty")
        if len(rest) != 2:
            logger.error("usage: arena score <solution.md> <report> [--spec <spec>] [-o out.json] [--difficulty <level>]")
            sys.exit(1)
        _cmd_score(
            Path(rest[0]),
            Path(rest[1]),
            spec_arg=spec_arg,
            out=out,
            difficulty=difficulty or "L2",
        )

    elif args[0] == "dispatch":
        if len(args) != 2:
            logger.error("usage: arena dispatch <spec.yaml>")
            sys.exit(1)
        _cmd_dispatch(_require_spec_path(args[1]))

    elif args[0] == "pipeline":
        if len(args) != 2:
            logger.error("usage: arena pipeline <spec.yaml>")
            sys.exit(1)
        _cmd_pipeline(_require_spec_path(args[1]))

    elif args[0] == "terraform":
        if len(args) != 4 or args[1] not in ("apply", "destroy"):
            logger.error("usage: arena terraform apply|destroy <run_id> <instance>")
            sys.exit(1)
        _cmd_terraform(action=args[1], run_id=args[2], instance_name=args[3])

    elif args[0] == "labs":
        _cmd_labs(args[1:])

    elif args[0] == "models":
        _cmd_models(args[1:])

    else:
        _dispatch_spawn(args)


if __name__ == "__main__":
    main()
