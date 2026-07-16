import { useSyncExternalStore } from 'react';

// 'system' follows the OS via the CSS `prefers-color-scheme` media query (no
// class on <html>). 'light' / 'dark' force a theme by toggling the class, which
// the stylesheet treats as an override of the media query.
export type ThemeChoice = 'light' | 'dark' | 'system';
export type ResolvedTheme = 'light' | 'dark';

const STORAGE_KEY = 'arena-theme';

const media = window.matchMedia('(prefers-color-scheme: dark)');
const listeners = new Set<() => void>();

const readChoice = (): ThemeChoice => {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    return stored === 'light' || stored === 'dark' ? stored : 'system';
  } catch {
    // Storage can be unavailable (private mode, disabled) — fall back to system.
    return 'system';
  }
};

let choice: ThemeChoice = readChoice();

export const resolveTheme = (value: ThemeChoice): ResolvedTheme =>
  value === 'system' ? (media.matches ? 'dark' : 'light') : value;

// The stylesheet keys off these classes; 'system' leaves both off so the media
// query governs. Kept in sync with the pre-paint script in index.html.
const applyChoice = (value: ThemeChoice): void => {
  const root = document.documentElement;
  root.classList.toggle('dark', value === 'dark');
  root.classList.toggle('light', value === 'light');
};

applyChoice(choice);

// useSyncExternalStore bails out when the snapshot is Object.is-equal, so the
// snapshot must change whenever the *resolved* theme changes — not just `choice`.
// Encoding both means a live OS flip in `system` mode (choice unchanged, resolved
// flips) still re-renders consumers like the toggle.
let snapshot = `${choice}|${resolveTheme(choice)}`;

const emit = (): void => {
  snapshot = `${choice}|${resolveTheme(choice)}`;
  listeners.forEach(notify => notify());
};

// One OS subscription for the whole app; in 'system' mode it tracks live changes.
media.addEventListener('change', emit);

// Keep other tabs in sync — `storage` fires in *other* tabs when arena-theme
// changes (key is null on a full clear, so don't filter that out).
window.addEventListener('storage', event => {
  if (event.key !== null && event.key !== STORAGE_KEY) return;
  choice = readChoice();
  applyChoice(choice);
  emit();
});

export const setThemeChoice = (value: ThemeChoice): void => {
  choice = value;
  // Apply to the DOM and notify first — persistence is best-effort and must not
  // gate the visible theme change (localStorage throws when storage is off).
  applyChoice(value);
  emit();
  try {
    if (value === 'system') {
      localStorage.removeItem(STORAGE_KEY);
    } else {
      localStorage.setItem(STORAGE_KEY, value);
    }
  } catch {
    // Best-effort — the theme still applies for this session.
  }
};

const subscribe = (notify: () => void): (() => void) => {
  listeners.add(notify);
  return () => {
    listeners.delete(notify);
  };
};

const getSnapshot = (): string => snapshot;

export const useTheme = (): {
  choice: ThemeChoice;
  resolved: ResolvedTheme;
  setChoice: (value: ThemeChoice) => void;
} => {
  // Subscribe + re-render on any choice/resolved change; values are read live below.
  useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  return { choice, resolved: resolveTheme(choice), setChoice: setThemeChoice };
};
