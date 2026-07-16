# Frontend Conventions

UI patterns for the React frontend.

## TypeScript

- **Prefer exhaustive enum maps.** Use `Record<MyEnum, number>` over manual ordered arrays — adding a new enum member fails compilation until handled.
- **Avoid `Pick` for component props when an existing prop type already fits.** If a caller already has a stable broader props object, pass it through and destructure what the child uses, instead of inventing a narrower `Pick<...>` alias.

## Tailwind CSS

- **Prefer Tailwind classes over inline styles.** `invisible`, not `style={{ visibility: 'hidden' }}`.
- **Use standard Tailwind values.** `shadow-2xl` over arbitrary `shadow-[0px_4px_48px_...]`.

## Theming & dark mode

Dark mode is automatic — you never write a `dark:` variant. It works because every
colour resolves through a semantic `bench-*` token defined once in `styles/app.css`;
the dark theme just re-points those tokens. Build a new page from the tokens (or the
shared `Typography` / `Card` / `Text` / `CtaButton` primitives) and it themes itself.

- **Never hardcode a raw colour.** No `white`, `black`, `stone-*`, `slate-*`, `emerald-*`,
  hex literals, or `fill="white"`. Pick the semantic token that matches the role:
  `bench-surface` (page), `bench-card` (elevated surface), `bench-ink` / `-ink-soft` /
  `-ink-muted` (text), `bench-accent` + `bench-on-accent` (accent fill + its text),
  `bench-border` / `bench-card-border` (lines), `bench-muted-bg` (subtle fill),
  `bench-code-bg` (always-dark code block), `bench-shadow` (offset shadow),
  `bench-ok|pending|danger-fg/-bg` (status). Add a new token (light + dark) before
  reaching for a raw colour.
- **`bench-ink` is foreground, not "a dark colour."** It flips to near-white in dark
  mode. For an always-dark surface use `bench-code-bg`; for an inverted button use the
  `solidDark` / `primary` variants (which use `bench-solid-bg`/`-fg`).
- **The toggle and OS detection are already wired** (`lib/theme.ts`, `ThemeToggle`,
  the pre-paint script in `index.html`). No page needs to touch them.

## React Components

- **Extract repeated JSX.** If the same markup appears in multiple places, hoist it to a variable or a small component.
- **No unnecessary wrapper divs.** Don't nest `<div>` in `<div>` without purpose.
- **No speculative memoization.** Don't wrap callbacks or derived values in `useCallback` / `useMemo` unless there's a measured render problem or a stable-identity contract.
- **Keep comments minimal.** Code should read; avoid verbose AI-style narration.
- **`const` over `let`.** Define inline, often via ternaries, instead of declare-then-assign.
- **Exported lambdas over function declarations.** `export const Foo = () => {}`, not `export function Foo() {}`.
- **Avoid `useEffect`.** Prefer declarative state. Reach for effects only for true side effects (DOM measurement, subscriptions, integrations).
- **Don't use `!` to silence `undefined` errors.** Tighten types so nullability can be assumed in scope.
- **No state duplication.** Don't add `useState` for values derivable from existing state, refs, or route params. Compute inline or `useMemo`.
- **Use TanStack Router params.** `useParams()` / `useSearch()`, not prop-drilling through component trees.
- **Verify compatibility when refactoring.** Confirm existing functionality (panel resize, detail views, etc.) is preserved before / after.

## UI Composition

- Prefer shared design-system components (`Button`, `Typography`, `Card`, slots) before adding local style overrides.
- Use Tailwind shorthands (`p-1`, `rounded-b`) when they express the same layout as separate directional classes.
- Split large route components into named panels or sections when they have distinct behavior.
- Keep animation enter and exit symmetric; avoid one-frame disappear states unless the interaction is intentionally instant.
