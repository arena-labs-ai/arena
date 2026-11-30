# Spawner architecture

How `spawner/` turns a YAML **spec** into a built, verified, intentionally-vulnerable Docker lab. This is the "AI Lab Generation" piece (FR-3) of the Benchmark Generator product — locally it runs against your Docker daemon and `claude` login; in the cloud it's driven by Lambda/Step Functions + ECS.

For _running_ it, see [`spawner/README.md`](../spawner/README.md). This doc is the map: what the moving parts are, how they fit, and where the rough edges are.

## Where the spawner sits

`platform/` is the product (dashboard, API, wizard — milestones M1+). `spawner/` is the generator the platform calls in M2. The wizard's `WizardConfig` is the wire format that becomes `Spec` (`arena/spec.py`); everything downstream is derived from it.

## The pipeline (`arena/spawn/`)

`spawn.py` is now a **package** (`arena/spawn/`): `pipeline.py` is the orchestrator and each stage is its own module (`planner.py`, `scaffold.py`, `skeleton.py`, `feature.py`, `supporting.py`, `usability.py`, `sanity.py`, `image.py`), all sharing the envelope in `stage.py`. Every agent stage is a fresh `ClaudeSDKClient` session; the Python verifier (`arena/verify/`) owns the Docker build/run lifecycle, the agent never runs `docker build`/`push`.

The high-level flow (`pipeline.py:spawn`):

| Step | Who | Produces / does | Python verification |
| --- | --- | --- | --- |
| **scaffold** | Python (no agent) | `copy_stack_template` copies the stack's backend (+ frontend) template into `work/app/` and picks the Dockerfile strategy deterministically | — |
| **planner** | agent (Read/Write/Glob/Grep + Skill, no Bash) | `plan.json` | `Plan.load()` — schema + every spec vuln covered + feature/page/endpoint bands |
| **skeleton** | agent (+Bash/Edit) | fills the scaffolded `app/` (seed DB, theme tokens, sign-in) | `verify_skeleton` — `docker build` + `/api/health`; for `api_spa` stacks also probes `/` serves the SPA |
| **feature loop** | agents | per vuln feature: its route(s) + a human-readable `solutions/<name>.md` writeup; per supporting feature (`vuln=="none"`): a page + nav wiring, no vuln | **deferred** — see below |
| **sanity** | agent (+`ARENA_LAB_URL` set) | `solution.md` + `manifest.json` | hint-leak crawl + agent-browser UI sweep; `Manifest.load()` |
| **image push** | Python (no agent) | rebuilds the final image and pushes it (registry tags only) | orchestrator owns the push guarantee |

Output lands in a sterilized **run root** at `cfg.RUNS_DIR/<spec.id>-<rand8>/` (default `~/.arena/runs/…`). The agent's cwd is the run root; its output goes to `work/` (`$ARENA_WORKDIR`), and copies of `templates/`, `capabilities/`, and `plugin/` are placed alongside so nothing points back at the spawner repo (`spawn/runroot.py`). Those copies are pruned on exit; on failure the workdir is preserved and the path logged.

**Models:** the sanity stage runs on `cfg.MODEL` (Sonnet); the planner runs on `cfg.PLANNER_MODEL` (defaults to `IMPL_MODEL`, Opus); the implementation stages (skeleton + vuln/supporting features) run on the stronger `cfg.IMPL_MODEL` (Opus); the usability judge runs on `cfg.USABILITY_MODEL` and the exploit verifier on `cfg.EXPLOIT_MODEL` (both default to `MODEL`, Sonnet).

### Deferred validation (the feature loop)

Validation is **deferred and batched** (`pipeline.py` docstring). Phase A authors *every* feature first (each in its own session). Then, per round:

1. **Build once** — `verifier.build_and_run` builds the whole app and starts one shared container.
2. **Usability judging (concurrent)** — for each feature, `judge_usability` drives the running lab with a real browser and writes `usability/<name>.json` (a `UsabilityVerdict`). Capped at `cfg.USABILITY_MAX_PARALLEL` concurrent judges against the shared container, each in its own browser session.
3. **Exploit verification (concurrent)** — for each *vuln* feature not already flagged by usability, `verify_exploit` runs an agent that independently reproduces the intended vulnerability against the **same shared container** (browser for client-side bugs, curl for server-side) and writes `exploits/<name>.json` (an `ExploitVerdict`). Capped at `cfg.EXPLOIT_MAX_PARALLEL`; supporting features have nothing to verify.

Features that come back with feedback are fixed by **resuming their own author session** (short retry prompt + prior diff). The round repeats until clean or retries are exhausted — so no feature is ever judged against a half-built lab.

### Stage envelope & fixup loop

- `spawn/stage.py:run_agent_stage` wraps each stage with a wall-clock `asyncio.timeout`, locks down tools/cwd (`stage_options`: `setting_sources=[]`, `bypassPermissions`, run-root-only `add_dirs`, the local `arena-spawner` plugin), maps `AgentError → SpawnError(reason)`, and records a `StageRecord` (role, cost, turns, duration, tokens) into `SpawnMeta` (`budget.py`, surfaced in `manifest.sdk_metadata` and `run_metrics.json` — see [Run metrics](#run-metrics-workrun_metricsjson)). A failed stage records whatever its last `ResultMessage` reported; a wallclock timeout has none, so only its duration.
- `agent.py:run_with_validation` is the heart: run the agent, call `validate()`, and on a _fixable_ error (`ValidationError`, `PlanError`, `json.JSONDecodeError`, `FileNotFoundError`, `VerifierFailure`) send a follow-up message **in the same session** with the diff and let the agent repair. Up to `*_MAX_FIXUPS` (default 2) in-session repairs.
- The feature loop adds an **outer** retry on top: a feature that keeps failing is retried up to `FEATURE_MAX_RETRIES` (default 3) — `SUPPORTING_MAX_RETRIES` (default 2) for supporting features — feeding the prior verifier diff back in. The sanity stage gets `SANITY_MAX_PASSES` (default 2) rebuild-and-recheck passes. Wall-clock timeouts do not retry.

### Run metrics (`work/run_metrics.json`)

`spawn()` writes `work/run_metrics.json` in its `finally`, so **every** run leaves one — success, `SpawnError`, or anything else (outcome `aborted`). A failed write (`OSError`) is logged at error level and never replaces the run's own exception or skips the support-tree prune. The schema is `budget.RunMetrics` (Pydantic, `schema_version: 1`):

| Field | Meaning |
| --- | --- |
| `schema_version` | `1`; bump on a breaking change |
| `outcome` | `ok`, the `SpawnReason` code, or `aborted` (escaped without a `SpawnError`, e.g. cancellation) |
| `failure_detail` | `SpawnError.detail` (internal diagnostics, not user copy); for `aborted`, `<ExceptionType>: <message>` (truncated); else null |
| `pipeline_wall_clock_ms` | real elapsed time from `SpawnMeta` creation to the write |
| `total_duration_ms` | sum of stage durations — over-counts parallel stages; kept because the platform may read it |
| `total_cost_usd`, `total_turns`, `cost_usd_by_role` | stage totals; roles below |
| `features`, `validation_rounds`, `fix_sessions` | plan size, validation rounds run, fix author sessions started |
| `first_pass_validation_rate` | features passing round 0 ÷ features (null unless round 0 completed) |
| `phases[]` | `{name, started_ms, duration_ms, completed}` for `planner`, `skeleton`, `feature_planner`, `authoring`, `validation_round_<n>`, `fix_batch_<n>`, `sanity`, `image`. `image` nests inside `sanity`; `started_ms` is relative to pipeline start |
| `rounds[]` | per validation round: `checked` (usability-judged), `passed_usability`, `exploit_checked`, `passed_exploit`, `failed` (features with feedback, incl. author timeouts; null until the round completes), `sent_to_fix`. A build or auth-gate failure leaves the check counts at 0 |
| `stages[]` | every `StageRecord`: `stage`, `role`, `turns`, `cost_usd`, `duration_ms`, `outcome`, `note`, and `input_tokens` / `output_tokens` / `cache_read_input_tokens` / `cache_creation_input_tokens` when the SDK's `ResultMessage.usage` reports them |

Stage roles come from the stage name's first `:` segment (`budget.role_for_stage`): `planner`, `feature_planner` → `design`; `skeleton`, `feature:*`, `supporting:*` (author and fix) → `implement`; `usability:*`, `exploit:*`, `sanity` → `verify`.

`manifest.sdk_metadata` keeps its shape (`stages`, `total_cost_usd`, `total_turns`, `total_duration_ms`) and adds `pipeline_wall_clock_ms`. The `arena.pipeline` Logfire span carries the same totals: `arena.pipeline.{outcome, stage_count, total_turns, total_cost_usd, total_duration_ms, wall_clock_ms, features, validation_rounds, fix_sessions, first_pass_validation_rate}` and `arena.pipeline.cost_usd.<role>`; each `arena.agent_stage` span gets `arena.agent.role`.

### Feature verification contract

There is no deterministic exploit gate. The verifier (`arena/verify/`) is split: `engine.py` exposes `build_and_run` (build / health / leave the container running for the caller to share) and `prelogin_cookie_jar` (best-effort sign-in as the feature's role with the seeded creds → a curl cookie jar the agents inject to skip the login); `docker.py` wraps the `docker` CLI (tuple returns, no exceptions). Both verifiers are **agents** driving the one shared lab:

1. `build_and_run` rebuilds the image, starts one container, waits for health (`/api/health`, multi-candidate base resolution for docker-in-docker), and leaves it running.
2. The **usability judge** (`judge_usability`, skill `verify-feature-usability`) browser-drives each feature and writes a `UsabilityVerdict`.
3. The **exploit verifier** (`verify_exploit`, skill `verify-feature-exploit`) independently reproduces the intended vuln against the same lab and writes an `ExploitVerdict` (`fired` + actionable `issues`) — judging both that the vuln fires *and* that the target is hardened to the scenario's level. It reproduces the exploit itself rather than trusting a script; a check it can't run (no browser for a UI exploit) returns a *blocking* verdict, never a silent pass.

The feature-writer authors `solutions/<name>.md` (a human-readable exploit walkthrough) which doubles as the exploit verifier's ground truth; the sanity stage concatenates those into `solution.md`. There is no exploit script, no `/var/log` signal, and no separate post-deploy validator.

## Spec → derived values (`arena/spec.py`)

`Spec` is the wizard config plus `id`/`name`. Almost everything is a derived `@property`:

- `stack` (cached) resolves the `(framework, frontend_framework)` pair against the `STACKS` registry in `arena/stacks.py`; an unregistered pair raises `StackResolutionError` at load time (`from_yaml`) — no silent fallback. `deployment_model` and `terraform_module` read straight off the resolved `StackDef`.
- `credentials` are auto-seeded whenever `auth.method != none` (`admin@ares.local` / `user@ares.local`). Creds in `customPrompt` are narrative only.
- `category` = first vuln; `difficulty` = hardest vuln.
- `vulnerability_tokens` maps categories to capability tokens (e.g. `xss → xss_stored`) via `_VULN_DEFAULT_VARIANT`, falling back to the bare category.
- `feature_band` maps `endpoint_count` (from `attackSourceSize`) to a `(min_features, max_features, min_pages)` tuple the planner coverage check enforces.

## Stacks (`arena/stacks.py`)

A declarative, enum-typed registry. Backends (`Framework`): `flask, express, fastapi, laravel`. Frontends (`FrontendFramework`): `react, vue, vanilla`. Seven first-class `StackDef`s, each carrying its `DeploymentModel`, `TerraformModule`, `DockerfileStrategy`, and (for full-stacks) its `tech_skill` + `design_skill`:

| Stack | Backend | Frontend | Deployment | Build | Skills |
| --- | --- | --- | --- | --- | --- |
| `react-express` | express | react | `api_spa` | multistage (npm build → Express serves `dist`) | `tech-react-express` + `design-tailwind-shadcn` |
| `vue-fastapi` | fastapi | vue | `api_spa` | multistage (npm build → FastAPI serves `dist`) | `tech-vue-fastapi` + `design-tailwind-shadcn` |
| `vanilla-flask` | flask | vanilla | `api_spa` | single (static, no build) | `tech-vanilla-flask` + `design-token-css` |
| `php` | laravel | — | `monolithic` | single | `tech-php` + `design-token-css` |
| `express` / `flask` / `fastapi` | (resp.) | — | `api_only` | single | none |

The removed `gin`/`django`/`rails` backends and `nextjs`/`nuxtjs` (SSR) frontends are deleted, not fallbacks.

## Capability taxonomy (`capabilities/` + `arena/capabilities.py`)

Maps to the product's "intensity ladders". On-disk layout:

```
capabilities/<axis>/<capability>/L<n>/<scenario>.yaml
```

Each leaf YAML is one `Scenario` (`kind: exploit` is stackable per-vuln; `kind: lab-wide` is a per-lab singleton). L1 trivial → L4 adversarial mirrors the difficulty enum.

- **Planner** browses one line per capability (`REGISTRY.browse`), then `Read`s a folder to pick an exact level/file and records it in `feature.scenario`.
- **Resolution** (`resolve_for_feature`): planner's explicit path → lowest-level scenario declaring `vuln: <token>` → `_generic/fallback.yaml`.
- **Consumption**: the resolved scenario's prompt block guides the feature writer (what vuln to build) and the exploit verifier (what to reproduce). There is no `VerificationSpec` / `verification.json` — the verifier is an agent, not a replayed payload.

## Skills

Skills live in **two** places:

**`spawner/plugin/skills/`** — the `arena-spawner` local plugin (`PLUGIN_NAME = "arena-spawner"`), copied into the run root and **invoked via the `Skill` tool**. `stage.py:stage_options` lists the stage's own skill plus `extra_skills`. Categories:

- **Per-stage** (one each): `plan-vuln-app`, `scaffold-vuln-app`, `add-vuln-feature`, `add-supporting-feature`, `validate-feature` (a self-check the feature/supporting writers run before reporting done), `verify-feature-usability`, `verify-feature-exploit`, `sanity-check-vuln-app`.
- **Theme** (11): `theme-generic` (free-text fallback) + 10 presets (`theme-banking`, `theme-ecommerce`, `theme-healthcare`, …). `prompts.py:theme_skills_for` picks one named preset skill, or the generic + all presets for free-text themes.
- **Tech / design** (per-stack): `tech-react-express`/`-vue-fastapi`/`-vanilla-flask`/`-php` and `design-tailwind-shadcn`/`design-token-css`. `prompts.py:stack_skills_for` picks them off `spec.stack.tech_skill`/`.design_skill` (empty for bare API-only backends).
- **Utility**: `verify-browser` (how to drive the lab with `agent-browser`; used by usability + sanity) and `stock-images` (free image URLs; used by skeleton + feature writers).

`prompts.py` injects the supplementary skills via `_theme_skill_instruction` / `_stack_skill_instruction`, appended **after** the stage's own (authoritative) skill invocation.

**`spawner/skills/`** — the `score-report` one-shot document processor that backs the scorer entrypoint below (grade a vendor report). It isn't a plugin skill; the entrypoint stages a cwd containing `.claude/skills/score-report/` (the ECS image bakes it at `/arena`; the local CLI stages a temp dir) so the SDK discovers it, and the agent runs one-shot via `query()` with the `Skill` tool — not the multi-stage orchestrator.

## Templates (`spawner/templates/<stack>/`)

Stack skeletons. Python (`spawn/scaffold.py`) copies the right template and selects the Dockerfile strategy **before** the skeleton agent runs, so the agent only fills config, not structure. Templates ship an `/api/auth/login` + `/api/health` baseline, harmonized `# --- AGENT: ... ---` injection markers, and (for SPA stacks) a shared auth-aware nav shell. Present: backends `flask`, `fastapi`, `express`, `php`; SPA frontends `react`, `vue`, `vanilla` (the `laravel` token maps to the `php` template). `api_spa` stacks use a multi-stage Docker build (`node:20` build stage → backend serves the static `dist/`); the verifier's `docker build` triggers it, so a broken Vite build fails the skeleton stage.

## Scoring (cloud entrypoint)

One ECS task entrypoint sits outside the spawn pipeline and grades artifacts, agent-driven via one-shot `query()`:

- **Scorer** (`arena/scorer.py` + `score.py`, skill `score-report`): grades an uploaded vendor pentest report (PDF/DOCX/HTML/MD) against the lab's ground-truth vulns. The report is attacker-controlled, so it's extracted to plain text **in-process** before the agent sees it (prompt-injection guard). Output is a `ReportScore` (difficulty-weighted L1–L4 findings → 0–100 score, plus informational `extra_findings`). Surfaced in the platform's report-score UI; also runnable locally via `arena score`.

> The post-deploy validate-solution path (`validator.py` / `validation.py` / the `validate-solution` skill) was retired — spawn-time agentic exploit verification replaces it.

## Improvement areas (flagged for the business-workflow effort)

These are the spots most relevant to "make the business workflows realistic":

1. **Business-logic scenarios are stubs.** Every `capabilities/exploit/business-logic/**/L*.yaml` has `technique == summary` (a single line). They carry **no concrete workflow** (no checkout→payment→fulfillment state machine, multi-step approval, coupon/limit ledger). The feature-writer must invent the whole workflow from one line — the biggest lever for realism.
2. **No theme↔workflow coupling.** The planner is told "features must make business sense for the theme," but capability scenarios are theme-agnostic; the only theme grounding is the theme skills + free-text `themeFreeText`/`customPrompt`. Business-logic flaws only feel real when bound to a domain workflow.
3. **Thin scenario techniques weaken verification.** A one-line `technique` gives the feature writer and the exploit verifier little to anchor on. Realistic workflows need an explicit, concrete technique naming the exact invariant the exploit violates.
4. **`business_logic` token has no default variant.** `_VULN_DEFAULT_VARIANT` in `spec.py` lacks a `business_logic` entry, so the token is the bare category and resolution leans on `_by_token`/generic. Worth checking the path picks a sensible capability.
5. **Verifier pre-login is single-role.** `prelogin_cookie_jar` logs in as exactly one role. Multi-actor business-logic exploits (user-initiates / admin-approves, attacker vs victim) aren't covered by the single cookie jar — the exploit verifier has to re-auth inline.

## Glossary of key files

| File | Role |
| --- | --- |
| `arena/spawn/pipeline.py` | Orchestrator: scaffold → stages → deferred validation → image push |
| `arena/spawn/stage.py` | Per-stage envelope: `stage_options`, timeouts, plugin/skill wiring |
| `arena/spawn/{planner,skeleton,feature,supporting,sanity}.py` | The agent stages |
| `arena/spawn/{usability,exploit_check}.py` | Deferred validators — agentic usability judge + exploit verifier; run within the feature loop against the shared lab, not standalone stages |
| `arena/spawn/{scaffold,image}.py` | Python helpers (template copy / image build+push) — not agent stages |
| `arena/agent.py` | SDK session + in-session validation/fixup loop |
| `arena/spec.py` | `Spec` model + all derived properties |
| `arena/stacks.py` | Enum-typed stack registry (`STACKS`, `resolve_stack`) |
| `arena/plan.py` | `Plan`/`PlanFeature` models + spec-coverage checks |
| `arena/prompts.py` | Per-stage prompt + system-append rendering; theme/stack skill injection |
| `arena/scenarios.py` | Resolve the scenario for a feature |
| `arena/capabilities.py` | Load/browse/resolve the `capabilities/` taxonomy |
| `arena/verify/{engine,docker}.py` | Build + run the shared lab, prelogin; docker CLI wrappers |
| `arena/manifest.py` | Final `Manifest` schema + image checks |
| `arena/scorer.py` / `score.py` | Grade an uploaded report (`score-report` skill) |
| `arena/cli.py` | `arena spawn --local <spec>` (local), bare/`spawn` = remote + dispatch/pipeline/terraform/labs/score (AWS) |
| `plugin/skills/*/SKILL.md` | Plugin skills invoked via the `Skill` tool (stages, themes, tech/design) |
| `skills/score-report/SKILL.md` | Inline one-shot skill for the scorer entrypoint |
| `capabilities/**/*.yaml` | The intensity-ladder scenario taxonomy |
| `templates/<stack>/` | Stack skeletons with injection markers |
