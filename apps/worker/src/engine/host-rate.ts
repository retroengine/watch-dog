/**
 * A token bucket per host: refills at `perMinute` a minute, holding at most `burst` tokens, so one minute
 * never sees more than perMinute + burst requests to a host from this worker. The per-host cap on saved
 * monitors limits the steady rate; this also stops bursts from repeated edits. `now` is injectable.
 */
export class HostRateLimiter {
  readonly perMinute: number;
  readonly burst: number;
  #buckets = new Map<string, { tokens: number; at: number }>();
  #now: () => number;
  #takes = 0;

  constructor(perMinute: number, options: { burst?: number; now?: () => number } = {}) {
    this.perMinute = perMinute;
    this.burst = Math.max(1, Math.min(options.burst ?? 5, perMinute));
    this.#now = options.now ?? (() => performance.now());
  }

  /** Takes one token, or says how long until the next one. */
  tryTake(host: string): { ok: true } | { ok: false; retryAfterMs: number } {
    const now = this.#now();
    const ratePerMs = this.perMinute / 60_000;
    const bucket = this.#buckets.get(host) ?? { tokens: this.burst, at: now };
    bucket.tokens = Math.min(this.burst, bucket.tokens + (now - bucket.at) * ratePerMs);
    bucket.at = now;
    if (bucket.tokens >= 1) {
      bucket.tokens -= 1;
      this.#buckets.set(host, bucket);
      this.#prune(now);
      return { ok: true };
    }
    this.#buckets.set(host, bucket);
    return { ok: false, retryAfterMs: Math.ceil((1 - bucket.tokens) / ratePerMs) };
  }

  /** Forgets hosts whose bucket has refilled, so the map doesn't grow with every host ever seen. */
  #prune(now: number): void {
    // At most once every 1000 takes, and only when the map is big.
    if (++this.#takes % 1000 !== 0 || this.#buckets.size < 10_000) return;
    const ratePerMs = this.perMinute / 60_000;
    for (const [host, b] of this.#buckets) {
      if (b.tokens + (now - b.at) * ratePerMs >= this.burst) this.#buckets.delete(host);
    }
  }
}
