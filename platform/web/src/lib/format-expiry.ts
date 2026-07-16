const MS_PER_MINUTE = 60_000;

export const formatTimeUntil = (expiresAt: Date, now: Date): string => {
  const diffMs = expiresAt.getTime() - now.getTime();
  if (diffMs <= 0) return 'expiring…';
  const totalMinutes = Math.floor(diffMs / MS_PER_MINUTE);
  if (totalMinutes < 1) return 'expires in <1m';
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return hours > 0 ? `expires in ${hours}h ${minutes}m` : `expires in ${minutes}m`;
};
