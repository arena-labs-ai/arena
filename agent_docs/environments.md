# Environments: local vs prod

Reference for the facts that recur every time we run or debug a spawn. The pipeline
logic is identical local and prod — what differs is where the **image** lands and
which **Logfire project** the trace goes to.

## AWS

- The deployed ARENA platform lives in AWS account **`123456789012`**.
- Region comes from `AWS_DEFAULT_REGION` (`spawner/arena/config.py:41`).
- Remote pipeline plumbing (Lambda names, S3 keys) is configured via `ARENA_*`
  env vars in `config.py:44-53` (`ARENA_DISPATCH_FUNCTION`, `ARENA_PIPELINE_FUNCTION`,
  `ARENA_S3_BUCKET`, …). These are out of scope for a local `arena spawn --local` run.

## Docker image destination

`new_image_tag()` builds `<ARENA_DOCKER_URI>:<spec.id>-<8hex>`
(`spawner/arena/spawn/image.py:13`). Routing is decided by `is_remote_image()`
(`image.py:17`):

- **Local** — default `ARENA_DOCKER_URI=arena-local` (a bare name, no dot). The image
  stays on the local Docker daemon; nothing is pushed. This is the `arena spawn --local`
  dev path.
- **Remote** — a dotted registry host (e.g.
  `123456789012.dkr.ecr.<region>.amazonaws.com/ares/challenge`) makes the spawner
  push the built image to that registry after sanity passes. The `ares/challenge`
  repository name stays stable until existing lab image references are migrated.

## Logfire (trace destination)

- The read token lives in `.claude/skills/logfire/scripts/.env` (`LOGFIRE_TOKEN`).
- **Swap that token to point trace queries at prod vs local** — same `logfire` skill,
  different project. (This is the recurring "I swapped the logfire token to prod"
  step.)
- Service name label: `LOGFIRE_SERVICE_NAME` defaults to `arena-spawner`
  (`spawner/arena/observability.py`).
- For querying and triaging traces, use the **logfire** skill
  (`.claude/skills/logfire/`).

## Local run workdirs

A local spawn writes to `~/.arena/runs/<spec.id>-<8hex>/` (override with
`ARENA_RUNS_DIR`; `config.py:38`). Agent output is under `work/` (`app/`,
`exploits/`, `solutions/`, `plan.json`, `manifest.json`). The workdir is **preserved
on failure**, so a `FAILED` run stays inspectable. To spawn a lab or bring up its
container, use the **run-arena-lab** skill (`.claude/skills/run-arena-lab/`).

## Why a prod run can succeed where local fails

Local runs inherit the host's `~/.claude` (host plugins/skills, peer `out/` dirs to
cargo-cult from, larger system prompt) unless isolation is enforced. The spawner now
isolates each stage (`cwd` = sterilized run root, `setting_sources=[]`; see
[`spawner_skill_authoring.md`](./spawner_skill_authoring.md)), which closes most of
this gap. When a local run behaves differently from prod, compare their traces with
the logfire skill's prod-vs-local recipe.
