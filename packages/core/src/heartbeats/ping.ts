import type { Db } from '@watchdog/db';
import { AppError, FAILURE_REASON_TEXT, type HeartbeatPingDto, type HeartbeatPingKind } from '@watchdog/shared';
import { sql } from 'kysely';
import { MONITOR_EVENTS_CHANNEL, notifyAlerts } from '../alerts/enqueue';
import { applyTransitionEffects } from '../incidents/effects';
import { isUuid } from '../monitors/types';
import type { MaintenanceCheck } from '../incidents/maintenance';
import { transition, type MonitorStatus } from '../state/transition';
import { heartbeatDeadline, scheduleOf } from './schedule';

/** Bodies longer than this are cut (the column allows 10,000 characters). */
export const PING_BODY_MAX_CHARS = 10_000;
/** The region recorded on check rows written by pings: they were received, not probed. */
export const PING_REGION = 'ping';

export type PingInput = {
  token: string;
  kind: HeartbeatPingKind;
  body: string | null;
  sourceIp: string | null;
  now?: Date;
  isInMaintenance?: MaintenanceCheck;
};

function failureMessage(body: string | null): string {
  const first = body?.trim().split('\n', 1)[0]?.trim();
  return first ? `The job reported a failure: ${first.slice(0, 300)}` : FAILURE_REASON_TEXT.heartbeat_failed;
}

/**
 * Records one ping (section M13 A step 4) and returns false for an unknown token. In one short transaction:
 * the ping row, then for a success or a failure a check row, the same transition() and outbox as the
 * engine, the next deadline in next_check_at, and claim_id cleared, so a "missed" verdict the engine is
 * working on right now becomes stale and is discarded. This is the one place outside the engine that writes
 * monitor state. A `/start` only notes the time, so the next success can report how long the job took.
 * A paused or suspended monitor keeps the ping but doesn't change state.
 */
export async function recordHeartbeatPing(db: Db, input: PingInput): Promise<boolean> {
  return db.transaction().execute(async (trx) => {
    const m = await trx
      .selectFrom('monitors')
      .selectAll()
      .where('heartbeat_token', '=', input.token)
      .where('type', '=', 'heartbeat')
      .forUpdate()
      .executeTakeFirst();
    if (!m) return false;
    const now = input.now ?? new Date();

    // A start belongs to this run if it came after the last finished ping.
    const started = m.last_start_at !== null && (m.last_ping_at === null || m.last_start_at > m.last_ping_at);
    const durationMs =
      input.kind === 'success' && started && m.last_start_at
        ? Math.min(2_000_000_000, Math.max(0, now.getTime() - m.last_start_at.getTime()))
        : null;
    await trx
      .insertInto('heartbeat_pings')
      .values({
        monitor_id: m.id,
        kind: input.kind,
        received_at: now,
        duration_ms: durationMs,
        source_ip: input.sourceIp,
        body: input.body === null || input.body === '' ? null : input.body.slice(0, PING_BODY_MAX_CHARS),
      })
      .execute();

    if (input.kind === 'start') {
      await trx.updateTable('monitors').set({ last_start_at: now }).where('id', '=', m.id).execute();
      return true;
    }
    if (m.is_paused || m.suspended_reason !== null) {
      await trx.updateTable('monitors').set({ last_ping_at: now }).where('id', '=', m.id).execute();
      return true;
    }

    const ok = input.kind === 'success';
    const message = ok ? null : failureMessage(input.body);
    await trx
      .insertInto('checks')
      .values({
        monitor_id: m.id,
        checked_at: now,
        ok,
        slow: false,
        failure_reason: ok ? null : 'heartbeat_failed',
        error_message: message,
        region: PING_REGION,
      })
      .execute();

    const t = transition(
      {
        status: m.status as MonitorStatus,
        consecutiveFailures: m.consecutive_failures,
        consecutiveSuccesses: m.consecutive_successes,
        firstFailureAt: m.first_failure_at,
        firstSuccessAt: m.first_success_at,
      },
      { ok, at: now, counts: true },
      {
        failureThreshold: m.failure_threshold,
        recoveryThreshold: m.recovery_threshold,
        retryDelaySeconds: m.retry_delay_seconds,
        intervalSeconds: m.interval_seconds,
      },
    );
    const check = {
      at: now.toISOString(),
      ok,
      reason: ok ? null : ('heartbeat_failed' as const),
      message,
      statusCode: null,
      totalMs: null,
    };
    const { incidentId, alerted } = await applyTransitionEffects(trx, {
      monitor: m,
      target: null,
      transition: t,
      check,
      at: now,
      snapshot: null,
      isInMaintenance: input.isInMaintenance,
    });

    const statusChanged = t.next.status !== m.status;
    await trx
      .updateTable('monitors')
      .set({
        status: t.next.status,
        consecutive_failures: t.next.consecutiveFailures,
        consecutive_successes: t.next.consecutiveSuccesses,
        first_failure_at: t.next.firstFailureAt,
        first_success_at: t.next.firstSuccessAt,
        current_incident_id: incidentId,
        last_status_change_at: statusChanged ? now : m.last_status_change_at,
        last_checked_at: now,
        last_check_summary: JSON.stringify({
          ok,
          slow: false,
          reason: check.reason,
          statusCode: null,
          totalMs: null,
          checkedAt: now.toISOString(),
        }),
        last_ping_at: now,
        next_check_at: heartbeatDeadline(scheduleOf(m), m.heartbeat_grace_seconds ?? 0, now),
        claim_id: null,
        updated_at: now,
      })
      .where('id', '=', m.id)
      .execute();

    if (statusChanged) {
      const event = {
        userId: m.user_id,
        monitorId: m.id,
        status: t.next.status,
        degraded: m.degraded,
        incidentId,
        at: now.toISOString(),
      };
      await sql`SELECT pg_notify(${MONITOR_EVENTS_CHANNEL}, ${JSON.stringify(event)})`.execute(trx);
    }
    if (alerted) await notifyAlerts(trx);
    return true;
  });
}

/** The owner's latest pings, newest first (the monitor page's ping log). Tenancy: filtered by user. */
/** A heartbeat's latest pings, newest first. Owner only: another user's monitor, or one that isn't a heartbeat, is 404. */
export async function listHeartbeatPings(
  db: Db,
  userId: string,
  monitorId: string,
  limit = 50,
): Promise<{ items: HeartbeatPingDto[] }> {
  if (!isUuid(monitorId)) throw new AppError('NOT_FOUND', 'Not found');
  const owned = await db
    .selectFrom('monitors')
    .select('id')
    .where('id', '=', monitorId)
    .where('user_id', '=', userId)
    .where('type', '=', 'heartbeat')
    .executeTakeFirst();
  if (!owned) throw new AppError('NOT_FOUND', 'Not found');
  const rows = await db
    .selectFrom('heartbeat_pings')
    .select(['kind', 'received_at', 'duration_ms', 'source_ip', 'body'])
    .where('monitor_id', '=', monitorId)
    .orderBy('received_at', 'desc')
    .orderBy('id', 'desc')
    .limit(limit)
    .execute();
  return {
    items: rows.map((r) => ({
      kind: r.kind as HeartbeatPingKind,
      receivedAt: r.received_at.toISOString(),
      durationMs: r.duration_ms,
      sourceIp: r.source_ip,
      body: r.body,
    })),
  };
}
