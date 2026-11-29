/**
 * A token bucket per host: at most `perMinute` requests a minute to one host from this worker, whatever
 * caused them (scheduled checks, edits that check now, resumes, test runs). The per-host cap on saved
 * monitors limits the steady rate; this also stops bursts from repeated edits or test runs. `now` is
 * injectable for tests.
 */
export class HostRateLimiter {
  readonly perMinute: number;
  #buckets = new Map<string, { tokens: number; at: number }>();
  #now: () => number;

  constructor(perMinute: number, now: () => number = () => performance.now()) {
    this.perMinute = perMinute;
    this.#now = now;
  }

  /** Takes one token, or says how long until the next one. */
  tryTake(host: string): { ok: true } | { ok: false; retryAfterMs: number } {
    const now = this.#now();
    const ratePerMs = this.perMinute / 60_000;
    const bucket = this.#buckets.get(host) ?? { tokens: this.perMinute, at: now };
    bucket.tokens = Math.min(this.perMinute, bucket.tokens + (now - bucket.at) * ratePerMs);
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
    if (this.#buckets.size < 10_000) return;
    const ratePerMs = this.perMinute / 60_000;
    for (const [host, b] of this.#buckets) {
      if (b.tokens + (now - b.at) * ratePerMs >= this.perMinute) this.#buckets.delete(host);
    }
  }
}
