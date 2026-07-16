# ARENA Spawner — Improvement Plan

This document captures the insights from two architectural sweeps of the
spawner pipeline (prompt/technical sweep + product/architecture sweep) and the
prioritized plan to act on them. Hand this file to any agent that picks up one
of the linked Linear tasks so they have the shared mental model.

Companion artifacts (local, not checked in):

- `~/.agent/diagrams/spawner-architecture-sweep.html` — product/architecture sweep
- `~/.agent/diagrams/spawner-improvement-analysis.html` — original technical sweep
- `~/.agent/diagrams/spawner-prod-vs-local.html` — prod vs local trace comparison

Linear tracking: project **ARENA - V1**, team **Engineering**, milestone
**generator v1**.

---

## 1. Background: what the spawner is, what it produces

The spawner is a 4-stage Claude Agent SDK pipeline that turns a
`SpecDocument` (theme + technology + vulnerability mix) into a runnable
benchmark lab:

```
planner  →  skeleton  →  feature loop  →  sanity
```

Each stage is its own `ClaudeSDKClient` invocation against an `add_dirs=[workdir]`
sandbox, with the agent's cwd set to the ARENA repo root. The planner emits a
`Plan` (list of `PlanFeature`s, each tied to one capability scenario and one
`endpoint: str`). The skeleton renders a per-framework template into the workdir.
The feature loop iterates features serially, each running a feature agent and
then a verifier. The sanity stage does a final smoke check.

Three things consistently produce poor lab quality today, and they map cleanly
onto the priority tiers below:

1. **Plumbing/runtime issues** the agent fights against in every run (skills
   loaded as raw system prompts, the agent reading the spawner's own source,
   thin capability descriptions, a documented browser tool that isn't packaged).
2. **Infra-shaped optimizations** where the agent is being asked to make
   decisions the spec already determines (technology selection, theme flows),
   and where validation is structural-only.
3. **Structural model issues** — feature↔endpoint is 1:1, planning is
   single-shot, feature agents have no internal planning loop, verification
   checks exploitability but not usability, cross-feature awareness is absent.

---

## 2. Evidence highlights (so you don't have to re-do the sweep)

Trace IDs referenced are in Logfire; query via
`./.claude/skills/logfire/scripts/logfire.sh`.

- **Skills are read as plaintext, not invoked.** `spawner/arena/prompts.py::_load_skill`
  reads `SKILL.md` and pastes it into the system prompt — there is no `Skill`
  tool wiring. Anything in `references/` is never loaded unless an agent reads
  it explicitly.
- **Agent reads spawner internals.** Prod sanity stage made these reads:
  `/arena/arena/manifest.py`, `/arena/arena/spec.py`, then ran
  `python3 -c "from arena.manifest import Manifest"`. The cwd is the ARENA repo,
  not the workdir.
- **Capability scenarios are placeholders.** ~70 of 205 yamls under
  `spawner/capabilities/exploit/**` are ~13-line stubs where `technique` is
  basically a restatement of `summary`. Agents spend turns inferring what is
  actually expected.
- **`agent-browser` exit 127 in prod.** Trace `019eb0f9641ac40196fd2798497d8aba`
  shows 17 records where the sanity agent runs `agent-browser open …` and gets
  `/bin/bash: line 1: agent-browser: command not found`, then falls back to
  curl. The skill `sanity-check-vuln-app/references/browser-verify.md` is 80
  lines of documentation for a binary that isn't in the spawner image.
- **Plan validation is structural-only.** `Plan._validate_against_spec` checks
  vuln-token coverage; nothing checks feature count, difficulty match, or
  whether features make product sense.
- **Capability silent L1 fallback.** `spawner/arena/capabilities.py::resolve_for_feature`
  sorts by `scenario.level` and returns the first match — so a request for a
  high-difficulty SQLi resolves to the L1 stub yaml without surfacing the
  mismatch.
- **`PlanFeature.endpoint: str`.** A feature is exactly one endpoint. Real
  features ("write a post," "checkout") need multiple endpoints; the agent
  either splits them into nonsensical mini-features or smuggles extra
  endpoints inside one feature implementation.
- **Templates are missing the markers the skills reference.** `plan-vuln-app`
  expects `<!-- AGENT FEATURE NAV -->` and `<!-- AGENT FEATURE SECTIONS -->`
  in the skeleton; Flask/Express templates ship without them. Vanilla has only
  `<!-- --- AGENT: add content sections below --- -->`.
- **Single-shot planner.** With `attackSourceSize: massive`, the planner emits
  11–14 features in one turn. There is no decomposition pass and no per-feature
  sub-plan.
- **(Resolved) Exploit verification is now agentic.** The deterministic goal-log
  gate was retired: `verify_exploit` reproduces the vuln against the running lab
  (browser/curl), and a separate usability judge tests UI reachability.

---

## 3. The plan

Three priority tiers. Inside a tier, items are roughly ordered by
dependency / blast radius but can be parallelized.

### P0 — runtime hygiene (small, technical, unblocks everything else)

These are cheap to fix and remove constant background drag on every run.

1. **Load skills as actual skills, not system files.**
   - Today: `_load_skill()` pastes `SKILL.md` into the system prompt. Anything
     in `references/` is invisible to the agent.
   - Fix: wire skills through the Agent SDK's skill loading so the agent
     invokes them via the `Skill` tool. Reserve system-prompt content for the
     genuinely always-on stage instructions.
   - Untangle the conflation: things we want loaded on every turn should live
     in the stage prompt; things the agent reaches for on demand should be
     skills.

2. **Scope skills/`CLAUDE.md` discovery to the workdir for local runs.**
   - Today: running the spawner locally pulls in the user's global
     `~/.claude/CLAUDE.md` and any project-level CLAUDE.md the cwd traversal
     finds. This contaminates the agent context with personal config and
     coding standards that don't apply to the lab.
   - Fix: configure the SDK so the `Skill` tool and CLAUDE.md discovery are
     rooted at the workdir, not the ambient filesystem.

3. **Forbid the agent from reading the spawner's own code.**
   - Today: cwd is the ARENA repo root with `add_dirs=[workdir]`. The agent can
     and does read `arena/manifest.py`, `arena/spec.py`, etc. — none of which
     are relevant to the lab it's building.
   - Fix: set cwd to the workdir, and bring in only the inputs the agent needs
     (the spec block, the resolved capability scenarios, the relevant skills).
     The spawner's source code must not be reachable.

4. **Beef up capability descriptions in the prompt.**
   - Today: many capability yamls are 13-line stubs; what the agent receives
     in the prompt is even thinner. Agents burn turns reverse-engineering what
     a capability is supposed to look like, which is the most common cause of
     hitting turn/wallclock limits.
   - Fix: enrich each capability yaml with a worked example (concrete request,
     concrete vulnerable code shape, concrete exploit) and surface those
     fields in the prompt. Prioritize the capabilities the high-traffic specs
     actually request.

5. **Install `agent-browser` in the spawner runtime.**
   - Today: the sanity skill documents `agent-browser open …` extensively, the
     agent dutifully tries it, gets exit 127, and falls back to curl. "Browser
     verification" is in name only.
   - Fix: package a real headless browser (Playwright is the obvious choice —
     Python-native, scriptable, deterministic) into the spawner image. This is
     the literal prerequisite for the P1 real-verification item.

### P1 — optimizations against the existing model

These keep the current data model but make the pipeline produce better labs
with fewer turns.

6. **Translate parts of the spec deterministically.**
   - Today: technology selection, framework, and many scaffolding decisions
     are punted to the agent even when the spec already specifies them.
   - Fix: pre-resolve everything the spec determines (framework, template,
     theme preset, fixed file layout) before the planner stage runs, and pass
     the agent decisions, not options. Saves turns and removes a class of
     incorrect choices.

7. **Theme skills for the closed set of supported themes.**
   - Today: 9 `ThemePreset` enum values; no theme-conditioned guidance. The
     planner has to imagine what a "support ticketing" or "hr_portal" app
     looks like every time.
   - Fix: one skill per theme containing the canonical user flows, page
     inventory, and feature/endpoint conventions. Invoked by the planner once
     the theme is known.

8. **Technology skills (probably).**
   - Same shape as theme skills: per-stack guidance (Flask vs Express vs
     vanilla static) for idiomatic structure, common pitfalls, and the markers
     the skeleton stage expects. Defer until theme skills are landed and we
     can see what's still left as ambient knowledge the agent has to invent.

9. **Plan validation: difficulty match, lab size, sensibility, spec match.**
   - Today: `Plan._validate_against_spec` checks vuln-token coverage and
     endpoint uniqueness — nothing else.
   - Fix:
     - Validate that scenario level matches the spec's requested difficulty
       (the silent L1 fallback in `resolve_for_feature` is a concrete bug:
       fix the sort and surface the mismatch).
     - Validate plan size against `attackSourceSize` budget (currently massive
       → 11–14 features with no upper bound check).
     - Add a coherence check: features make sense together, theme-consistent,
       endpoints are a plausible product surface.
     - Make the spec↔capability mismatch explicit: when a spec requires
       behavior the current capability taxonomy can't express (e.g., "must use
       a real browser"), fail fast with an actionable error instead of silently
       generating a degraded lab.

10. **Real browser verification (depends on P0 #5).**
    - Once `agent-browser`/Playwright is actually present, replace the curl
      fallbacks in the sanity stage with real browser drives. Also add an
      in-run reachability probe to the feature agents: did the feature show
      up in the UI navigation, is it clickable, does it return a 200 from a
      real browser session?

11. **Feature agents need internal planning.**
    - Today: the feature loop hands the agent a `PlanFeature` and asks it to
      implement and verify in one go. The agent often produces shallow
      implementations because it never decomposed the feature.
    - Fix: give feature agents an explicit plan-then-execute structure (a
      cheap planner pass that emits the sub-tasks for the feature, followed
      by execution). This is where multi-step planning pays off most.

### P2 — structural changes to the model

These are bigger lifts. They unlock product-quality labs but require schema
and pipeline changes.

12. **Feature↔Endpoint is N:M, not 1:1.**
    - Today: `PlanFeature.endpoint: str`. The "uniqueness" rule in the skill
      then forces the planner to atomize real features into mini-features
      that don't make sense as products (mini-vulnerable's "non-writeable"
      feature is the canonical example).
    - Fix: `PlanFeature.endpoints: list[Endpoint]` (or similar). Update plan
      validation to enforce uniqueness across features at the endpoint level,
      not feature level. Update prompts and templates accordingly.

13. **Cross-feature awareness.**
    - Today: feature agents run serially with no shared state about siblings.
      Style and interactivity drift across features.
    - Fix: feed each feature agent a compact summary of already-built features
      (page list, nav entries, style tokens, shared components) and require
      it to integrate. Probably implies a shared "lab manifest" the agents
      read and append to.

14. **Feature agent self-validation.**
    - Today: verifier owns all validation; the feature agent has no internal
      check.
    - Fix: feature agent runs its own functional smoke test before declaring
      done. Requires longer per-feature turn budgets but reduces verifier
      churn.

15. **Verify usability, not just exploitability.** *(Done.)*
    - A usability judge now drives each feature with a real browser (nav entry,
      primary flow end-to-end) and the agentic exploit verifier reproduces the
      vuln against the same lab — the goal-log gate is retired.

16. **Multi-step planning.**
    - Today: planner is single-shot. Output is bounded by one LLM turn, and
      large specs hit ceiling output well before they hit complexity ceiling.
    - Fix: decompose planning into passes — theme/page inventory → feature
      list → per-feature endpoint sketch → final plan. Each pass has a
      narrower job and a clearer validator.

---

## 4. How to use this document if you're picking up one of the tasks

- Read the relevant section above for the *why*.
- Read the linked sweep HTMLs if you want the longer trace evidence.
- The Linear issue body links back here; keep it in sync if your work changes
  the plan (especially the P2 items, which are most likely to evolve).
- Before starting, run a fresh local spawn end-to-end so you have a current
  baseline trace to compare against.
