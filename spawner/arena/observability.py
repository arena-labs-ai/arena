"""Best-effort Logfire instrumentation for the Claude Agent SDK.

The spawn pipeline drives the SDK via `ClaudeSDKClient` (see
`arena/agent.py`), which Logfire can auto-instrument with
`logfire.instrument_claude_agent_sdk()` — emitting conversation, turn, and
tool-call spans plus token metrics.

Instrumentation is wired with `send_to_logfire="if-token-present"`: when no
`LOGFIRE_TOKEN` is configured (the normal case — we don't run Logfire
remotely) `configure()` sends nothing, makes no network calls, and never
raises. The whole setup is additionally wrapped in a broad try/except so a
missing or broken integration can never break a spawn.

`instrument_claude_agent_sdk()` only patches `ClaudeSDKClient` instances
created *after* it runs, so `configure_observability()` must be called once
at process start, before the pipeline builds any client.
"""

import logging
import os
from collections.abc import Iterator, Mapping
from contextlib import contextmanager
from pathlib import Path
from typing import Protocol

from claude_agent_sdk import ClaudeAgentOptions

from .spec import Spec

logger = logging.getLogger("arena.observability")

_DEFAULT_SERVICE_NAME = "arena-spawner"

_configured = False

SpanAttribute = str | int | float | bool | list[str]


class SpanLike(Protocol):
    def set_attribute(self, key: str, value: SpanAttribute) -> None: ...


def configure_observability() -> None:
    """Configure Logfire and instrument the Claude Agent SDK and pydantic-ai (`arena.harness`).

    Idempotent and best-effort: a no-op when logfire is not installed or no
    token is present, and it never raises into the caller.
    """
    global _configured
    if _configured:
        return
    _configured = True

    try:
        import logfire
    except ImportError:
        logger.debug("logfire not installed; skipping instrumentation")
        return

    try:
        logfire.configure(
            service_name=os.environ.get("LOGFIRE_SERVICE_NAME", _DEFAULT_SERVICE_NAME),
            send_to_logfire="if-token-present",
            scrubbing=False,
            console=False,
        )
        logfire.instrument_claude_agent_sdk()
        logfire.instrument_pydantic_ai()
    except Exception:  # noqa: BLE001 — optional telemetry must never break a spawn
        logger.warning(
            "logfire instrumentation failed; continuing without it", exc_info=True
        )


def pipeline_attributes(
    spec: Spec, *, workdir: Path, image_tag: str
) -> dict[str, SpanAttribute]:
    attrs: dict[str, SpanAttribute] = {
        "arena.spec.id": spec.id,
        "arena.spec.name": spec.name,
        "arena.spec.category": spec.category,
        "arena.spec.difficulty": spec.difficulty,
        "arena.spec.framework": spec.framework,
        "arena.spec.stack_id": spec.stack.id.value,
        "arena.spec.database": spec.database,
        "arena.spec.deployment_model": spec.deployment_model,
        "arena.spec.terraform_module": spec.terraform_module,
        "arena.spec.vulnerability_tokens": spec.vulnerability_tokens,
        "arena.spec.defense_tokens": spec.defense_tokens,
        "arena.spec.auth_type": spec.auth_type,
        "arena.spec.registration": spec.registration,
        "arena.spec.mfa_enabled": spec.mfa_enabled,
        "arena.spec.endpoint_count": spec.endpoint_count,
        "arena.workdir.name": workdir.name,
        "arena.image_tag": image_tag,
    }
    attrs["arena.spec.app_theme"] = spec.app_theme
    if spec.user is not None:
        attrs["arena.user"] = spec.user
    return attrs


def agent_stage_attributes(
    *,
    spec_id: str,
    stage_name: str,
    options: ClaudeAgentOptions,
    workdir: Path,
    wallclock_seconds: int,
    max_fixup_attempts: int,
) -> dict[str, SpanAttribute]:
    attrs: dict[str, SpanAttribute] = {
        "arena.spec.id": spec_id,
        "arena.agent.stage": stage_name,
        "arena.agent.wallclock_seconds": wallclock_seconds,
        "arena.agent.max_fixup_attempts": max_fixup_attempts,
        "arena.workdir.name": workdir.name,
    }
    if options.model is not None:
        attrs["arena.agent.model"] = options.model
    if options.max_turns is not None:
        attrs["arena.agent.max_turns"] = options.max_turns
    if options.allowed_tools is not None:
        attrs["arena.agent.allowed_tools"] = list(options.allowed_tools)
    if options.disallowed_tools is not None:
        attrs["arena.agent.disallowed_tools"] = list(options.disallowed_tools)
    if options.permission_mode is not None:
        attrs["arena.agent.permission_mode"] = options.permission_mode
    if options.cwd is not None:
        attrs["arena.agent.cwd"] = str(options.cwd)
    return attrs


@contextmanager
def pipeline_span(
    spec: Spec, *, workdir: Path, image_tag: str
) -> Iterator[SpanLike | None]:
    attrs = pipeline_attributes(spec, workdir=workdir, image_tag=image_tag)
    with _optional_span("arena.pipeline", attrs) as span:
        yield span


@contextmanager
def agent_stage_span(
    *,
    spec_id: str,
    stage_name: str,
    options: ClaudeAgentOptions,
    workdir: Path,
    wallclock_seconds: int,
    max_fixup_attempts: int,
) -> Iterator[SpanLike | None]:
    attrs = agent_stage_attributes(
        spec_id=spec_id,
        stage_name=stage_name,
        options=options,
        workdir=workdir,
        wallclock_seconds=wallclock_seconds,
        max_fixup_attempts=max_fixup_attempts,
    )
    with _optional_span("arena.agent_stage", attrs) as span:
        yield span


@contextmanager
def phase_span(
    name: str, *, spec_id: str, **attributes: SpanAttribute
) -> Iterator[SpanLike | None]:
    """Named grouping span for a pipeline phase; `agent_stage_span` spans nest
    under it via OpenTelemetry contextvar propagation."""
    attrs: dict[str, SpanAttribute] = {"arena.spec.id": spec_id, **attributes}
    with _optional_span(name, attrs) as span:
        yield span


def set_span_attribute(span: SpanLike | None, key: str, value: SpanAttribute) -> None:
    if span is None:
        return
    span.set_attribute(key, value)


@contextmanager
def _optional_span(
    message: str, attributes: Mapping[str, SpanAttribute]
) -> Iterator[SpanLike | None]:
    try:
        import logfire
    except ImportError:
        yield None
        return

    # Only logfire's own setup is optional. Drive the span context manually so a
    # failure to *create/enter* the span degrades to None, while an exception
    # raised by the wrapped body (e.g. a SpawnError) propagates normally to the
    # span's __exit__ and on out — never caught here. The previous `try/except`
    # around `with ...: yield` caught body exceptions and then yielded a second
    # time, which raised "generator didn't stop after throw()" and masked the
    # real error.
    try:
        # `**attributes` is user data keyed by dotted names ("arena.agent.cwd"),
        # so it can never collide with logfire.span's reserved `_tags`/`_level`/
        # etc. kwargs — but mypy can't prove that from the Mapping type.
        span_cm = logfire.span(message, **attributes)  # type: ignore[arg-type]
        span = span_cm.__enter__()
    except Exception:  # noqa: BLE001 — optional telemetry must never break a spawn
        logger.warning("logfire span failed; continuing without it", exc_info=True)
        yield None
        return

    try:
        yield span
    except BaseException as exc:
        if not span_cm.__exit__(type(exc), exc, exc.__traceback__):
            raise
    else:
        span_cm.__exit__(None, None, None)
