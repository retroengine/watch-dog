import { HostRateLimiter } from './host-rate';

/**
 * The budget for redirect hops to a host (section M11, ADR 0014): `perMinute` for the host across every
 * account, and half of that for any one account. With only the shared bucket, one account's monitors could
 * use up a popular redirect target (an SSO login page) and leave everyone else's redirects refused. The
 * account's token is spent even when the host then refuses; that only slows the same account down.
 */
export class RedirectBudget {
  readonly #host: HostRateLimiter;
  readonly #account: HostRateLimiter;

  constructor(perMinute: number, options: { burst?: number; now?: () => number } = {}) {
    this.#host = new HostRateLimiter(perMinute, options);
    this.#account = new HostRateLimiter(Math.max(1, perMinute / 2), options);
  }

  tryTake(userId: string, host: string): { ok: true } | { ok: false; retryAfterMs: number } {
    const share = this.#account.tryTake(`${userId} ${host}`);
    if (!share.ok) return share;
    return this.#host.tryTake(host);
  }
}
