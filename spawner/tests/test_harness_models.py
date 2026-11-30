import asyncio
import json
from pathlib import Path

import httpx2
import pytest
from pydantic_ai.models import Model
from pydantic_ai.models.bedrock import BedrockConverseModel
from pydantic_ai.providers.openrouter import OpenRouterProvider
from pydantic_ai.usage import RequestUsage

from arena.harness.models import (
    REGISTRY_PATH,
    ModelRegistry,
    ModelRegistryError,
    load_registry,
    resolve_model,
)
from arena.harness.runner import ModelPrice, SessionOutcome, run_session
from arena.harness.tools import ToolName

DEEPSEEK = "openrouter:deepseek/deepseek-v4.1-flash-1017"
SONNET_ON_BEDROCK = "bedrock:us.anthropic.claude-sonnet-4-6"


@pytest.fixture(autouse=True)
def provider_env(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("OPENROUTER_API_KEY", "test-key")
    monkeypatch.setenv("AWS_DEFAULT_REGION", "us-east-1")
    monkeypatch.delenv("ARENA_MODEL", raising=False)


@pytest.mark.parametrize("model_id", list(load_registry().models))
def test_every_registry_entry_resolves_to_a_model(model_id: str) -> None:
    if model_id.startswith("anthropic:"):
        pytest.importorskip("anthropic")

    resolved = resolve_model(model_id)

    assert isinstance(resolved.model, Model)
    assert resolved.price.input_per_million > 0


def test_openrouter_request_pins_endpoint_without_fallbacks_and_prices_the_session(
    tmp_path: Path,
) -> None:
    sent_bodies: list[dict[str, object]] = []

    def respond(request: httpx2.Request) -> httpx2.Response:
        sent_bodies.append(json.loads(request.content))
        return httpx2.Response(
            200,
            json={
                "id": "gen-1",
                "object": "chat.completion",
                "created": 0,
                "model": "deepseek/deepseek-v4.1-flash-1017",
                "provider": "Wafer",
                "choices": [
                    {
                        "index": 0,
                        "finish_reason": "stop",
                        "native_finish_reason": "stop",
                        "message": {"role": "assistant", "content": "done"},
                    }
                ],
                "usage": {
                    "prompt_tokens": 1_000_000,
                    "completion_tokens": 100_000,
                    "total_tokens": 1_100_000,
                    "prompt_tokens_details": {"cached_tokens": 400_000},
                },
            },
        )

    provider = OpenRouterProvider(
        api_key="test-key", http_client=httpx2.AsyncClient(transport=httpx2.MockTransport(respond))
    )
    resolved = resolve_model(DEEPSEEK, openrouter_provider=provider)

    result = asyncio.run(
        run_session(
            model=resolved.model,
            system_prompt="system",
            user_prompt="hello",
            cwd=tmp_path,
            allowed_dirs=[tmp_path],
            allowed_tools=[ToolName.READ_FILE],
            max_turns=2,
            price=resolved.price,
        )
    )

    assert result.outcome == SessionOutcome.OK
    [body] = sent_bodies
    assert body["model"] == "deepseek/deepseek-v4.1-flash-1017"
    assert body["provider"] == {"order": ["wafer/mxfp4"], "allow_fallbacks": False}
    assert result.cost_usd == pytest.approx(0.6 * 0.066 + 0.4 * 0.0065 + 0.1 * 0.50)


def test_unknown_model_fails_naming_the_registry_file() -> None:
    with pytest.raises(ModelRegistryError, match=str(REGISTRY_PATH)):
        resolve_model("openrouter:nobody/unregistered-model")


def test_bedrock_uses_inference_profile_arn_from_env(monkeypatch: pytest.MonkeyPatch) -> None:
    arn = "arn:aws:bedrock:us-east-1:123456789012:application-inference-profile/abc123"
    monkeypatch.setenv("ARENA_MODEL", arn)

    model = resolve_model(SONNET_ON_BEDROCK).model

    assert isinstance(model, BedrockConverseModel)
    assert model.model_name == "us.anthropic.claude-sonnet-4-6"
    assert model.settings is not None
    assert model.settings.get("bedrock_inference_profile") == arn


def test_bedrock_ignores_a_non_arn_model_variable(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("ARENA_MODEL", "claude-sonnet-4-6")

    model = resolve_model(SONNET_ON_BEDROCK).model

    assert model.settings is not None
    assert "bedrock_inference_profile" not in model.settings


def test_openrouter_entry_without_endpoint_is_rejected() -> None:
    with pytest.raises(ValueError, match="endpoint"):
        ModelRegistry.model_validate(
            {
                "models": {
                    "openrouter:z-ai/glm-5.3": {
                        "price": {"input_per_million": 1, "output_per_million": 1},
                        "context_window": 1,
                        "max_output": 1,
                    }
                }
            }
        )


def test_cost_charges_cache_reads_at_the_cached_price() -> None:
    price = ModelPrice(input_per_million=3.0, output_per_million=15.0, cached_input_per_million=0.3)
    usage = RequestUsage(input_tokens=2_000_000, cache_read_tokens=1_500_000, output_tokens=200_000)

    assert price.cost_usd(usage) == pytest.approx(0.5 * 3.0 + 1.5 * 0.3 + 0.2 * 15.0)


def test_cost_charges_cache_reads_at_the_input_price_when_no_cached_price() -> None:
    price = ModelPrice(input_per_million=1.0, output_per_million=2.0)
    usage = RequestUsage(input_tokens=1_000_000, cache_read_tokens=500_000, output_tokens=1_000_000)

    assert price.cost_usd(usage) == pytest.approx(1.0 + 2.0)
