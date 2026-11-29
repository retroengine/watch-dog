import { describe, expect, it } from 'vitest';
import { HostRateLimiter } from './host-rate';

describe('HostRateLimiter', () => {
  it('allows a small burst, then one request every 60/perMinute seconds', () => {
    let now = 0;
    const limiter = new HostRateLimiter(30, { burst: 5, now: () => now });
    for (let i = 0; i < 5; i++) expect(limiter.tryTake('a.example').ok).toBe(true);
    expect(limiter.tryTake('a.example')).toEqual({ ok: false, retryAfterMs: 2000 });
    now += 2000;
    expect(limiter.tryTake('a.example').ok).toBe(true);
    expect(limiter.tryTake('a.example').ok).toBe(false);
  });

  it('never lets more than perMinute + burst through in a minute', () => {
    let now = 0;
    const limiter = new HostRateLimiter(30, { burst: 5, now: () => now });
    let allowed = 0;
    for (; now <= 60_000; now += 100) if (limiter.tryTake('a.example').ok) allowed++;
    expect(allowed).toBeLessThanOrEqual(35);
    expect(allowed).toBeGreaterThanOrEqual(30);
  });

  it('keeps hosts separate', () => {
    const limiter = new HostRateLimiter(1, { now: () => 0 });
    expect(limiter.tryTake('a.example').ok).toBe(true);
    expect(limiter.tryTake('a.example').ok).toBe(false);
    expect(limiter.tryTake('b.example').ok).toBe(true);
  });
});
