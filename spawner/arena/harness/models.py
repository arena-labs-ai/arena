"""Model registry: turns a `provider:model` id into a pinned pydantic-ai model and its price.

The registry lives in `spawner/config/models.yaml`. A model missing from it is an error, so
every session runs on a known provider endpoint at a known price.
"""

import asyncio
import os
from dataclasses import dataclass
from enum import StrEnum
from functools import lru_cache
from pathlib import Path

import yaml
from botocore.exceptions import BotoCoreError
from pydantic import BaseModel, ConfigDict, model_validator
from pydantic_ai.direct import model_request
from pydantic_ai.exceptions import AgentRunError, UserError
from pydantic_ai.messages import ModelRequest
from pydantic_ai.models import Model
from pydantic_ai.models.bedrock import BedrockConverseModel, BedrockModelSettings
from pydantic_ai.models.openrouter import OpenRouterModel, OpenRouterModelSettings
from pydantic_ai.providers.openrouter import OpenRouterProvider
from pydantic_ai.settings import ModelSettings, ThinkingLevel

from .runner import ModelPrice

REGISTRY_PATH = Path(__file__).resolve().parents[2] / "config" / "models.yaml"
BEDROCK_ARN_PREFIX = "arn:aws:bedrock:"


class ModelProvider(StrEnum):
    OPENROUTER = "openrouter"
    BEDROCK = "bedrock"
    ANTHROPIC = "anthropic"


class ModelRegistryError(Exception):
    pass


class RegistrySettings(BaseModel):
    model_config = ConfigDict(extra="forbid")

    temperature: float | None = None
    thinking: ThinkingLevel | None = None


class RegistryEntry(BaseModel):
    """One model. `endpoint` is the OpenRouter endpoint tag (e.g. `wafer/mxfp4`)."""

    model_config = ConfigDict(extra="forbid")

    endpoint: str | None = None
    inference_profile_arn_env: str | None = None
    price: ModelPrice
    context_window: int
    max_output: int
    text_only: bool = False
    settings: RegistrySettings = RegistrySettings()


class ModelRegistry(BaseModel):
    model_config = ConfigDict(extra="forbid")

    models: dict[str, RegistryEntry]

    @model_validator(mode="after")
    def _check_provider_fields(self) -> "ModelRegistry":
        for model_id, entry in self.models.items():
            provider, _ = _split_model_id(model_id)
            if (provider is ModelProvider.OPENROUTER) != (entry.endpoint is not None):
                raise ValueError(f"{model_id}: `endpoint` is required for openrouter models only")
            if entry.inference_profile_arn_env is not None and provider is not ModelProvider.BEDROCK:
                raise ValueError(f"{model_id}: `inference_profile_arn_env` is for bedrock models only")
        return self


@dataclass(frozen=True)
class ResolvedModel:
    model_id: str
    model: Model
    price: ModelPrice
    entry: RegistryEntry


class EndpointCheck(BaseModel):
    model_id: str
    endpoint: str
    responded: bool
    served_by: str | None = None
    cost_usd: float = 0.0
    error: str | None = None


def load_registry(path: Path = REGISTRY_PATH) -> ModelRegistry:
    return ModelRegistry.model_validate(yaml.safe_load(path.read_text(encoding="utf-8")))


@lru_cache(maxsize=1)
def model_registry() -> ModelRegistry:
    return load_registry()


def resolve_model(
    model_id: str, *, openrouter_provider: OpenRouterProvider | None = None
) -> ResolvedModel:
    """Build the pinned model for `model_id`. Raises `ModelRegistryError` when it is not registered."""
    entry = model_registry().models.get(model_id)
    if entry is None:
        raise ModelRegistryError(
            f"Model {model_id!r} is not in the model registry {REGISTRY_PATH}. "
            "Add it there with its pinned endpoint and prices."
        )
    provider, name = _split_model_id(model_id)
    model: Model
    if entry.endpoint is not None:
        model = _openrouter_model(name, entry.endpoint, entry, openrouter_provider)
    elif provider is ModelProvider.BEDROCK:
        model = _bedrock_model(name, entry)
    else:
        model = _anthropic_model(name, entry)
    return ResolvedModel(model_id=model_id, model=model, price=entry.price, entry=entry)


async def check_endpoints(model_ids: list[str]) -> list[EndpointCheck]:
    """Send a one-token prompt to each model, concurrently, and report which respond."""
    return list(await asyncio.gather(*(_check_endpoint(model_id) for model_id in model_ids)))


async def _check_endpoint(model_id: str) -> EndpointCheck:
    endpoint = model_id
    try:
        resolved = resolve_model(model_id)
        endpoint = resolved.entry.endpoint or model_id
        response = await model_request(
            resolved.model,
            [ModelRequest.user_text_prompt("Hi")],
            model_settings=ModelSettings(max_tokens=1),
        )
    except (ModelRegistryError, UserError, AgentRunError, BotoCoreError) as exc:
        return EndpointCheck(model_id=model_id, endpoint=endpoint, responded=False, error=str(exc))
    served_by = response.provider_details.get("downstream_provider") if response.provider_details else None
    return EndpointCheck(
        model_id=model_id,
        endpoint=endpoint,
        responded=True,
        served_by=str(served_by) if served_by is not None else response.provider_name,
        cost_usd=resolved.price.cost_usd(response.usage),
    )


def _split_model_id(model_id: str) -> tuple[ModelProvider, str]:
    provider, separator, name = model_id.partition(":")
    if not separator or not name or provider not in ModelProvider:
        known = ", ".join(provider.value for provider in ModelProvider)
        raise ValueError(f"{model_id!r} is not a `provider:model` id with provider one of: {known}")
    return ModelProvider(provider), name


def _common_settings(entry: RegistryEntry) -> ModelSettings:
    settings = ModelSettings()
    if entry.settings.temperature is not None:
        settings["temperature"] = entry.settings.temperature
    if entry.settings.thinking is not None:
        settings["thinking"] = entry.settings.thinking
    return settings


def _openrouter_model(
    name: str, endpoint: str, entry: RegistryEntry, provider: OpenRouterProvider | None
) -> OpenRouterModel:
    settings = OpenRouterModelSettings(
        **_common_settings(entry),
        openrouter_provider={"order": [endpoint], "allow_fallbacks": False},
    )
    return OpenRouterModel(name, provider=provider or OpenRouterProvider(), settings=settings)


def _bedrock_model(name: str, entry: RegistryEntry) -> BedrockConverseModel:
    settings = BedrockModelSettings(**_common_settings(entry))
    if entry.inference_profile_arn_env is not None:
        arn = os.environ.get(entry.inference_profile_arn_env, "")
        if arn.startswith(BEDROCK_ARN_PREFIX):
            settings["bedrock_inference_profile"] = arn
    return BedrockConverseModel(name, settings=settings)


def _anthropic_model(name: str, entry: RegistryEntry) -> Model:
    # Lazy: the `anthropic` SDK is not installed with the spawner's current extras.
    try:
        from pydantic_ai.models.anthropic import AnthropicModel
    except ImportError as exc:
        raise ModelRegistryError(
            f"anthropic:{name} needs the `anthropic` package (pydantic-ai-slim[anthropic]), "
            "which is not installed."
        ) from exc
    return AnthropicModel(name, settings=_common_settings(entry))

