"""ECS task entrypoint for the ARENA report scorer.

Grades a vendor vulnerability report (PDF/DOCX/HTML/MD) against a challenge's
ground truth — its `solution.md` (answer key) and `spec.json` (per-vuln
difficulty / level). The result is a difficulty-weighted score; a low score is
still a SUCCESS exit (the report carries the verdict). Only infra failures
cause a non-zero exit.

Required env vars:
    ARENA_S3_BUCKET        — S3 bucket used for control-plane data
    ARENA_SCORE_INPUT_KEY  — S3 key of the score-input JSON object
    ARENA_RUN_ID           — opaque run identifier used to derive output keys

The score-input object names three S3 keys from a prior spawn run:
    {"spec_id", "spec_key", "solution_key", "report_key"}

Architecture note — duplication with `arena/agent.py`:
    Like `arena/validator.py`, this drives the SDK via the function-style
    `query(...)` API in a single shot — no validation retry, no in-session
    fixup. The two one-shot entrypoints coexist with the multi-stage
    `ClaudeSDKClient` pipeline until one of them needs in-session fixups, at
    which point they migrate to `agent.run_with_validation`.
"""

import asyncio
import json
import logging
import sys
import tempfile
import traceback
from pathlib import Path

import boto3
from claude_agent_sdk import ClaudeAgentOptions, ResultMessage, query

from arena import config as cfg
from arena.progress import LoggingSink, ProgressSink
from arena.prompts import _SCORE_SYSTEM_APPEND, render_score_prompt
from arena.score import ReportScore, ScoreError
from arena.spec import Spec

logger = logging.getLogger("arena")


def _s3():
    return boto3.client("s3", region_name=cfg.AWS_REGION)


def _download(s3, *, bucket: str, key: str, dest: Path) -> None:
    body = s3.get_object(Bucket=bucket, Key=key)["Body"].read()
    dest.write_bytes(body)


def _extract_report_text(report_path: Path, out_path: Path) -> Path:
    """Convert the report to plain text BEFORE the agent runs.

    Prompt-injection hardening: the report is attacker-controlled, so we never
    let the grading agent shell out to parse it. Conversion is pure-Python and
    in-process (pypdf / python-docx / markdownify); the agent only ever `Read`s
    the resulting text. md/txt are copied through as-is.
    """
    suffix = report_path.suffix.lower()
    if suffix in (".md", ".markdown", ".txt", ""):
        out_path.write_bytes(report_path.read_bytes())
        return out_path
    try:
        if suffix == ".pdf":
            from pypdf import PdfReader

            # Stream page-by-page to the output file so a large PDF never holds
            # all extracted page text in memory at once (OOM guard).
            reader = PdfReader(str(report_path))
            with out_path.open("w", encoding="utf-8") as fh:
                for i, page in enumerate(reader.pages):
                    if i:
                        fh.write("\n\n")
                    fh.write(page.extract_text() or "")
            return out_path
        if suffix == ".docx":
            import docx

            text = "\n".join(p.text for p in docx.Document(str(report_path)).paragraphs)
        elif suffix in (".html", ".htm"):
            from markdownify import markdownify

            text = markdownify(report_path.read_text(encoding="utf-8", errors="replace"))
        else:
            text = report_path.read_text(encoding="utf-8", errors="replace")
    except Exception as exc:  # noqa: BLE001 — any parser failure is a scoring failure
        raise ScoreError(f"report_parse_failed: {report_path.name}: {exc}") from exc
    out_path.write_text(text, encoding="utf-8")
    return out_path


def _expected_vuln_ids(spec: Spec) -> set[str]:
    """Ground-truth vuln ids derivable from a spec's exploit picks — the bare
    capability slug and the `vuln_<capability>` form.

    Used to reject findings the grading agent invented (a prompt-injection could
    otherwise add a fabricated `found` finding to inflate the score). Reads the
    typed `exploits[]` — the same source the score-report skill grades from. A
    valid BenchmarkSpec always carries >=1 exploit, so this set is non-empty
    whenever a spec is present and the invented-finding guard stays active."""
    expected: set[str] = set()
    for exploit in spec.exploits:
        expected.add(exploit.capability)
        expected.add(f"vuln_{exploit.capability}")
    return expected


async def _run_score(
    *,
    report_path: Path,
    report_filename: str,
    solution_path: Path,
    spec_path: Path | None,
    score_out: Path,
    wallclock_seconds: int,
    cwd: str = "/arena",
    default_difficulty: str = "L2",
    sink: ProgressSink | None = None,
    label: str = "score",
) -> ReportScore:
    if sink is None:
        sink = LoggingSink()

    # Prompt-injection hardening: the report is attacker-controlled. We convert
    # it to text out-of-band (above) and the agent only `Read`s that text — it
    # has NO Bash/Edit, so a malicious report can't drive a shell or exfiltrate
    # the secret solution.md. Drop the raw report path from the agent env.
    report_text = score_out.parent / "report.txt"
    _extract_report_text(report_path, report_text)

    # cwd must contain `.claude/skills/score-report/` so the SDK can discover the
    # skill. The ECS image bakes it at /arena; the local CLI stages a temp cwd.
    #
    # spec_path is optional: with a spec, each vuln is weighted by its declared
    # difficulty; without one, the skill derives the gradable list from
    # solution.md itself and treats every vuln at `default_difficulty`.
    env = {
        "ARENA_REPORT_TEXT": str(report_text),
        "ARENA_REPORT_FILENAME": report_filename,
        "ARENA_SOLUTION_PATH": str(solution_path),
        "ARENA_SCORE_OUT": str(score_out),
        "ARENA_SCORE_DEFAULT_DIFFICULTY": default_difficulty,
    }
    if spec_path is not None:
        env["ARENA_SPEC_PATH"] = str(spec_path)

    options = ClaudeAgentOptions(
        cwd=cwd,
        add_dirs=[str(score_out.parent)],
        allowed_tools=["Skill", "Read", "Write", "Glob", "Grep"],
        disallowed_tools=["WebFetch", "WebSearch", "Bash", "Edit"],
        permission_mode="bypassPermissions",
        max_turns=cfg.SCORE_MAX_TURNS,
        system_prompt={"type": "preset", "preset": "claude_code", "append": _SCORE_SYSTEM_APPEND},
        model=cfg.MODEL,
        env=env,
        thinking=cfg.thinking_for(cfg.MODEL),
    )

    user_prompt = render_score_prompt(
        report_text_path=str(report_text),
        solution_path=str(solution_path),
        spec_path=str(spec_path) if spec_path is not None else None,
        score_out=str(score_out),
        default_difficulty=default_difficulty,
    )

    result_msg: ResultMessage | None = None
    async with asyncio.timeout(wallclock_seconds):
        async for msg in query(prompt=user_prompt, options=options):
            await sink.emit(label, msg)
            if isinstance(msg, ResultMessage):
                result_msg = msg

    if result_msg is None:
        raise ScoreError("no_result")
    if result_msg.is_error:
        raise ScoreError(result_msg.subtype or "error")

    score = ReportScore.load(score_out)

    # Output validation: when a spec is present, every graded vuln_id must be a
    # real ground-truth vuln. Rejects findings an injected report tried to invent.
    if spec_path is not None:
        expected = _expected_vuln_ids(Spec.from_yaml(spec_path))
        if expected:
            invented = [f.vuln_id for f in score.findings if f.vuln_id not in expected]
            if invented:
                raise ScoreError(f"findings reference unknown vuln_ids: {invented}")
    return score


async def main() -> None:
    logging.basicConfig(level=logging.INFO, format="[arena] %(message)s", stream=sys.stderr)
    bucket = cfg.require("ARENA_S3_BUCKET", cfg.S3_BUCKET)
    input_key = cfg.require("ARENA_SCORE_INPUT_KEY", cfg.SCORE_INPUT_KEY)
    run_id = cfg.require("ARENA_RUN_ID", cfg.RUN_ID)
    score_key = f"runs/{run_id}/report_score.json"
    wallclock = cfg.SCORE_WALLCLOCK_SECONDS

    s3 = _s3()
    logger.info("downloading score-input from s3://%s/%s", bucket, input_key)
    raw = s3.get_object(Bucket=bucket, Key=input_key)["Body"].read()
    spec = json.loads(raw)

    spec_id: str = spec.get("spec_id", "unknown")
    spec_key: str = spec["spec_key"]
    solution_key: str = spec["solution_key"]
    report_key: str = spec["report_key"]

    with tempfile.TemporaryDirectory(prefix="arena-score-") as tmp:
        tmp_path = Path(tmp)
        spec_path = tmp_path / "spec.json"
        solution_path = tmp_path / Path(solution_key).name
        # Preserve the report's extension — _extract_report_text keys off it.
        report_path = tmp_path / Path(report_key).name
        score_out = tmp_path / "report_score.json"

        logger.info(
            "downloading spec+solution+report from s3://%s/{%s,%s,%s}",
            bucket, spec_key, solution_key, report_key,
        )
        await asyncio.gather(
            asyncio.to_thread(_download, s3, bucket=bucket, key=spec_key, dest=spec_path),
            asyncio.to_thread(_download, s3, bucket=bucket, key=solution_key, dest=solution_path),
            asyncio.to_thread(_download, s3, bucket=bucket, key=report_key, dest=report_path),
        )

        try:
            # Inside the try so a malformed spec.json surfaces as a written error
            # envelope (row -> failed) rather than crashing the task before any
            # report_score.json exists, which would strand the row in `scoring`.
            score = await _run_score(
                report_path=report_path,
                report_filename=Path(report_key).name,
                solution_path=solution_path,
                spec_path=spec_path,
                score_out=score_out,
                wallclock_seconds=wallclock,
                label=spec_id,
            )
            result = {"status": "success", "report_score": score.model_dump(mode="json")}
            logger.info("score=%s; uploading to s3://%s/%s", score.score, bucket, score_key)
        except Exception as exc:  # noqa: BLE001
            result = {"status": "error", "error": str(exc), "traceback": traceback.format_exc()}
            logger.error("scoring failed: %s", exc)

    s3.put_object(
        Bucket=bucket,
        Key=score_key,
        Body=json.dumps(result, indent=2),
        ContentType="application/json",
    )
    logger.info("result written to s3://%s/%s", bucket, score_key)

    if result["status"] == "error":
        sys.exit(1)


if __name__ == "__main__":
    asyncio.run(main())
