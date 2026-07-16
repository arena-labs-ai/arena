# TypeScript Conventions

Universal patterns for TypeScript code in this repo.

## Type System Philosophy

**Zod-first**: all data crossing a boundary (HTTP, DB, IPC, service-to-service) uses a Zod schema with the inferred type.

| Use             | When                                        |
| --------------- | ------------------------------------------- |
| **Zod schemas** | Data crossing boundaries                    |
| **type**        | Internal helpers, unions, inferred types    |
| **interface**   | Rare — only for extending third-party types |
| **enum**        | Status values needing reverse lookup        |

**Enum references over string literals.** Use `Schema.enum.value`, not `'value' as const`.

**No `as` casts to silence errors.** `as SomeType[]` masks missing fields and causes runtime Zod failures. If the type doesn't match, fix the data — don't cast. The only acceptable use of `as` is narrowing after a proper type guard.

### Boundary schema alignment

- One canonical schema/type path per boundary so runtime validation and compile-time inference stay aligned.
- When adding or renaming an enum/discriminator value, update boundary parsing and schema registration in the same change.
- Encode cross-field invariants in schemas (`refine`, discriminated unions), not in scattered runtime checks.
- If a field is made optional for compatibility, ship the migration path in the same change.

### Schema shape & optionality

- Don't make required booleans, IDs, or payloads optional just to satisfy a single intermediate caller — fix the caller or model the loading state separately.
- Prefer explicit `null` or discriminated unions for real absence; avoid `undefined` when the contract always returns a value.
- Use `.nullish()` when a boundary may receive either `null` or `undefined`. Use `.optional()` only when `null` is invalid and rejected before parse.
- For create DTOs with defaults, distinguish `z.input<typeof Schema>` (callers may omit defaulted fields) from `z.infer<typeof Schema>` (parsed output includes them). Keep shared defaults next to the schema.
- Use exhaustive `Record<Enum, Value>` maps when every enum member must be handled. Avoid `Partial<Record<...>>` for required domain coverage.

### Boundary type reuse

One canonical schema per payload — runtime validation and compile-time inference stay aligned.

- Parse external responses with the boundary Zod schema instead of casting with `as`.
- Reuse the exported contract schemas (`@arena/api/contract`); don't redefine the same payload as a local Zod schema in the web app.
- Derive DTOs from entity schemas with `.pick()`, `.omit()`, `.extend()`, or `.partial()` when they describe the same domain object.
- When a type expression is reused (`Foo["bar"]`, mapped unions), extract a named alias before broad use.

## Code Organization

| Pattern      | Use when                                |
| ------------ | --------------------------------------- |
| **Class**    | DI, stateful services, multiple methods |
| **Function** | Pure, stateless, single responsibility  |

### Naming & function intent

- Match verbs to side effects (`start*`, `enqueue*`, `persist*`); avoid neutral names for mutating logic.
- Include the domain noun when a short term is overloaded (`issueClaim`, not `claim`).
- Name lifecycle methods by the phase they perform (`initUpload`, `completeUpload`, `abortUpload`), not by the surrounding service.
- Split multi-purpose helpers (parse + transform + redact) into focused functions.
- Rename public symbols and their callers in the same change when semantics change.
- Remove stale explanatory comments once clear names make them unnecessary.

**File size**: when a file exceeds ~300 lines, consider splitting it. Keep business logic out of model/schema files.

**File boundaries**: avoid one-line wrapper or barrel files unless they define a stable public package boundary or break a dependency cycle. Export directly from the owning module otherwise.

**Imports**: use top-level imports.

## Error Handling

Direct throwing with descriptive messages. No `Result`/`Either` types.

- Catch **specific** error types, not broad `Error` or `unknown`.
- Log at error level before re-throwing or returning errors.
- Don't swallow errors silently.

## Async Patterns

- `Promise.all()` for independent operations.
- `await` for dependent operations.
- Don't fire-and-forget without handling rejections.

## Type Guards & Narrowing

- Predicate functions over inline `in` checks for reused narrowing.
- Discriminated unions over manual `if (x.type === ...)` ladders.
- Reserve runtime narrowing for real boundaries (JSON, untyped APIs, parsed strings). Don't take `unknown` and narrow it inside the function when the caller already has the type.

## Testing

Before writing or accepting a test, ask:

1. **Does it test actual behavior or just mocks?** If you mock the function under test, you're testing the mock. Mock external dependencies only.
2. **Does it test behavior or implementation?** Avoid spies that assert specific internal calls. Test observable outcomes — e.g. that the API returns the right response when capacity is full, not that an internal method was skipped.
3. **Is the test necessary?** Don't test trivially obvious code just for coverage. Each test should justify its CI time.

## Code Style

ESLint + Prettier are configured per project. Follow existing patterns in the codebase rather than re-litigating style.
