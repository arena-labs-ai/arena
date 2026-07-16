import { clsx } from "clsx";
import { twMerge } from "tailwind-merge";

// shadcn `cn` helper: merge conditional class lists, de-duping Tailwind classes.
export function cn(...inputs) {
  return twMerge(clsx(inputs));
}
