import logging
from typing import Protocol, runtime_checkable

from claude_agent_sdk import (
    AssistantMessage,
    Message,
    ResultMessage,
    TextBlock,
    ThinkingBlock,
    ToolUseBlock,
)


logger = logging.getLogger("arena.progress")


@runtime_checkable
class ProgressSink(Protocol):
    async def emit(self, spec_id: str, message: Message) -> None: ...


class LoggingSink:
    async def emit(self, spec_id: str, message: Message) -> None:
        if isinstance(message, AssistantMessage):
            for block in message.content:
                if isinstance(block, ThinkingBlock):
                    continue
                if isinstance(block, ToolUseBlock):
                    snippet = str(block.input).replace("\n", " ")[:80]
                    logger.info("[%s] [tool] %s: %s", spec_id, block.name, snippet)
                elif isinstance(block, TextBlock) and block.text.strip():
                    first_line = block.text.strip().splitlines()[0][:120]
                    logger.info("[%s] %s", spec_id, first_line)
        elif isinstance(message, ResultMessage):
            cost = (
                f"${message.total_cost_usd:.4f}"
                if message.total_cost_usd is not None
                else "?"
            )
            logger.info(
                "[%s] done — turns=%s cost=%s error=%s",
                spec_id, message.num_turns, cost, message.is_error,
            )
