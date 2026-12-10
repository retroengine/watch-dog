import type { Db } from '@watchdog/db';
import type { FailureReason } from '@watchdog/shared';
import { enqueueAlert, type AlertPayload } from '../alerts/enqueue';
import type { Transition } from '../state/transition';
import { isInMaintenance as defaultMaintenance, type MaintenanceCheck } from './maintenance';
import { causeAt, downWasSent, openIncident, resolveIncident } from './record';
import type { IncidentSnapshot } from './snapshot';

export type TransitionEffectsInput = {
  monitor: { id: string; user_id: string; name: string; current_incident_id: string | null };
  /** The target as alerts show it: the URL, tcp://host:port, or null for a heartbeat. */
  target: string | null;
  transition: Transition;
  /** The check (or ping) that caused it, as the alert payload states it: never secrets. */
  check: NonNullable<AlertPayload['check']>;
  /** When the check started: an incident confirmed by it is confirmed at this time. */
  at: Date;
  snapshot: IncidentSnapshot | null;
  isInMaintenance?: MaintenanceCheck;
};

/**
 * What a transition does besides changing the monitor's counters (sections M6 steps 2 to 4): open or resolve
 * the incident, and write `down` or `recovered` to the outbox in the caller's transaction. Shared by the
 * engine's applyResult and heartbeat pings (section M13 A step 4), so both follow the same rules:
 * incidents start at the first failure (guarantee 8), a window of maintenance silences the page, and only
 * an announced incident is announced as recovered (guarantee 6). Returns the monitor's incident afterwards
 * and whether any alert was written.
 */
export async function applyTransitionEffects(
  trx: Db,
  input: TransitionEffectsInput,
): Promise<{ incidentId: string | null; alerted: boolean }> {
  const { monitor: m, transition: t, check } = input;
  const facts = { monitor: { id: m.id, name: m.name, url: input.target }, check };
  let incidentId = m.current_incident_id;
  let alerted = false;

  if (t.event === 'opened') {
    const silenced = await (input.isInMaintenance ?? defaultMaintenance)(trx, m, input.at);
    const reason: FailureReason = check.reason ?? 'unknown';
    const cause = await causeAt(trx, m.id, t.incidentStartedAt, reason);
    incidentId = await openIncident(trx, m, {
      startedAt: t.incidentStartedAt,
      confirmedAt: input.at,
      cause,
      lastError: check.message?.slice(0, 500) ?? null,
      snapshot: input.snapshot,
      inMaintenance: silenced,
    });
    // In maintenance: the incident is recorded but nobody is paged, and so never told it recovered.
    if (!silenced) {
      alerted = await enqueueAlert(trx, {
        kind: 'down',
        userId: m.user_id,
        monitorId: m.id,
        incidentId,
        payload: {
          ...facts,
          incident: {
            id: incidentId,
            startedAt: t.incidentStartedAt.toISOString(),
            confirmedAt: input.at.toISOString(),
            resolvedAt: null,
            cause,
          },
        },
      });
    }
  }
  if (t.event === 'resolved' && incidentId) {
    const resolved = await resolveIncident(trx, incidentId, t.resolvedAt);
    if (resolved && (await downWasSent(trx, incidentId))) {
      alerted =
        (await enqueueAlert(trx, {
          kind: 'recovered',
          userId: m.user_id,
          monitorId: m.id,
          incidentId,
          payload: {
            ...facts,
            incident: {
              id: incidentId,
              startedAt: resolved.started_at.toISOString(),
              confirmedAt: resolved.confirmed_at.toISOString(),
              resolvedAt: resolved.resolved_at?.toISOString() ?? null,
              cause: resolved.cause as FailureReason,
            },
          },
        })) || alerted;
    }
    incidentId = null;
  }
  return { incidentId, alerted };
}
