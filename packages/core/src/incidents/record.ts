import type { Db } from '@watchdog/db';
import type { FailureReason } from '@watchdog/shared';
import type { IncidentSnapshot } from './snapshot';

export type OpenIncidentInput = {
  /** First failed check of the streak (guarantee 8). */
  startedAt: Date;
  /** The check that reached the threshold. */
  confirmedAt: Date;
  cause: FailureReason;
  lastError: string | null;
  snapshot: IncidentSnapshot | null;
  inMaintenance: boolean;
};

/**
 * Opens an incident (section M6 step 3). Called only from applyResult, inside its transaction. The partial
 * unique index makes a second open incident for the same monitor fail the transaction (guarantee 2).
 */
export async function openIncident(
  trx: Db,
  monitor: { id: string; user_id: string },
  input: OpenIncidentInput,
): Promise<string> {
  // Checks from two workers carry two clocks; never let a skew break CHECK (confirmed_at >= started_at).
  const startedAt = input.startedAt <= input.confirmedAt ? input.startedAt : input.confirmedAt;
  const row = await trx
    .insertInto('incidents')
    .values({
      monitor_id: monitor.id,
      user_id: monitor.user_id,
      started_at: startedAt,
      confirmed_at: input.confirmedAt,
      cause: input.cause,
      last_error: input.lastError,
      snapshot: input.snapshot === null ? null : JSON.stringify(input.snapshot),
      in_maintenance: input.inMaintenance,
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  return row.id;
}

/** The reason of the streak's first failure: the incident's cause, not whatever the confirming check saw. */
export async function causeAt(
  trx: Db,
  monitorId: string,
  firstFailureAt: Date,
  fallback: FailureReason,
): Promise<FailureReason> {
  const row = await trx
    .selectFrom('checks')
    .select('failure_reason')
    .where('monitor_id', '=', monitorId)
    .where('checked_at', '=', firstFailureAt)
    .executeTakeFirst();
  return (row?.failure_reason as FailureReason | null | undefined) ?? fallback;
}

/**
 * Ends an incident at the first good check of the recovery streak (guarantee 8). Returns its times for
 * the "recovered" alert, or null if it was already resolved.
 */
export async function resolveIncident(
  trx: Db,
  incidentId: string,
  resolvedAt: Date,
): Promise<{ started_at: Date; confirmed_at: Date; resolved_at: Date | null; cause: string } | null> {
  const row = await trx
    .updateTable('incidents')
    // GREATEST keeps CHECK (resolved_at >= started_at) true even if two workers' clocks disagree.
    .set((eb) => ({ resolved_at: eb.fn('greatest', [eb.ref('started_at'), eb.val(resolvedAt)]) }))
    .where('id', '=', incidentId)
    .where('resolved_at', 'is', null)
    .returning(['started_at', 'confirmed_at', 'resolved_at', 'cause'])
    .executeTakeFirst();
  return row ?? null;
}

/** Whether this incident's "down" alert was written: only then is "recovered" sent (guarantee 6). */
export async function downWasSent(trx: Db, incidentId: string): Promise<boolean> {
  const row = await trx
    .selectFrom('alert_events')
    .select('id')
    .where('incident_id', '=', incidentId)
    .where('kind', '=', 'down')
    .executeTakeFirst();
  return row !== undefined;
}
