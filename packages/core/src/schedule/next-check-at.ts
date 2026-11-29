/**
 * When to check next (section M5 step 6). Interval mode anchors to the due time, so the cadence never
 * drifts later; when behind, overdue checks are spread over up to a minute. Retry mode waits the retry
 * delay from now. Jitter is up to 10% of the delay, at most 60 s. `random` is injectable for tests.
 */
export function nextCheckAt(
  dueAt: Date,
  now: Date,
  delaySeconds: number,
  mode: 'interval' | 'retry',
  random: () => number = Math.random,
): Date {
  const jitterMs = random() * Math.min(60_000, delaySeconds * 100);
  if (mode === 'retry') return new Date(now.getTime() + delaySeconds * 1000 + jitterMs);
  const planned = dueAt.getTime() + delaySeconds * 1000;
  return planned > now.getTime() ? new Date(planned) : new Date(now.getTime() + jitterMs);
}
