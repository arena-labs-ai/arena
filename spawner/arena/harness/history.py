"""Save and load a session's message history as JSON."""

from pathlib import Path

from pydantic_ai.messages import ModelMessage, ModelMessagesTypeAdapter


def save_history(path: Path, messages: list[ModelMessage]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(ModelMessagesTypeAdapter.dump_json(messages, indent=2))


def load_history(path: Path) -> list[ModelMessage]:
    return ModelMessagesTypeAdapter.validate_json(path.read_bytes())
