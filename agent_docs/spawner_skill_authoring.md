# Authoring spawner skills

How to add or edit the skills that the spawner's pipeline agents (planner, skeleton,
feature, supporting, usability, sanity) consume. Complements
[`spawner_architecture.md`](./spawner_architecture.md) — read that for the pipeline
shape; this doc is the skill plumbing.

## Plugin layout

- The skills are a **local Claude Code plugin** named `arena-spawner`.
- Manifest: `spawner/plugin/.claude-plugin/plugin.json` (`"name": "arena-spawner"`).
- Skills: `spawner/plugin/skills/<skill>/SKILL.md` (+ optional `references/`).
- Current skills: pipeline (`plan-vuln-app`, `scaffold-vuln-app`, `add-vuln-feature`,
  `add-supporting-feature`, `validate-feature`, `verify-feature-usability`,
  `verify-feature-exploit`, `verify-browser`, `sanity-check-vuln-app`), tech (`tech-react-express`,
  `tech-vue-fastapi`, `tech-vanilla-flask`, `tech-php`), design
  (`design-tailwind-shadcn`, `design-token-css`), theme (`theme-<preset>` ×9 +
  `theme-generic`), and `stock-images`.

## How skills load at runtime — NOT plaintext

Skills are loaded via the **Skill tool**, not embedded as prompt text. Each stage
builds its `ClaudeAgentOptions` in `spawner/arena/spawn/stage.py:stage_options()`
(~`stage.py:111-166`):

```python
ClaudeAgentOptions(
    cwd=str(run_root),
    setting_sources=[],                                   # no host/repo CLAUDE.md or .claude/ leakage
    plugins=[{"type": "local", "path": str(run_root / cfg.RUN_PLUGIN)}],
    skills=[f"{PLUGIN_NAME}:{skill}" for skill in stage_skills],  # PLUGIN_NAME = "arena-spawner" (stage.py:27)
    system_prompt={"type": "preset", "preset": "claude_code", "append": system_append},
    ...
)
```

- The plugin is the **run-root-local copy** (`cfg.RUN_PLUGIN`), not the repo path —
  the agent can't reach the spawner's own source.
- The SDK injects `Skill(arena-spawner:<skill>)` into `allowed_tools` automatically;
  callers must NOT list `Skill` themselves.
- This replaced an older approach that read each `SKILL.md` and pasted it into every
  stage prompt as plaintext — do not reintroduce that.

## Which skills attach to which stage

`stage_skill` is the stage's authoritative procedure; `extra_skills` are additional
plugin skills it may invoke. Verified wiring (`spawner/arena/spawn/`):

| Stage | `stage_skill` | `extra_skills` | Source |
| --- | --- | --- | --- |
| planner | `plan-vuln-app` | `theme_skills_for(spec)` | `planner.py:24-25` |
| skeleton | `scaffold-vuln-app` | `stock-images` + theme + stack | `skeleton.py:33-34` |
| feature (vuln) | `add-vuln-feature` | `validate-feature` + `stock-images` + theme + stack | `feature.py:64-69` |
| feature (supporting) | `add-supporting-feature` | `validate-feature` + `stock-images` + theme + stack | `supporting.py:54-59` |
| usability | `verify-feature-usability` | `verify-browser` | `usability.py` |
| exploit | `verify-feature-exploit` | `verify-browser` | `exploit_check.py` |
| sanity | `sanity-check-vuln-app` | `verify-browser` | `sanity.py:64-65` |

## Wiring a new skill in

The skill set is **data-driven** — adding a `SKILL.md` is not enough; it must be
surfaced for the relevant stage.

- **Tech / design skills** come from the resolved stack. Each `StackDef` carries
  `tech_skill` and `design_skill` (`spawner/arena/stacks.py:100-101`, values in the
  `STACKS` table `stacks.py:132-157`). `stack_skills_for(spec)`
  (`prompts.py:80`) returns them; bare API-only backends carry neither and get `[]`.
- **Theme skills** map from the `ThemePreset` enum (`spawner/arena/spec.py`). A preset
  spec gets its one `theme-<preset>` skill via `theme_skill_name`; a free-form spec
  gets `theme-generic` + every preset palette via `theme_skills_for`
  (`prompts.py:28-54`). Adding a new preset means adding both the enum value and a
  `theme-<preset>` skill dir.
- The **prompt instruction** that tells the agent *how* to use a tech/theme skill
  lives in `_stack_skill_instruction` / `_theme_skill_instruction` (`prompts.py:57-110`).

## Template `AGENT` markers

Stack tech skills instruct the agent to insert features at fixed markers the template
ships. A new stack template must reproduce these or the skill's instructions dangle:

- Frontend (HTML/Vue/PHP): `<!-- AGENT FEATURE NAV: ... -->` and
  `<!-- AGENT FEATURE SECTIONS: ... -->` (e.g. `templates/vanilla/index.html`,
  `templates/vue/src/App.vue`, `templates/php/src/auth.php`).
- Backend (Flask/FastAPI): `# --- AGENT: add tables below ---`,
  `# --- AGENT: seed users below ---`, `# --- AGENT: add routes below ---`
  (e.g. `templates/flask/app.py`, `templates/fastapi/main.py`).

## Conventions

- **One skill referencing another**: state it textually in the SKILL.md body
  (`invoke the arena-spawner:<skill> skill`) AND list that skill in the stage's
  `extra_skills`. Both are required — text alone won't enable the tool. Examples:
  `add-vuln-feature` → `validate-feature`; `verify-feature-usability` /
  `sanity-check-vuln-app` → `verify-browser`.
- **Keep procedure in the skill, constraints in the system append**: each stage has a
  `_<STAGE>_SYSTEM_APPEND` (in `prompts.py`) for hard constraints ("do NOT run
  Docker", "add exactly ONE feature"); the step-by-step how-to belongs in the SKILL.md.
- **Session resume**: a feature retry continues the prior session
  (`stage_options(resume=<id>)`, used in `feature.py` / `supporting.py`) so the agent
  keeps the context of what it already built rather than starting cold.
- For editing the skills themselves, the `skill-creator` / `writing-skills` skills
  apply.
