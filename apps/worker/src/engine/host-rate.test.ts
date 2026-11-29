import { describe, expect, it } from 'vitest';
import { HostRateLimiter } from './host-rate';

describe('HostRateLimiter', () => {
  it('allows a burst up to the per-minute rate, then refills one token every 60/perMinute seconds', () => {
    let now = 0;
    const limiter = new HostRateLimiter(30, () => now);
    for (let i = 0; i < 30; i++) expect(limiter.tryTake('a.example').ok).toBe(true);
    const refused = limiter.tryTake('a.example');
    expect(refused).toEqual({ ok: false, retryAfterMs: 2000 });
    now += 2000;
    expect(limiter.tryTake('a.example').ok).toBe(true);
    expect(limiter.tryTake('a.example').ok).toBe(false);
  });

  it('keeps hosts separate', () => {
    const limiter = new HostRateLimiter(1, () => 0);
    expect(limiter.tryTake('a.example').ok).toBe(true);
    expect(limiter.tryTake('a.example').ok).toBe(false);
    expect(limiter.tryTake('b.example').ok).toBe(true);
  });
});
