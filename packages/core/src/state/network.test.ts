import { describe, expect, it } from 'vitest';
import { countsTowardThresholds, isNetworkReason } from './network';

describe('countsTowardThresholds', () => {
  it('counts everything while the network is healthy', () => {
    expect(countsTowardThresholds({ ok: false, reason: 'timeout' }, true)).toBe(true);
    expect(countsTowardThresholds({ ok: false, reason: 'status' }, true)).toBe(true);
  });

  it('ignores network-level failures while unhealthy', () => {
    for (const reason of ['dns', 'refused', 'unreachable', 'connect_timeout', 'timeout', 'reset'] as const) {
      expect(isNetworkReason(reason)).toBe(true);
      expect(countsTowardThresholds({ ok: false, reason }, false)).toBe(false);
    }
  });

  it('still counts answers while unhealthy: a 500, a missing keyword, a TLS error, a success', () => {
    for (const reason of ['status', 'keyword', 'tls', 'json'] as const) {
      expect(countsTowardThresholds({ ok: false, reason }, false)).toBe(true);
    }
    expect(countsTowardThresholds({ ok: true }, false)).toBe(true);
  });
});
