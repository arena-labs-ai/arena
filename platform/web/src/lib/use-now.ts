import { useEffect, useState } from 'react';

/**
 * A `Date` that advances every `intervalMs`, re-rendering the caller each tick.
 * Drives client-side relative-time displays (e.g. expiry countdowns) without refetching:
 * the underlying timestamp is fixed, only "now" moves.
 */
export const useNow = (tickIntervalMs: number): Date => {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), tickIntervalMs);
    return () => clearInterval(id);
  }, [tickIntervalMs]);
  return now;
};
