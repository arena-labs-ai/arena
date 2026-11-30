import os
from pathlib import Path

from claude_agent_sdk import ThinkingConfigAdaptive
from dotenv import load_dotenv

from .spec import Spec

load_dotenv()

# When the spawn agents run against Amazon Bedrock, CLAUDE_CODE_USE_BEDROCK=1 is
# set in the runtime env (the ECS task defs do this in prod; the Claude Code
# subprocess inherits it via os.environ). Bedrock requires full inference-profile
# IDs, not first-party aliases, so swap the two base model defaults — every other
# stage derives from these. Local dev / CI leave the flag unset and keep the
# ANTHROPIC_API_KEY path with first-party aliases unchanged.
USE_BEDROCK: bool = os.environ.get("CLAUDE_CODE_USE_BEDROCK") == "1"
_SONNET_DEFAULT = (
    "us.anthropic.claude-sonnet-4-6" if USE_BEDROCK else "claude-sonnet-4-6"
)
_OPUS_DEFAULT = "us.anthropic.claude-opus-4-8" if USE_BEDROCK else "claude-opus-4-8"

# Model / agent
MODEL: str = os.environ.get("ARENA_MODEL", _SONNET_DEFAULT)
# The implementation stages (scaffold + vuln + supporting features) run on a
# stronger model than the rest of the pipeline — the heavy lifting of producing
# code that builds, runs, and carries a working exploit benefits most from it,
# while the planner/sanity stay on MODEL. Override with ARENA_IMPL_MODEL.
IMPL_MODEL: str = os.environ.get("ARENA_IMPL_MODEL", _OPUS_DEFAULT)
# The usability judge drives a browser and gates the run, so correctness matters
# more than per-turn speed: a weaker model invents non-existent agent-browser
# commands (e.g. `current-url`, `navigate`) and produces false-negative verdicts
# that abort otherwise-good runs. Default to the main model; set
# ARENA_USABILITY_MODEL=claude-haiku-4-5 to trade reliability for speed.
USABILITY_MODEL: str = os.environ.get("ARENA_USABILITY_MODEL", MODEL)
# The exploit verifier reproduces the intended vuln against the live lab. Default
# to the main model (sonnet-4-6); override with ARENA_EXPLOIT_MODEL once we see
# whether a stronger model meaningfully cuts false negatives.
EXPLOIT_MODEL: str = os.environ.get("ARENA_EXPLOIT_MODEL", MODEL)
# The planner is the heaviest reasoning stage — it decomposes the whole app in
# passes (page inventory, feature ideation, scenario/difficulty selection,
# per-feature endpoint design) and must satisfy the plan validators in one session.
# That benefits from the stronger model (which also has faster output), so default
# the planner to IMPL_MODEL.
PLANNER_MODEL: str = os.environ.get("ARENA_PLANNER_MODEL", IMPL_MODEL)
# The feature planner turns the plan into per-feature contracts (route/table/nav
# namespaces, a dependency DAG, and a full pre-written implementation plan per
# feature). It absorbs the decomposition each feature agent used to do itself, so
# it is a heavy-reasoning stage — default to the stronger model.
FEATURE_PLANNER_MODEL: str = os.environ.get("ARENA_FEATURE_PLANNER_MODEL", IMPL_MODEL)
# Opus 4.7+ defaults thinking.display to "omitted" (signature-only blocks), which
# leaves Logfire's `reasoning` parts empty. Force "summarized" so the trace
# actually shows what the model was thinking. Haiku doesn't support the
# "adaptive" thinking type, so leave it on the model's default behavior.
_SUMMARIZED_THINKING: ThinkingConfigAdaptive = {
    "type": "adaptive",
    "display": "summarized",
}


def thinking_for(model: str) -> ThinkingConfigAdaptive | None:
    return None if "haiku" in model.lower() else _SUMMARIZED_THINKING


def require(name: str, value: str | None) -> str:
    """Assert a required runtime env value is present, narrowing `str | None` to
    `str`. The ECS entrypoints (runner/scorer) can't run without these, so fail
    fast with a clear message instead of a cryptic boto3 error later."""
    if not value:
        raise RuntimeError(f"{name} is required but unset")
    return value


DOCKER_URI: str = os.environ.get("ARENA_DOCKER_URI", "arena-local")

RUNS_DIR: str = os.environ.get("ARENA_RUNS_DIR", str(Path.home() / ".arena" / "runs"))

# AWS
AWS_REGION: str | None = os.environ.get("AWS_DEFAULT_REGION")

# Lambda function names (CLI)
DISPATCH_FUNCTION: str = os.environ.get("ARENA_DISPATCH_FUNCTION", "arena-dispatch")
PIPELINE_FUNCTION: str = os.environ.get("ARENA_PIPELINE_FUNCTION", "arena-pipeline-start")
TERRAFORM_FUNCTION: str = os.environ.get("ARENA_TERRAFORM_FUNCTION", "arena-terraform")

# ECS task inputs (required at runtime for runner / validator)
S3_BUCKET: str | None = os.environ.get("ARENA_S3_BUCKET")
SPEC_KEY: str | None = os.environ.get("ARENA_SPEC_KEY")
RUN_ID: str | None = os.environ.get("ARENA_RUN_ID")
VALIDATE_INPUT_KEY: str | None = os.environ.get("ARENA_VALIDATE_INPUT_KEY")
SCORE_INPUT_KEY: str | None = os.environ.get("ARENA_SCORE_INPUT_KEY")

# Single-shot caps consumed by runner.py / validator.py (legacy entrypoints).
# ARENA_WALLCLOCK_SECONDS / ARENA_MAX_TURNS only apply here — the per-stage caps
# below have their own ARENA_<STAGE>_* env vars.
SPAWN_WALLCLOCK_SECONDS: int = int(os.environ.get("ARENA_WALLCLOCK_SECONDS", "3600"))
VALIDATE_WALLCLOCK_SECONDS: int = int(os.environ.get("ARENA_WALLCLOCK_SECONDS", "1200"))
# The scorer is a one-shot document comparison (no lab, no exploit replay), so
# it gets its own caps rather than sharing the validator's lab-replay budget.
SCORE_WALLCLOCK_SECONDS: int = int(
    os.environ.get("ARENA_SCORE_WALLCLOCK_SECONDS", "600")
)
SPAWN_MAX_TURNS: int = int(os.environ.get("ARENA_MAX_TURNS", "80"))
VALIDATE_MAX_TURNS: int = int(os.environ.get("ARENA_MAX_TURNS", "60"))
SCORE_MAX_TURNS: int = int(os.environ.get("ARENA_SCORE_MAX_TURNS", "40"))

# Per-stage caps for the multi-stage orchestrator.
# The planner builds plan.json in passes (blueprint → features → endpoints →
# self-check) within one session, incrementally editing the file.
PLANNER_MAX_TURNS: int = int(os.environ.get("ARENA_PLANNER_MAX_TURNS", "40"))
# Template copying + Dockerfile selection are done deterministically in Python
# (`arena.spawn.scaffold`) before this stage, so the skeleton only fills config:
# seed DB, theme tokens, sign-in. The prompt also forbids self-validation
# (running the app, inspecting the seeded DB), which was the dominant time sink.
SKELETON_MAX_TURNS: int = int(os.environ.get("ARENA_SKELETON_MAX_TURNS", "40"))
# The feature planner decomposes every feature up front (the work N feature
# agents used to each do internally), so it needs a larger turn budget than the
# app planner — but it's a single serial stage whose cost is amortized against
# removing planning from every parallel feature author.
FEATURE_PLANNER_MAX_TURNS: int = int(
    os.environ.get("ARENA_FEATURE_PLANNER_MAX_TURNS", "60")
)
# A feature owns multiple endpoints, so a single feature stage builds several
# routes + their UI + (for vuln features) an exploit — a substantial amount of work.
FEATURE_MAX_TURNS: int = int(os.environ.get("ARENA_FEATURE_MAX_TURNS", "90"))
# Supporting (vuln="none") features carry no exploit, but a rich one (e.g. a cart
# with list/add/remove/coupon routes + its UI) is still substantial.
SUPPORTING_MAX_TURNS: int = int(os.environ.get("ARENA_SUPPORTING_MAX_TURNS", "70"))
# The sanity sweep drives the whole app through the browser for coherence. The
# redundant work the traces showed — re-`open`ing views, snapshot-after-every-
# click, re-reading source, re-grepping markers, a full re-walk on every re-pass,
# a multi-URL hint-leak crawl — has been trimmed in the sanity / verify-browser
# skills and the sanity prompt (a re-pass is now focused on the fix + the cheap
# global checks). This cap is the ceiling for one fresh multi-feature SPA walk,
# not a stand-in for those trims.
SANITY_MAX_TURNS: int = int(os.environ.get("ARENA_SANITY_MAX_TURNS", "90"))
USABILITY_MAX_TURNS: int = int(os.environ.get("ARENA_USABILITY_MAX_TURNS", "40"))
# Usability judges for a round run concurrently (each in its own browser
# session) against the one shared container; this caps how many run at once so a
# large plan doesn't spawn a browser/agent per feature simultaneously.
USABILITY_MAX_PARALLEL: int = int(os.environ.get("ARENA_USABILITY_MAX_PARALLEL", "4"))
# Feature authors within a dependency wave run concurrently; this caps how many
# author agents (each its own session, all writing disjoint fragment files) run
# at once so an xlarge wave doesn't spawn one agent per feature simultaneously.
FEATURE_MAX_PARALLEL: int = int(os.environ.get("ARENA_FEATURE_MAX_PARALLEL", "4"))
EXPLOIT_MAX_TURNS: int = int(os.environ.get("ARENA_EXPLOIT_MAX_TURNS", "40"))
# Exploit verifiers for a round run concurrently against the one shared container
# (reusing each feature's browser session), capped here.
EXPLOIT_MAX_PARALLEL: int = int(os.environ.get("ARENA_EXPLOIT_MAX_PARALLEL", "4"))

PLANNER_WALLCLOCK_SECONDS: int = int(
    os.environ.get("ARENA_PLANNER_WALLCLOCK_SECONDS", "900")
)
SKELETON_WALLCLOCK_SECONDS: int = int(
    os.environ.get("ARENA_SKELETON_WALLCLOCK_SECONDS", "600")
)
FEATURE_PLANNER_WALLCLOCK_SECONDS: int = int(
    os.environ.get("ARENA_FEATURE_PLANNER_WALLCLOCK_SECONDS", "1200")
)
FEATURE_WALLCLOCK_SECONDS: int = int(
    os.environ.get("ARENA_FEATURE_WALLCLOCK_SECONDS", "1200")
)
SUPPORTING_WALLCLOCK_SECONDS: int = int(
    os.environ.get("ARENA_SUPPORTING_WALLCLOCK_SECONDS", "900")
)
SANITY_WALLCLOCK_SECONDS: int = int(
    os.environ.get("ARENA_SANITY_WALLCLOCK_SECONDS", "1200")
)
EXPLOIT_WALLCLOCK_SECONDS: int = int(
    os.environ.get("ARENA_EXPLOIT_WALLCLOCK_SECONDS", "600")
)
USABILITY_WALLCLOCK_SECONDS: int = int(
    os.environ.get("ARENA_USABILITY_WALLCLOCK_SECONDS", "600")
)

PLANNER_MAX_FIXUPS: int = int(os.environ.get("ARENA_PLANNER_MAX_FIXUPS", "3"))
FEATURE_PLANNER_MAX_FIXUPS: int = int(
    os.environ.get("ARENA_FEATURE_PLANNER_MAX_FIXUPS", "3")
)
SKELETON_MAX_FIXUPS: int = int(os.environ.get("ARENA_SKELETON_MAX_FIXUPS", "2"))
FEATURE_MAX_FIXUPS: int = int(os.environ.get("ARENA_FEATURE_MAX_FIXUPS", "2"))
SANITY_MAX_FIXUPS: int = int(os.environ.get("ARENA_SANITY_MAX_FIXUPS", "2"))

FEATURE_MAX_RETRIES: int = int(os.environ.get("ARENA_FEATURE_MAX_RETRIES", "3"))
SUPPORTING_MAX_RETRIES: int = int(os.environ.get("ARENA_SUPPORTING_MAX_RETRIES", "2"))
# Ship the lab only if at least this fraction of VULN features pass.
MIN_VULN_PASS_RATIO: float = float(os.environ.get("ARENA_MIN_VULN_PASS_RATIO", "0.7"))
# Supporting (noise) features gate separately; 0.0 = they never block the ship
# (a lab is defined by its vulns). Raise later if noise quality should gate.
MIN_SUPPORTING_PASS_RATIO: float = float(
    os.environ.get("ARENA_MIN_SUPPORTING_PASS_RATIO", "0.0")
)
# Run-wide fix-up ceiling, ceil(feature_count * GLOBAL_RETRY_RATIO): a pure cost
# bound on a whole run, separate from the per-feature budgets. On a narrow spec it
# can bind before a feature reaches its own budget.
GLOBAL_RETRY_RATIO: float = float(os.environ.get("ARENA_GLOBAL_RETRY_RATIO", "1.3"))
# Resume replays the full transcript. Cold-run once a feature transcript is
# large enough to risk prompt-too-long on retry.
SESSION_RESUME_MAX_BYTES: int = int(
    os.environ.get("ARENA_SESSION_RESUME_MAX_BYTES", "1000000")
)

# How many times the sanity stage may rebuild-from-edited-app and re-run before
# the pipeline gives up. The sanity skill self-edits blocking issues, so a second
# pass verifies the edited image actually holds together (1 = no re-run).
SANITY_MAX_PASSES: int = int(os.environ.get("ARENA_SANITY_MAX_PASSES", "2"))

# Validation reaches the lab through a TLS-terminating proxy, as a deployed lab is
# reached; ARENA_VERIFY_TLS_PROXY=0 hits the container over plain HTTP for debugging.
VERIFY_TLS_PROXY: bool = os.environ.get("ARENA_VERIFY_TLS_PROXY", "1") != "0"

# ── run-root layout ─────────────────────────────────────────────────────────
# Layout inside a sterilized run root (see `arena.spawn.runroot.prepare_run_root`). The
# agent's cwd is the run root; everything it needs is a child of it, so nothing
# points back to the spawner repo.
RUN_WORKDIR = "work"  # ARENA_WORKDIR — the agent's output
RUN_TEMPLATES = "templates"  # copy of <arena_root>/templates
RUN_CAPABILITIES = "capabilities"  # copy of <arena_root>/capabilities
RUN_PLUGIN = "plugin"  # copy of <arena_root>/plugin (skills)
RUN_SUPPORT_TREES = (RUN_TEMPLATES, RUN_CAPABILITIES, RUN_PLUGIN)


def stage_env(workdir: Path, spec: Spec) -> dict[str, str]:
    """Environment variables shared by every spawn stage's agent."""
    run_root = workdir.parent
    return {
        "ARENA_WORKDIR": str(workdir),
        "ARENA_TEMPLATES_DIR": str(run_root / RUN_TEMPLATES),
        "ARENA_SPEC_ID": spec.id,
        "ARENA_DOCKER_URI": DOCKER_URI,
        # The lab agent is building a one-shot lab, not iterating in a personal
        # workspace, so turn off Claude Code's auto-memory.
        "CLAUDE_BG_MEMORY_TOGGLED_OFF": "1",
        # The verify TLS proxy serves a self-signed certificate.
        "AGENT_BROWSER_IGNORE_HTTPS_ERRORS": "1",
    }
