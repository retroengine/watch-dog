import type { Db } from '@watchdog/db';
import type { FailureReason } from '@watchdog/shared';
import { sql } from 'kysely';

export const ALERT_KINDS = ['down', 'recovered', 'reminder', 'ssl_expiring', 'slow', 'domain_expiring'] as const;
export type AlertKind = (typeof ALERT_KINDS)[number];

/** NOTIFY channel that wakes the notifier (M7). The outbox rows are the truth; this is only a wake-up. */
export const ALERTS_CHANNEL = 'alerts';

/** NOTIFY channel for monitor status changes (live updates, M9). Sent after commit only. */
export const MONITOR_EVENTS_CHANNEL = 'monitor_events';

/** Facts the notifier renders (M7). Plain JSON: names, reasons and ISO times, never secrets. */
export type AlertPayload = {
  monitor: { id: string; name: string; url: string | null };
  incident?: {
    id: string;
    startedAt: string;
    confirmedAt: string;
    resolvedAt: string | null;
    cause: FailureReason;
  };
  check?: {
    at: string;
    ok: boolean;
    reason: FailureReason | null;
    message: string | null;
    statusCode: number | null;
    totalMs: number | null;
  };
  certificate?: { daysLeft: number; threshold: number; validTo: string; issuer?: string };
  /** The slow streak that raised a `slow` alert: the threshold and the streak's response times. */
  slow?: { thresholdMs: number | null; recentMs: number[] };
  /** The registration that raised a `domain_expiring` alert (section M13 E), as RDAP reported it. */
  domain?: { name: string; daysLeft: number; threshold: number; expiresAt: string; registrar: string | null };
};

export type AlertToSend = {
  kind: AlertKind;
  userId: string;
  monitorId: string;
  incidentId: string | null;
  payload: AlertPayload;
};

/**
 * The outbox (section M6 step 4, concept 28), and the only writer of `alert_events` and
 * `alert_deliveries`. Call it inside the transaction that made the state change, so the change and its
 * alert commit together or not at all (guarantee 4). One event, then one delivery per verified, enabled
 * channel linked to the monitor. Returns whether any delivery was written (whether to wake the notifier).
 * The unique index on (incident_id, kind) for down/recovered turns a logic bug into a failed transaction
 * instead of a duplicate alert (guarantee 3).
 */
export async function enqueueAlert(trx: Db, alert: AlertToSend): Promise<boolean> {
  const event = await trx
    .insertInto('alert_events')
    .values({
      user_id: alert.userId,
      monitor_id: alert.monitorId,
      incident_id: alert.incidentId,
      kind: alert.kind,
      payload: JSON.stringify(alert.payload),
    })
    .returning('id')
    .executeTakeFirstOrThrow();

  const result = await sql`
    INSERT INTO alert_deliveries (event_id, channel_id)
    SELECT ${event.id}, c.id
    FROM monitor_channels mc
    JOIN alert_channels c ON c.id = mc.channel_id
    WHERE mc.monitor_id = ${alert.monitorId}
      AND c.user_id = ${alert.userId}
      AND c.enabled
      AND c.verified_at IS NOT NULL
  `.execute(trx);
  return Number(result.numAffectedRows ?? 0n) > 0;
}

/** Wakes the notifier after commit (NOTIFY inside a transaction is delivered only if it commits). */
export async function notifyAlerts(trx: Db): Promise<void> {
  await sql`SELECT pg_notify(${ALERTS_CHANNEL}, '')`.execute(trx);
}
