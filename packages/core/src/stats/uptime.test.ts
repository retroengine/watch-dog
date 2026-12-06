import { describe, expect, it } from 'vitest';
import { computeUptime, errorBudget } from './uptime';

const t = (iso: string) => Date.parse(iso);
const MIN = 60_000;
const day = { start: t('2026-10-22T00:00:00+05:30'), end: t('2026-10-23T00:00:00+05:30') };
// Section 4.4: down from 10:05:00 to 10:16:10 IST.
const outage = { start: t('2026-10-22T10:05:00+05:30'), end: t('2026-10-22T10:16:10+05:30') };
const longAgo = t('2026-01-01T00:00:00Z');

describe('computeUptime', () => {
  it('gives 99.22% for the worked example of section 4.4', () => {
    const r = computeUptime({ window: day, createdAt: longAgo, incidents: [outage], excluded: [] });
    expect(r.downtimeMs).toBe(11 * MIN + 10_000);
    expect(r.observedMs).toBe(1440 * MIN);
    expect(Math.round(r.uptime! * 10000) / 100).toBe(99.22);
  });

  it('counts an open incident until now, the end the caller passes', () => {
    const now = t('2026-10-22T12:00:00+05:30');
    const open = { start: t('2026-10-22T11:00:00+05:30'), end: now };
    const r = computeUptime({
      window: { start: day.start, end: now },
      createdAt: longAgo,
      incidents: [open],
      excluded: [],
    });
    expect(r.downtimeMs).toBe(60 * MIN);
    expect(r.observedMs).toBe(12 * 60 * MIN);
  });

  it('leaves paused time out of both observed time and downtime', () => {
    const paused = { start: t('2026-10-22T10:00:00+05:30'), end: t('2026-10-22T12:00:00+05:30') };
    const r = computeUptime({ window: day, createdAt: longAgo, incidents: [outage], excluded: [paused] });
    expect(r.observedMs).toBe(22 * 60 * MIN);
    expect(r.downtimeMs).toBe(0);
    expect(r.uptime).toBe(1);
  });

  it('clips an incident that started before the monitor existed', () => {
    const createdAt = t('2026-10-22T10:10:00+05:30');
    const r = computeUptime({ window: day, createdAt, incidents: [outage], excluded: [] });
    expect(r.downtimeMs).toBe(6 * MIN + 10_000);
    expect(r.observedMs).toBe(day.end - createdAt);
  });

  it('returns null for a window entirely before the monitor was created, or entirely paused', () => {
    expect(computeUptime({ window: day, createdAt: day.end + 1, incidents: [], excluded: [] }).uptime).toBeNull();
    expect(computeUptime({ window: day, createdAt: longAgo, incidents: [], excluded: [day] }).uptime).toBeNull();
  });

  it('counts overlapping incidents once', () => {
    const r = computeUptime({ window: day, createdAt: longAgo, incidents: [outage, outage], excluded: [] });
    expect(r.downtimeMs).toBe(11 * MIN + 10_000);
  });
});

describe('errorBudget', () => {
  it('allows 43.2 minutes at 99.9% over 30 days', () => {
    const r = { uptime: 1, downtimeMs: 12 * MIN, observedMs: 30 * 1440 * MIN };
    expect(errorBudget(0.999, r)).toEqual({ allowedMs: 43.2 * MIN, usedMs: 12 * MIN });
  });
});
