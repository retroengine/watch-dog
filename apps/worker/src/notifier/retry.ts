/** Waits between attempts: 30 s, 2 min, 10 min, 30 min, 1 h (section M7 step 5). */
export const BACKOFF_SECONDS = [30, 120, 600, 1800, 3600] as const;
/** The first attempt plus five retries; after that the delivery is `failed`. */
export const MAX_ATTEMPTS = 6;

/**
 * How long to wait before the next attempt, or null when no attempts are left. ±20% jitter spreads out
 * retries after a provider outage, so they don't all arrive in the same second; a provider's
 * `Retry-After` is a minimum we always respect.
 */
export function retryDelayMs(attempt: number, retryAfterMs = 0, random: () => number = Math.random): number | null {
  if (attempt >= MAX_ATTEMPTS) return null;
  const base = BACKOFF_SECONDS[Math.min(Math.max(attempt, 1) - 1, BACKOFF_SECONDS.length - 1)]! * 1000;
  return Math.max(base * (0.8 + random() * 0.4), retryAfterMs);
}

/** `Retry-After` in milliseconds, from seconds ("120") or an HTTP date. Capped at a day; null if absent. */
export function retryAfterMs(value: string | string[] | undefined, now = Date.now()): number | undefined {
  const raw = Array.isArray(value) ? value[0] : value;
  if (!raw) return undefined;
  const seconds = Number(raw.trim());
  const ms = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(raw) - now;
  if (!Number.isFinite(ms) || ms < 0) return undefined;
  return Math.min(ms, 24 * 3600_000);
}
