# Prompt Engineering Conventions

Guidelines for writing LLM prompts in the spawner pipeline (planner, feature
loop, sanity, scorer) and any agent tool. Prompts live in
`spawner/arena/prompts.py` and alongside the stages in `spawner/arena/spawn/`.

## Prompt Structure

- **Use XML tags** for sections: `<context>`, `<instructions>`, `<steps>`,
  `<output_format>`, `<examples>`. They give clear boundaries the model parses
  reliably — prefer them over markdown headers inside a prompt.
- **Put instructions before data.** Task description and rules at the top, then
  the context/data to process.
- **Don't duplicate the output schema in prose.** When you pass a Pydantic/Zod
  output model, its field descriptions are already visible to the model.
  Re-describe a field in the prompt body only if it's genuinely confusing.

## Instruction Placement & Prompt Size

- Put durable behavior rules in the system prompt; keep tool-specific constraints
  in the tool section.
- One canonical source per rule; don't repeat the same guidance across prompt
  fragments.
- Keep only examples that improve decisions; drop weak or contradictory ones.
- Prefer short focused instructions over long mixed-purpose paragraphs.

## Clarity & Precision

- **Say what to do, not just what not to do.** "Classify as one of: web_app, api,
  service" beats "don't misclassify."
- **Focus attention on confusing fields.** If two output fields are easy to
  conflate, add a brief note for those specific fields rather than restating all
  of them.
- **Imperative for actions, declarative for output shape** — don't mix the two in
  one sentence.
- **One instruction per sentence.** Break compound, multi-condition sentences
  apart.

## Tool & Field Contracts

- Name the exact input fields the agent must inspect, especially when data is
  nested or newly added.
- Prefer one structured Pydantic/Zod input model for tools with multiple
  parameters; the field descriptions carry the contract.
- Parse external tool/API responses with a schema before handing them back to the
  agent; malformed data should fail at the boundary with a specific error.
- Keep budgets, limits, and tool availability in one runtime/config source. A
  prompt may explain a limit but should not hard-code its numeric value.
- Mention a tool by name only when it's actually available in the current runtime.

## Security & Information Hygiene

- **Never expose internal names.** Keep internal tool/class/service names and
  architecture details out of prompts shown to challenge-facing models or that
  could surface in user-visible output.
- **Sanitize examples.** No real credentials, internal URLs, or PII in example
  data.

## Prompt Reuse

- **Extract shared fragments.** If several stages/agents share instructions,
  define the fragment once and reference it rather than copy-pasting.
- **Parameterize, don't fork.** If two prompts differ only in a few fields, use
  interpolation rather than maintaining two strings.

## Few-Shot Examples

- **Include 1–3 examples** for ambiguous classification or formatting — examples
  steer behavior more than prose.
- **Show edge cases**, especially common misclassifications.
- **Label clearly** with `<example>` tags and `<input>` / `<expected_output>`
  sub-tags.

## Model Selection & Parameters

- **Temperature 0** for deterministic tasks (classification, extraction); higher
  only for creative/generative work.
- **Use structured output** (tool_use / JSON mode) when you need a specific
  schema — don't rely on the model to emit valid JSON from a prose instruction.
