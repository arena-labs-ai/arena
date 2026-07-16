// Form state stashed across the full-page login redirect to Keycloak and back.
// Each caller owns its key + validation; this just wraps the sessionStorage/JSON
// try-catch (which can throw under private-mode / quota limits).

export const writeLoginStash = (key: string, value: unknown): void => {
  try {
    sessionStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* sessionStorage unavailable — non-fatal, the user just re-picks. */
  }
};

// Read + clear the stash — one-shot, consumed on the return from login.
export const readLoginStash = (key: string): unknown => {
  let raw: string | null = null;
  try {
    raw = sessionStorage.getItem(key);
    sessionStorage.removeItem(key);
  } catch {
    return null;
  }
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
};

// Narrow a stored string to a current option without an `as` cast.
export const asOption = <T extends string>(options: readonly T[], value: string | undefined): T | undefined =>
  options.find(option => option === value);
