import { describe, expect, it } from 'vitest';
import {
  cronProblem,
  heartbeatDeadline,
  looksLikeHeartbeatToken,
  newHeartbeatToken,
  nextExpectedAt,
  scheduleColumns,
  scheduleOf,
  typicalIntervalSeconds,
} from './schedule';

const NOW = new Date('2026-12-10T10:00:00Z');

describe('heartbeat schedules', () => {
  it('expects a period job one period after the last ping, and adds grace for the deadline', () => {
    const schedule = { kind: 'period', periodSeconds: 3600 } as const;
    expect(nextExpectedAt(schedule, NOW).toISOString()).toBe('2026-12-10T11:00:00.000Z');
    expect(heartbeatDeadline(schedule, 300, NOW).toISOString()).toBe('2026-12-10T11:05:00.000Z');
  });

  it('expects a cron job at its next run in its own zone: 02:00 in Asia/Kolkata is 20:30 UTC', () => {
    const schedule = { kind: 'cron', expression: '0 2 * * *', timezone: 'Asia/Kolkata' } as const;
    expect(nextExpectedAt(schedule, NOW).toISOString()).toBe('2026-12-10T20:30:00.000Z');
    expect(heartbeatDeadline(schedule, 600, NOW).toISOString()).toBe('2026-12-10T20:40:00.000Z');
    // Just after a run, the next one is a day later.
    expect(nextExpectedAt(schedule, new Date('2026-12-10T20:30:30Z')).toISOString()).toBe('2026-12-11T20:30:00.000Z');
  });

  it('follows daylight saving time in zones that have it', () => {
    const schedule = { kind: 'cron', expression: '0 9 * * *', timezone: 'Europe/London' } as const;
    expect(nextExpectedAt(schedule, new Date('2026-12-10T00:00:00Z')).toISOString()).toBe('2026-12-10T09:00:00.000Z');
    expect(nextExpectedAt(schedule, new Date('2026-07-10T00:00:00Z')).toISOString()).toBe('2026-07-10T08:00:00.000Z');
  });

  it('accepts five-field expressions only, and refuses ones that never run', () => {
    expect(cronProblem('*/15 * * * *', 'UTC')).toBeNull();
    expect(cronProblem('0 0 2 * * *', 'UTC')).toMatch(/five fields/);
    expect(cronProblem('0 2 * *', 'UTC')).toMatch(/five fields/);
    expect(cronProblem('0 99 * * *', 'UTC')).toMatch(/Not a valid cron expression/);
    expect(cronProblem('0 0 30 2 *', 'UTC')).toBe('This schedule never runs');
  });

  it('uses the gap between the next two runs as the typical interval, never under a minute', () => {
    expect(typicalIntervalSeconds({ kind: 'cron', expression: '0 2 * * *', timezone: 'UTC' }, NOW)).toBe(86_400);
    expect(typicalIntervalSeconds({ kind: 'cron', expression: '* * * * *', timezone: 'UTC' }, NOW)).toBe(60);
    expect(typicalIntervalSeconds({ kind: 'period', periodSeconds: 900 }, NOW)).toBe(900);
  });

  it('stores one kind of schedule and reads it back', () => {
    const cron = { kind: 'cron', expression: '0 2 * * *', timezone: 'Asia/Kolkata' } as const;
    const columns = { ...scheduleColumns(cron), heartbeat_grace_seconds: 60 };
    expect(columns.heartbeat_period_seconds).toBeNull();
    expect(scheduleOf(columns)).toEqual(cron);
    const period = { kind: 'period', periodSeconds: 600 } as const;
    expect(scheduleOf({ ...scheduleColumns(period), heartbeat_grace_seconds: 60 })).toEqual(period);
  });

  it('makes 256-bit tokens that the ping route recognises', () => {
    const a = newHeartbeatToken();
    expect(looksLikeHeartbeatToken(a)).toBe(true);
    expect(a).not.toBe(newHeartbeatToken());
    expect(looksLikeHeartbeatToken('short')).toBe(false);
    expect(looksLikeHeartbeatToken(`${a.slice(0, 42)}/`)).toBe(false);
  });
});
