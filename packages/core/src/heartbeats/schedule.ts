import { randomBytes } from 'node:crypto';
import type { HeartbeatSchedule } from '@watchdog/shared';
import { Cron } from 'croner';

/** The schedule columns of a heartbeat monitor (section 10.13). */
export type HeartbeatColumns = {
  heartbeat_period_seconds: number | null;
  heartbeat_grace_seconds: number | null;
  cron_expression: string | null;
  cron_timezone: string | null;
};

/** The schedule a row stores. The table's CHECK guarantees exactly one kind for a heartbeat monitor. */
export function scheduleOf(row: HeartbeatColumns): HeartbeatSchedule {
  if (row.cron_expression !== null) {
    return { kind: 'cron', expression: row.cron_expression, timezone: row.cron_timezone ?? 'UTC' };
  }
  return { kind: 'period', periodSeconds: row.heartbeat_period_seconds ?? 86_400 };
}

/** The columns for a schedule (the other kind's columns are cleared). */
export function scheduleColumns(schedule: HeartbeatSchedule) {
  return schedule.kind === 'period'
    ? { heartbeat_period_seconds: schedule.periodSeconds, cron_expression: null, cron_timezone: null }
    : { heartbeat_period_seconds: null, cron_expression: schedule.expression, cron_timezone: schedule.timezone };
}

// Five fields (minute to day of week): no seconds field, so runs are at least a minute apart.
const FIVE_FIELDS = /^\S+(\s+\S+){4}$/;

/** A pattern evaluator only: without a callback croner schedules nothing. */
function cronOf(expression: string, timezone: string): Cron {
  return new Cron(expression, { timezone });
}

/** Why a cron schedule can't be used, or null. Validated with croner, the same code that runs it. */
export function cronProblem(expression: string, timezone: string): string | null {
  if (!FIVE_FIELDS.test(expression.trim())) {
    return 'Use five fields: minute, hour, day of month, month and day of week, e.g. "0 2 * * *"';
  }
  let cron: Cron;
  try {
    cron = cronOf(expression, timezone);
  } catch (error) {
    return `Not a valid cron expression: ${error instanceof Error ? error.message : 'unknown error'}`;
  }
  return cron.nextRun() === null ? 'This schedule never runs' : null;
}

/** When the job should next ping after `from`: one period later, or the next cron run after it. */
export function nextExpectedAt(schedule: HeartbeatSchedule, from: Date): Date {
  if (schedule.kind === 'period') return new Date(from.getTime() + schedule.periodSeconds * 1000);
  // A schedule that stopped running (it was valid when saved) is treated as "a year from now", not "now":
  // it must never make the engine spin on a monitor.
  return cronOf(schedule.expression, schedule.timezone).nextRun(from) ?? new Date(from.getTime() + 365 * 86_400_000);
}

/**
 * The deadline stored in next_check_at (section M13 A step 3): the next expected ping plus grace. When the
 * engine claims a heartbeat monitor, its deadline passed without a ping.
 */
export function heartbeatDeadline(schedule: HeartbeatSchedule, graceSeconds: number, from: Date): Date {
  return new Date(nextExpectedAt(schedule, from).getTime() + graceSeconds * 1000);
}

/**
 * The usual time between expected pings, stored as interval_seconds (which every monitor has) and used for
 * the "worst case to detect" figure. For cron: the gap between the next two runs.
 */
export function typicalIntervalSeconds(schedule: HeartbeatSchedule, from: Date): number {
  if (schedule.kind === 'period') return schedule.periodSeconds;
  const runs = cronOf(schedule.expression, schedule.timezone).nextRuns(2, from);
  const [a, b] = runs;
  if (!a || !b) return 86_400;
  return Math.max(60, Math.round((b.getTime() - a.getTime()) / 1000));
}

/** 32 random bytes, base64url: the ping URL's secret (section M13 A step 1). */
export function newHeartbeatToken(): string {
  return randomBytes(32).toString('base64url');
}

/** Tokens are exactly 43 base64url characters; anything else is answered 404 without a query. */
export function looksLikeHeartbeatToken(token: string): boolean {
  return /^[A-Za-z0-9_-]{43}$/.test(token);
}
