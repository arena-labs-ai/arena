# ARENA Code Review Rules

The reviewer agent enforces these. **Blocking** must be fixed before merge; **nits** are flagged but don't block.

## Blocking

### Type safety
- No `as <Type>` casts (the only acceptable use is narrowing after a proper type guard).
- No `any` in signatures, returns, or annotations.
- No `!` to silence undefined errors. Tighten the type or guard properly.

### Error handling
- No bare `catch (e) {}` or `catch { … }`.
- No catching `Error` / `unknown` to swallow. Catch a specific named class or let it propagate.
- Log at error level before rethrow.

### Defensive code
- No null/undefined checks for cases the type system says can't happen.
- No try/catch around operations that can't fail.

### Abstractions
- No helpers, base classes, or generic utilities introduced for a single caller. Inline first; extract on the second concrete use.
- No interfaces with one implementation unless the second impl ships in the same PR.

### Single source of truth (ARENA-specific — highest-signal)
The capability tree (`spawner/capabilities/**`) and lab sizing (`spawner/config/lab.yaml`) are the **only** source of truth; the API serves them at `GET /api/v1/catalog` and the web builds from that. Plan/role limits live **only** in `platform/api/src/role-policy.ts`.
- No capability lists, level lists, size bands, representatives, or user-facing capability/tier text **hardcoded in TS** when it can be derived from the catalog / YAML. Derive it (see `dbIncompatibleExploits` / `authRequiringExploitIds` as the pattern), don't restate it.
- No fixture that duplicates catalog data by hand — load/generate it from the YAML tree.
- No plan cap (difficulty, lab count, routes level) defined outside `role-policy.ts`. The web imports it via the contract; it never redefines its own copy.
- A per-category constant computed by hand where one generic rule over the catalog would do → flag it.

### Constants & config
- No repeated string/number literals for a closed set — use an `enum`/`const` map (esp. size tiers, level names, tier keys).
- Names that describe a concept must match the product vocabulary (e.g. a coverage preset is not a "tier" if the product calls it a coverage preset).

### Client ↔ server contract (ARENA-specific)
Every client path that builds a `BenchmarkSpec` (radar roll, shuffle, clamp, restore, refine hand-off) must only ever produce a spec the server validator accepts. A UI state that enables Generate but 403s / 422s server-side is **blocking**.
- Cross-check each spec-building path against the server rules: plan caps (`role-policy`), catalog `available`/`requiresAuth`, `axisRules`, db constraints.
- A gate that reads one representation (e.g. the radar overlay) while submit builds from another (e.g. size-derived) is a drift bug — flag it.

### React
- No `useMemo` / `useCallback` / `React.memo` without a measured render problem or a stable-identity contract.
- No `useEffect` for state that's derivable from props/state/route params.
- All visible text uses `<Typography>`. All card surfaces use `<Card>` compounds (see `ui_components.md`).

### Naming
- No generic names: `data`, `result`, `handle`, `process`, `temp`, `foo`, `obj`, `item`.
- Function verbs match side effects (`startX`, `enqueueX`, `persistX`).
- No abbreviations that aren't already terms of art (`ctx`, `req`, `res`, `db` are fine; `usrMgr` is not).
- The reviewer has final word on naming. PRs can be bounced on names alone.

### Comments
Default to **no comments**; delete on sight. A comment survives only if removing it would make a competent reader *misunderstand* the code — not merely read it slower. Bias hard to deletion.
- No comments that narrate *what* the code does, restate it, or reference the edit/PR/session.
- Keep only a short (one-line) non-obvious *why*: a workaround (link it), a hidden constraint, a surprising invariant. If you're arguing a comment "earns its place," it usually doesn't — extract a well-named function instead.
- No leftover `TODO` / `FIXME` without a tracking ticket reference. No commented-out code.

### Files & functions
- Public API up top, internals below, related code grouped. No junk-drawer files.
- File >300 lines → propose a split unless it's a list of routes / schemas.
- Function >50 lines → propose a split unless it's an obvious sequential pipeline.

### Tests
- Don't mock the function under test.
- UI changes need a Playwright spec (or update an existing one).
- Backend persistence changes need a unit/integration test that hits a real DB layer.
- Test files live in the package's test folder, not next to source.

### Hygiene
- No `console.log` in committed code (use the project logger).
- No unused imports / exports / variables.
- No `.only` / `.skip` / `xdescribe` in test files.

## Nits (flag, don't block)

- Missed `Promise.all` for independent awaits
- Style inconsistent with neighboring code
- Slightly verbose names where shorter would read better
- Could use a Tailwind shorthand (`p-1` over `pt-1 pr-1 pb-1 pl-1`)

## Reviewer report format

```
## Blocking
- path/to/file.ts:42 — <one-line issue> — <one-line fix>

## Nits
- path/to/file.ts:120 — <issue>

## LGTM
<one short note on what's good, or "no notes">
```

If nothing is blocking, say so directly. Don't manufacture issues.
