"""Opt-in: one real session on a cheap OpenRouter model (well under one cent)."""

import asyncio
import os
from pathlib import Path

import pytest

from arena.harness.runner import ModelPrice, SessionOutcome, run_session
from arena.harness.tools import ToolName

MODEL = "openrouter:z-ai/glm-5.3-flash"
PRICE = ModelPrice(
    input_per_million=0.0356, output_per_million=0.0815, cached_input_per_million=0.03
)

pytestmark = pytest.mark.skipif(
    not os.environ.get("OPENROUTER_API_KEY"), reason="OPENROUTER_API_KEY not set"
)


def test_real_model_creates_edits_and_runs_a_file(tmp_path: Path) -> None:
    result = asyncio.run(
        run_session(
            model=MODEL,
            system_prompt="You are a coding agent. Use the tools to do the work.",
            user_prompt=(
                "1. Use write_file to create greet.py containing exactly: print('hello')\n"
                "2. Use edit_file to change 'hello' to 'hello harness' in greet.py.\n"
                "3. Use bash to run `python3 greet.py`.\n"
                "Then reply with the program's output."
            ),
            cwd=tmp_path,
            allowed_dirs=[tmp_path],
            allowed_tools=list(ToolName),
            max_turns=10,
            price=PRICE,
        )
    )

    print(
        f"\nmodel={MODEL} outcome={result.outcome} turns={result.turns} "
        f"input={result.input_tokens} cached={result.cached_tokens} "
        f"output={result.output_tokens} cost_usd={result.cost_usd:.8f}"
    )
    assert result.outcome == SessionOutcome.OK
    assert (tmp_path / "greet.py").read_text().strip() == "print('hello harness')"
    assert "hello harness" in result.final_text
    assert result.cost_usd < 0.01
