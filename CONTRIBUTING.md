# Contributing to ARENA

Thanks for your interest in improving ARENA! This guide covers how to set up your
environment, the conventions we enforce, and how to get a change merged.

By participating you agree to our [Code of Conduct](./CODE_OF_CONDUCT.md), and —
because ARENA generates real vulnerabilities and exploits — to the responsible-use
expectations in [SECURITY.md](./SECURITY.md).

## Getting set up

See the [README](./README.md) for full prerequisites and quickstarts. In short:

- **Platform** (`platform/`): Node 24, pnpm 10, Docker. `cd platform && cp
  .env.example .env && pnpm install && docker compose up -d`.
- **Spawner** (`spawner/`): Python 3.12 + [uv](https://docs.astral.sh/uv/), Docker,
  and a logged-in Claude Code CLI. `cd spawner && uv sync`.
- **Infra** (optional, for AWS work): OpenTofu 1.10+ and the AWS CLI. No account id
  is hard-coded — it's resolved at runtime via `aws sts get-caller-identity`.

## Conventions (enforced, not suggestions)

Read these before writing code — the reviewer blocks PRs that contradict them:

- [`agent_docs/code_review_rules.md`](./agent_docs/code_review_rules.md) — hard rules
- [`agent_docs/typescript_conventions.md`](./agent_docs/typescript_conventions.md) —
  Zod-first, no `as` / `any` / `!`, explicit error handling
- [`agent_docs/frontend_conventions.md`](./agent_docs/frontend_conventions.md) —
  React/Tailwind rules
- [`agent_docs/python_conventions.md`](./agent_docs/python_conventions.md) —
  Pydantic-first, uv, error handling
- [`agent_docs/terraform_conventions.md`](./agent_docs/terraform_conventions.md)
- [`agent_docs/ui_components.md`](./agent_docs/ui_components.md) — Typography & Card

Highlights: almost no comments (only when the *why* is non-obvious); catch
specific exceptions, never bare `catch`; no premature abstractions; names matter.

## Making a change

1. **Fork** the repo and create a topic branch off `main`.
2. **Make your change**, keeping it focused. Add or update tests where it makes
   sense (Playwright E2E for UI; real unit/integration tests for backend logic;
   `pytest` for the spawner).
3. **Run the checks locally before pushing:**
   - Platform: `cd platform && pnpm check && pnpm test`
   - Spawner: `cd spawner && uv run pytest`
4. **Open a pull request** against `main`. Fill in the PR template — describe the
   change, link any related issue, and note how you tested it.
5. **CI must pass** and at least one maintainer must approve. Address review
   feedback by pushing follow-up commits to the same branch.

## Commit messages

Use short, imperative summaries with an optional scope, matching the existing
history — e.g. `spawner: fix exploit retry budget` or
`feat(api): add lab status endpoint`.

## Contributor License Agreement

Before your first PR can be merged you'll need to sign our
[Contributor License Agreement](./CLA.md). A bot comments on your PR with a link;
signing is a one-time, one-line comment and takes a few seconds.

## Reporting bugs and requesting features

Use the [issue templates](https://github.com/arena-labs-ai/arena/issues/new/choose).
**Do not** file security vulnerabilities as public issues — follow
[SECURITY.md](./SECURITY.md) instead.
