const GRACE_SECONDS = 30;

export function collapsedCount(times, now, arrived) {
  const last = times.length - 1;
  if (arrived) return Math.max(last, 0);
  let n = 0;
  while (n < last && times[n] < now - GRACE_SECONDS) n++;
  return n;
}
