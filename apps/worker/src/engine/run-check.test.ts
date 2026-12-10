import { describe, expect, it } from 'vitest';
import { redirectRetryDelay } from './run-check';

const NOW = Date.parse('2026-12-09T12:00:00Z');
const monitor = (intervalSeconds: number, lastUpdateMsAgo: number) => ({
  interval_seconds: intervalSeconds,
  updated_at: new Date(NOW - lastUpdateMsAgo),
});

describe('redirectRetryDelay', () => {
  it('waits at least half an interval, not just until the bucket refills', () => {
    expect(redirectRetryDelay(monitor(300, 300_000), 2000, NOW, () => 0)).toBe(150_000);
  });

  it('waits for the bucket when that is longer than half the interval', () => {
    expect(redirectRetryDelay(monitor(30, 30_000), 20_000, NOW, () => 0)).toBe(20_000);
  });

  it('adds up to a quarter of jitter, so deferred monitors spread out', () => {
    expect(redirectRetryDelay(monitor(300, 300_000), 2000, NOW, () => 1)).toBe(187_500);
  });

  it('gives up deferring after two intervals without a result, so the refusal gets recorded', () => {
    expect(redirectRetryDelay(monitor(300, 599_999), 2000, NOW, () => 0)).not.toBeNull();
    expect(redirectRetryDelay(monitor(300, 600_000), 2000, NOW, () => 0)).toBeNull();
  });
});
