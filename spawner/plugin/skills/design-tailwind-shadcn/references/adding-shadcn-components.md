# Adding more shadcn/ui components (React, by hand)

The React template **vendors** a broad set under `src/components/ui/`:
`button`, `card`, `input` (+ `Label`), `badge`, `table`, `alert`, `select`,
`textarea`, `separator`, `skeleton`, `avatar`, `tabs`, `dialog`. **Import these
directly — don't recreate them.** All follow the same pattern, shown below, so
you can add any *others* (checkbox, switch, dropdown-menu, tooltip, accordion, …)
by hand in the same style.

**You cannot run `npx shadcn add`** — the build only has `npm install` (no
network at build time). So add components **by hand** in the vendored style. The
deps you need are already installed: `class-variance-authority`, `clsx`,
`tailwind-merge` (via `cn`), and `lucide-react` for icons.

## The pattern

1. New file `src/components/ui/<name>.jsx`.
2. Import the helper: `import { cn } from "../../lib/utils.js";`
3. Plain wrapper → use `cn("<token classes>", className)`.
4. Multiple visual variants → use `cva(base, { variants, defaultVariants })`
   (see `button.jsx` / `badge.jsx`), then `cn(variants({ ... }), className)`.
5. Style **only** with token-backed classes (`bg-card`, `text-muted-foreground`,
   `border`, `ring-ring`, `rounded-md`/`rounded-lg`). Never hardcode hex — that
   way the component re-skins with the `:root` token block like everything else.
6. Keep `...props` spread and forward `className` last so callers can extend.

> Vue (`vue-fastapi`) has no vendored component layer — build small
> `<template>` components or plain markup with the same token-backed classes.
> The recipes below are React; port the class strings 1:1.

## The house style (these are already vendored — recipes show the pattern)

`Alert`, `Select`, `Textarea`, `Separator`, `Avatar`, `Skeleton`, `Tabs`, and
`Dialog` already exist under `src/components/ui/` — import them. The snippets
below are the pattern to copy when adding something **not** vendored yet
(`Checkbox`/`Switch` is a genuine example).

### Alert
```jsx
import { cva } from "class-variance-authority";
import { cn } from "../../lib/utils.js";

const alertVariants = cva(
  "relative w-full rounded-lg border p-4 text-sm [&>svg]:mr-2",
  {
    variants: {
      variant: {
        default: "bg-card text-card-foreground",
        destructive: "border-destructive/50 text-destructive [&>svg]:text-destructive",
      },
    },
    defaultVariants: { variant: "default" },
  },
);

export function Alert({ className, variant, ...props }) {
  return <div role="alert" className={cn(alertVariants({ variant }), className)} {...props} />;
}
export function AlertTitle({ className, ...props }) {
  return <h5 className={cn("mb-1 font-medium leading-none", className)} {...props} />;
}
export function AlertDescription({ className, ...props }) {
  return <div className={cn("text-sm text-muted-foreground", className)} {...props} />;
}
```

### Select (native, token-styled)
```jsx
import { cn } from "../../lib/utils.js";

export function Select({ className, ...props }) {
  return (
    <select
      className={cn(
        "flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm ring-offset-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50",
        className,
      )}
      {...props}
    />
  );
}
```

### Textarea
```jsx
import { cn } from "../../lib/utils.js";

export function Textarea({ className, ...props }) {
  return (
    <textarea
      className={cn(
        "flex min-h-[80px] w-full rounded-md border border-input bg-background px-3 py-2 text-sm ring-offset-background placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50",
        className,
      )}
      {...props}
    />
  );
}
```

### Checkbox / Switch (native)
```jsx
import { cn } from "../../lib/utils.js";

export function Checkbox({ className, ...props }) {
  return (
    <input
      type="checkbox"
      className={cn("h-4 w-4 rounded border-input text-primary focus-visible:ring-2 focus-visible:ring-ring", className)}
      {...props}
    />
  );
}
```

### Separator
```jsx
import { cn } from "../../lib/utils.js";

export function Separator({ className, orientation = "horizontal", ...props }) {
  return (
    <div
      role="separator"
      className={cn(orientation === "horizontal" ? "h-px w-full" : "w-px h-full", "bg-border", className)}
      {...props}
    />
  );
}
```

### Avatar (initials fallback)
```jsx
import { cn } from "../../lib/utils.js";

export function Avatar({ className, ...props }) {
  return <div className={cn("relative flex h-10 w-10 shrink-0 overflow-hidden rounded-full bg-muted text-muted-foreground items-center justify-center text-sm font-medium", className)} {...props} />;
}
```

### Skeleton (loading)
```jsx
import { cn } from "../../lib/utils.js";

export function Skeleton({ className, ...props }) {
  return <div className={cn("animate-pulse rounded-md bg-muted", className)} {...props} />;
}
```

### Tabs (lightweight, state-driven)
```jsx
import { cn } from "../../lib/utils.js";

export function TabsList({ className, ...props }) {
  return <div className={cn("inline-flex items-center gap-1 rounded-lg bg-muted p-1", className)} {...props} />;
}
export function TabTrigger({ active, className, ...props }) {
  return (
    <button
      className={cn(
        "px-3 py-1.5 text-sm rounded-md transition-colors",
        active ? "bg-background text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground",
        className,
      )}
      {...props}
    />
  );
}
```

### Dialog / Modal (overlay)
```jsx
import { cn } from "../../lib/utils.js";

export function Dialog({ open, onClose, className, children }) {
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-foreground/40" onClick={onClose} />
      <div className={cn("relative z-10 w-full max-w-md rounded-lg border bg-card text-card-foreground p-6 shadow-lg", className)}>
        {children}
      </div>
    </div>
  );
}
```

## Icons

`lucide-react` is installed: `import { ArrowRight, Check, Search } from "lucide-react";`
Use `className="h-4 w-4"` and let them inherit `currentColor`, so they tint with
the surrounding token color automatically.

## Rule of thumb

If a component needs a color, it comes from a **token class**, never a literal.
That single discipline is what keeps the whole app re-skinnable from the `:root`
block.
