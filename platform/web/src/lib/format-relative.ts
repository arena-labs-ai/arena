// Compact "x ago" formatting for past timestamps (last-active, instance age).
// Mirrors format-expiry's style; `now` is passed in so callers can drive it
// from useNow and keep the value live without refetching.
export const formatRelativePast = (date: Date, now: Date): string => {
  const diffMs = now.getTime() - date.getTime();
  const minutes = Math.floor(diffMs / 60_000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days}d ago`;
  const months = Math.floor(days / 30);
  if (months < 12) return `${months}mo ago`;
  return `${Math.floor(months / 12)}y ago`;
};

// Elapsed time since a start instant, rendered as "1h 12m" / "8m" / "<1m".
export const formatElapsed = (since: Date, now: Date): string => {
  const totalMinutes = Math.max(0, Math.floor((now.getTime() - since.getTime()) / 60_000));
  if (totalMinutes < 1) return '<1m';
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return hours > 0 ? `${hours}h ${minutes}m` : `${minutes}m`;
};
