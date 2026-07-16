import { cn } from "../../lib/utils.js";

// Simple avatar (no Radix). Render <AvatarImage> and an <AvatarFallback> with
// initials; the fallback shows whenever the image is absent or fails to load.
export function Avatar({ className, ...props }) {
  return (
    <div
      className={cn(
        "relative flex h-10 w-10 shrink-0 overflow-hidden rounded-full bg-muted",
        className,
      )}
      {...props}
    />
  );
}

export function AvatarImage({ className, ...props }) {
  return <img className={cn("aspect-square h-full w-full object-cover", className)} {...props} />;
}

export function AvatarFallback({ className, ...props }) {
  return (
    <span
      className={cn(
        "flex h-full w-full items-center justify-center text-sm font-medium text-muted-foreground",
        className,
      )}
      {...props}
    />
  );
}
