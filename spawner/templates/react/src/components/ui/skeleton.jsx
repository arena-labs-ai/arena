import { cn } from "../../lib/utils.js";

// Loading placeholder. Use while data is fetching so views never flash empty.
export function Skeleton({ className, ...props }) {
  return (
    <div className={cn("animate-pulse rounded-md bg-muted", className)} {...props} />
  );
}
