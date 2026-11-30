# Agent harness (`spawner/arena/harness/`)

A small agent loop on [pydantic-ai](https://ai.pydantic.dev/) that runs one session with file and shell tools against any model pydantic-ai supports (OpenRouter included). It does not use the Claude Code CLI or `claude_agent_sdk`; keep it that way (do not import `arena.agent`, `arena.observability` or `arena.spawn` from it). Spawn stages are not wired to it yet.

| Module | Role |
| --- | --- |
| `runner.py` | `run_session(...)` → `SessionResult`, plus `ModelPrice`, `SessionOutcome`, `SessionEvent` |
| `tools.py` | The four tools, `ToolName`, the `TOOLS` registry, path confinement and output truncation |
| `history.py` | `save_history` / `load_history`: message history as JSON (`ModelMessagesTypeAdapter`) |
| `models.py` | The model registry: `resolve_model(id)` → pinned pydantic-ai model + `ModelPrice`; `check_endpoints` for `arena models check` |

## Running a session

```python
result = await run_session(
    model="openrouter:z-ai/glm-5.3-flash",   # or any pydantic-ai Model instance
    system_prompt=..., user_prompt=...,
    cwd=run_root, allowed_dirs=[run_root],
    allowed_tools=[ToolName.READ_FILE],        # read-only; list(ToolName) for everything
    max_turns=40,
    price=ModelPrice(input_per_million=0.0356, output_per_million=0.0815, cached_input_per_million=0.03),
    message_history=load_history(path),        # optional: continue a saved session
    extra_env={"ARENA_WORKDIR": str(workdir)}, # merged over os.environ for bash
    on_event=report_progress,                  # optional async callback
)
save_history(path, result.messages)
```

- **Outcome**: `ok` (the model answered), `max_turns` (it made `max_turns` model calls and still wanted more), or `error` (a pydantic-ai `AgentRunError`, e.g. an HTTP failure or repeated invalid tool arguments; the text is in `result.error`). Every outcome returns the full message history. On `max_turns` the last message is the unsent tool results, so passing the history back resumes cleanly.
- **Turns** are model calls (`RunUsage.requests`), counted per `run_session` call.
- **Cost** is `ModelPrice.cost_usd(usage)` with the caller's `ModelPrice`: uncached input at the input price, cache reads at the cached price (the input price when unset), output at the output price. The model registry supplies prices; the harness has no price table.
- **Events**: `on_event` receives each `ModelResponse` and each `FunctionToolCallEvent` / `FunctionToolResultEvent` as they happen.
- **Tracing**: `arena.observability.configure_observability()` calls `logfire.instrument_pydantic_ai()`, so sessions are traced when the process has configured Logfire, and sent only when `LOGFIRE_TOKEN` is set.

## Model registry

`spawner/config/models.yaml` lists every model the harness may run, keyed by a `provider:model` id (`openrouter:…`, `bedrock:…`, `anthropic:…`), with its price (input, output, cache read, USD per million tokens), context window, max output and settings (`temperature`, `thinking`).

```python
resolved = resolve_model("openrouter:z-ai/glm-5.3-flash")
result = await run_session(model=resolved.model, price=resolved.price, ...)
```

- **Unknown id**: `ModelRegistryError` naming the registry file. Resolve every configured model at startup so this fails before any work starts; there is no zero-cost fallback.
- **OpenRouter** entries name one endpoint tag from `https://openrouter.ai/api/v1/models/<slug>/endpoints` (e.g. `wafer/mxfp4`). Every request sends `provider: {order: [<tag>], allow_fallbacks: false}`, so it fails if that endpoint is down instead of moving to another public provider or quantization (OpenRouter may still use your own BYOK/private endpoints). Prices are that endpoint's listing values; update them together. Needs `OPENROUTER_API_KEY`.
- **Bedrock** entries are keyed by the system inference profile (`us.anthropic.…`). If `inference_profile_arn_env` names a variable holding an application inference-profile ARN (prod: `ARENA_MODEL` / `ARENA_IMPL_MODEL`), requests use that ARN; otherwise the system profile. The ARN is not checked against the entry, so an ARN for a different model is billed at this entry's price. Needs `AWS_DEFAULT_REGION` and AWS credentials.
- **Anthropic** entries need `ANTHROPIC_API_KEY` when they are resolved.
- `arena models check [--provider openrouter]` sends a one-token prompt to each entry and prints which respond, which provider served them and the cost (a fraction of a cent). It exits non-zero if any fail.

## Tools

| Tool | Behaviour |
| --- | --- |
| `read_file(path, offset=1, limit=2000)` | Numbered lines (`cat -n` style) |
| `write_file(path, content)` | Creates parent directories, overwrites |
| `edit_file(path, old, new, replace_all=False)` | Exact replacement; fails when `old` is missing or matches more than once without `replace_all` |
| `bash(command, timeout_seconds=120)` | `bash -c` in `cwd` with the session env; stdout, `[stderr]` and `[exit code N]`; capped at 600 s; on timeout or cancellation the whole process group is killed (a timeout returns the output so far). Waits on every process holding its pipes, so background processes must redirect their output |

- Paths are resolved against `cwd` with symlinks followed, then must sit inside one of `allowed_dirs`. `bash` is not confined: it runs with the same trust as the CLI stages today.
- Output over 30,000 characters keeps the head and tail with a `[... N characters truncated ...]` note.
- A failure the model can act on is raised as `pydantic_ai.exceptions.ToolFailed`. pydantic-ai returns it to the model as a failed tool result (`ToolReturnPart.outcome == "failed"`), so the run continues. Never let `OSError`, `ValueError` (e.g. a NUL byte in a path) or other exceptions escape a tool; they abort the session.

## Adding a tool

1. Write an `async def` in `tools.py` taking `ctx: RunContext[ToolContext]` first, with typed arguments and a docstring with an `Args:` section (pydantic-ai builds the tool schema from both). Return a `str`; raise `ToolFailed` for errors. Confine any path argument with `confine_path`.
2. Add a `ToolName` member and the `TOOLS` entry.
3. Add tests to `spawner/tests/test_harness_tools.py` (use `call_tool`, which drives the tool through a scripted `FunctionModel`).
