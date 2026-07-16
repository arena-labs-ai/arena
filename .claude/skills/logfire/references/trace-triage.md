# ARENA pipeline trace triage

Recipes for diagnosing a spawn — "why did it fail / time out / take so long", per-stage
cost/turns/tokens, tool breakdown, and prod-vs-local comparison. Builds on the span
schema in `SKILL.md`. Run queries with
`./.claude/skills/logfire/scripts/logfire.sh "SQL"`.

## Ground rules

- **Row limit**: a single query truncates at ~100 rows. For a full trace, page by a
  `start_timestamp >=` / `<` window rather than one big `LIMIT`.
- **Big payloads**: redirect `attributes` dumps to a temp file and summarize with a
  throwaway Python script — never read the full JSON into chat.
- **Ingestion lag**: a missing tail may just be unflushed. Re-query after a short wait
  before concluding the run hung.

## 1. Per-stage roll-up (turns / cost / wallclock / outcome)

The cheapest first look. Reads `arena.agent_stage` attributes directly:

```bash
./.claude/skills/logfire/scripts/logfire.sh "SELECT attributes->>'arena.agent.stage' AS stage, attributes->>'arena.agent.model' AS model, attributes->>'arena.agent.outcome' AS outcome, attributes->>'arena.agent.turns' AS turns, attributes->>'arena.agent.max_turns' AS max_turns, attributes->>'arena.agent.wallclock_seconds' AS wallclock, attributes->>'arena.agent.cost_usd' AS cost FROM records WHERE trace_id = 'TRACE_ID' AND message = 'arena.agent_stage' ORDER BY start_timestamp ASC"
```

Read it as: a stage where `turns == max_turns` hit the turn cap; high `wallclock` with
low `turns` means slow tool calls (often browser).

## 2. Per-stage tool histogram

Which tools each stage spent its turns on. Attribute tool calls to a stage by the
time window of that stage's `arena.agent_stage` span (get the windows from query 1).
**Parent-span attribution is unreliable for the sanity stage — use the timestamp
window.**

```bash
# tool counts inside one stage's [start,end) window
./.claude/skills/logfire/scripts/logfire.sh "SELECT attributes->>'tool.name' AS tool, COUNT(*) AS calls FROM records WHERE trace_id = 'TRACE_ID' AND attributes ? 'tool.name' AND start_timestamp >= 'STAGE_START' AND start_timestamp < 'STAGE_END' GROUP BY tool ORDER BY calls DESC"
```

Typical findings: a skeleton burning turns on redundant self-validation (running the
app, curl loops); a sanity/usability stage dominated by `agent-browser` calls (SPA
verification legitimately needs click→hydrate→snapshot per view).

## 3. Per-stage token usage

```bash
./.claude/skills/logfire/scripts/logfire.sh "SELECT SUM(CAST(attributes->>'gen_ai.usage.input_tokens' AS BIGINT)) AS input_tokens, SUM(CAST(attributes->>'gen_ai.usage.output_tokens' AS BIGINT)) AS output_tokens FROM records WHERE trace_id = 'TRACE_ID' AND attributes ? 'gen_ai.usage.input_tokens' AND start_timestamp >= 'STAGE_START' AND start_timestamp < 'STAGE_END'"
```

In-flight spans may only carry `gen_ai.usage.partial.input_tokens` /
`.partial.output_tokens` — fall back to those if the non-partial keys are absent.
A skeleton at multiple-M input tokens vs a few hundred K is the classic "context
bloat" smell (host-plugin leakage, peer `out/` cargo-culting, whole-spec re-reads).

## 4. Failure root-cause playbook

| Symptom | Where to look |
| --- | --- |
| `outcome = max_turns` | query 2 on that stage — what consumed the turns? |
| stage slow, few turns | query 2 — count `agent-browser`/`Bash`; long single calls |
| empty thought blocks | inspect `chat` span content; usually a model/thinking-config issue |
| host plugin / skill leakage | grep tool args for `superpowers:` / non-`arena-spawner:` skills |
| agent reaches for `MEMORY.md`, reads its own code | cwd/isolation regression — see `agent_docs/environments.md` |
| `agent-browser` exit 127 | binary not packaged in the runtime, not a logic bug |

Pull the raw turn-by-turn for a suspect stage with the `Get spans for a trace`
query in `SKILL.md`, windowed to the stage.

## 5. Prod vs local comparison

Run queries 1–3 against the prod trace and the local trace (swap the Logfire token —
see `agent_docs/environments.md`) and diff the per-stage roll-ups. Known axes that
move the numbers: host plugins present (local) vs absent (prod), a peer `out/` to
cargo-cult from, system-prompt size delta, and whether subagent dispatch was used.
