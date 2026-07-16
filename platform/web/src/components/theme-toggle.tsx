import { Moon, Sun } from 'lucide-react';
import { cn } from '../lib/cn.js';
import { type ResolvedTheme, useTheme } from '../lib/theme.js';

const OPTIONS: readonly { theme: ResolvedTheme; icon: typeof Sun; label: string }[] = [
  { theme: 'light', icon: Sun, label: 'Light theme' },
  { theme: 'dark', icon: Moon, label: 'Dark theme' },
];

// Segmented light/dark switch pinned to the bottom-right corner. The first load
// follows the OS (resolved from the `system` choice); picking a side forces it.
export const ThemeToggle = () => {
  const { resolved, setChoice } = useTheme();
  return (
    <div
      role="group"
      aria-label="Theme"
      className="fixed bottom-4 right-4 z-50 flex items-center gap-1 rounded-full border border-bench-border bg-bench-muted-bg p-1 shadow-sm"
    >
      {OPTIONS.map(({ theme, icon: Icon, label }) => {
        const active = resolved === theme;
        return (
          <button
            key={theme}
            type="button"
            onClick={() => setChoice(theme)}
            aria-label={label}
            aria-pressed={active}
            className={cn(
              'flex size-7 items-center justify-center rounded-full transition-colors',
              active ? 'bg-bench-card text-bench-accent shadow-sm' : 'text-bench-ink-muted hover:text-bench-ink',
            )}
          >
            <Icon className="size-3.5" />
          </button>
        );
      })}
    </div>
  );
};
