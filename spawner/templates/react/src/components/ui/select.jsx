import { cn } from "../../lib/utils.js";

// Native <select> styled like the shadcn trigger — no Radix dependency. Pass
// <option>s as children. For a custom popover menu, build on `dropdown-menu`.
export function Select({ className, children, ...props }) {
  return (
    <select
      className={cn(
        "flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm ring-offset-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50",
        className,
      )}
      {...props}
    >
      {children}
    </select>
  );
}
