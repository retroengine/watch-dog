import { describe, expect, it } from 'vitest';
import { fromHttpStatus } from './channels/types';
import { BACKOFF_SECONDS, MAX_ATTEMPTS, retryAfterMs, retryDelayMs } from './retry';

const middle = () => 0.5; // no jitter
const s = 1000;

describe('retryDelayMs', () => {
  it('follows the backoff schedule, then gives up after the last attempt', () => {
    expect([1, 2, 3, 4, 5].map((a) => retryDelayMs(a, 0, middle))).toEqual(BACKOFF_SECONDS.map((b) => b * s));
    expect(retryDelayMs(MAX_ATTEMPTS, 0, middle)).toBeNull();
    expect(retryDelayMs(MAX_ATTEMPTS + 3, 0, middle)).toBeNull();
  });

  it('jitters each wait by at most 20% either way', () => {
    expect(retryDelayMs(1, 0, () => 0)).toBe(24 * s);
    expect(retryDelayMs(1, 0, () => 0.999999)).toBeCloseTo(36 * s, -1);
  });

  it('never retries sooner than the provider’s Retry-After', () => {
    expect(retryDelayMs(1, 90 * s, middle)).toBe(90 * s);
    expect(retryDelayMs(3, 90 * s, middle)).toBe(600 * s);
  });
});

describe('retryAfterMs', () => {
  const now = Date.parse('2026-10-22T04:35:00Z');
  it('reads seconds and HTTP dates, and ignores what it can’t read', () => {
    expect(retryAfterMs('120', now)).toBe(120 * s);
    expect(retryAfterMs(['5'], now)).toBe(5 * s);
    expect(retryAfterMs('Thu, 22 Oct 2026 04:36:00 GMT', now)).toBe(60 * s);
    expect(retryAfterMs(undefined, now)).toBeUndefined();
    expect(retryAfterMs('soon', now)).toBeUndefined();
    expect(retryAfterMs('-3', now)).toBeUndefined();
  });

  it('caps an absurd Retry-After at a day', () => {
    expect(retryAfterMs('99999999', now)).toBe(24 * 3600 * s);
  });
});

describe('fromHttpStatus', () => {
  it('treats 2xx as sent, 429/408/5xx as retryable, and other 4xx as final', () => {
    expect(fromHttpStatus(204)).toEqual({ ok: true });
    expect(fromHttpStatus(429, 7000)).toMatchObject({ ok: false, permanent: false, retryAfterMs: 7000 });
    expect(fromHttpStatus(408)).toMatchObject({ ok: false, permanent: false });
    expect(fromHttpStatus(503)).toMatchObject({ ok: false, permanent: false });
    for (const status of [400, 401, 403, 404, 410]) expect(fromHttpStatus(status)).toMatchObject({ permanent: true });
  });
});
