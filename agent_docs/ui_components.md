# UI Components

Typography and Card primitives are the load-bearing components of the design system. Everything visible should be built from them.

## Typography

**All visible text must be wrapped in a `<Typography>` component.** Never use raw `<span>`, `<p>`, `<div>`, or `<h1>`–`<h6>` for text content.

```tsx
import { Typography } from '~/components/ui/typography';
```

### Variants

| Variant              | Use case                                     | Renders as |
| -------------------- | -------------------------------------------- | ---------- |
| _(default)_          | Body text, descriptions, paragraphs          | `<p>`      |
| `textNormalEmphasis` | Bold body text, section headings             | `<p>`      |
| `textBigInfo`        | Page titles, hero text                       | `<h2>`     |
| `textButton`         | Button labels                                | `<span>`   |
| `textCaption`        | Secondary text, captions                     | `<p>`      |
| `textLabel`          | Labels, tags, badges, mono-spaced small text | `<span>`   |

### Rules

- **Don't pass `variant="textNormal"`** — it's the default and should be omitted.
- **Don't add font-size, font-weight, font-family, line-height, or tracking classes** (`text-sm`, `font-bold`, `font-mono`, `leading-tight`, `tracking-wide`) to Typography's `className`. The variant owns typographic styling. `className` is for colors, layout, spacing, animation only.
- For copyable text use `<CopyableTypography>`; for external links use `<LinkTypography>`.

## Cards

**All card-like surfaces must use the `Card` compound components.** Never use raw `<div>` with manual `rounded`, `shadow`, or background classes to fake a card.

```tsx
import { Card, CardTitle, CardContent, CardSide, CardStack, CardItem } from '~/components/ui/card';
```

### Components

| Component     | Purpose                                      | Notes                                                            |
| ------------- | -------------------------------------------- | ---------------------------------------------------------------- |
| `Card`        | Outer shell — gap, padding, shadow, bg       | Auto-detects `CardTitle` and `CardSide` children via `data-slot` |
| `CardTitle`   | Pinned title row above content               | Uses `Typography textNormalEmphasis`. Stays above scroll.        |
| `CardContent` | Main content area — inner rounding           | Add `overflow-y-auto` + `data-scroll` when content should scroll |
| `CardSide`    | Side panel (1/3 width) — triggers row layout | Width can be overridden via `className`                          |
| `CardStack`   | Vertical stack of `CardItem`s inside a card  | Fills available flex space                                       |
| `CardItem`    | Individual section inside a `CardStack`      | Auto-rounds first/last items to match card curvature             |

### Patterns

**Simple card:**

```tsx
<Card>
  <CardContent>…</CardContent>
</Card>
```

**Title card** — title is pinned, content scrolls:

```tsx
<Card className="min-h-0">
  <CardTitle>Section Name</CardTitle>
  <CardContent className="overflow-y-auto" data-scroll>
    …
  </CardContent>
</Card>
```

**Title card with "See all" action:**

```tsx
<Card className={cn('group', hasItems && 'cursor-pointer!')}>
  <CardTitle className="flex items-center justify-between">
    Section Name
    <Typography variant="textCaption" className="invisible flex items-center gap-1 text-sky-500 group-hover:visible">
      See all <MoveRight className="size-3" />
    </Typography>
  </CardTitle>
  <CardContent>…</CardContent>
</Card>
```

**Side layout:**

```tsx
<Card>
  <CardSide>…sidebar…</CardSide>
  <CardStack>
    <CardItem>…row 1…</CardItem>
    <CardItem>…row 2…</CardItem>
  </CardStack>
</Card>
```

### Rules

- **Don't hardcode card visual tokens** (`shadow-card`, `rounded-2.5xl`, background colors) outside of `card.tsx`. Use the components.
- **`cursor-pointer!`** — use the `!important` suffix when making a card clickable. Some libraries set inline `cursor: default` that overrides normal specificity.
- **`data-scroll`** — add to `CardContent` (not `Card`) when the route uses dock padding (`[&_[data-scroll]]:pb-28`).
- **`min-h-0`** — add to `Card` when it's inside a flex container and its `CardContent` needs to scroll, so the flex child can shrink below its content size.
- **`group` / `group-hover`** — add `group` to `Card` when child elements need hover effects (e.g. "See all" visibility).
