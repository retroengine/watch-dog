import {
  causeAt,
  certificateStep,
  countsTowardThresholds,
  downWasSent,
  enqueueAlert,
  isInMaintenance,
  MONITOR_EVENTS_CHANNEL,
  nextCheckAt,
  notifyAlerts,
  openIncident,
  resolveIncident,
  SLOW_STREAK,
  slowStep,
  transition,
  type AlertPayload,
  type MonitorState,
  type MonitorStatus,
  type Settings,
} from '@watchdog/core';
import type { FailureReason } from '@watchdog/shared';
import { sql } from 'kysely';
import type { CheckOutcome, ClaimedMonitor, EngineDeps } from './types';

/**
 * Gives a claim back unchecked, due again after `delayMs`: used when the host's rate is used up. Part of
 * this module because it writes monitor state, which only this module does.
 */
export async function deferClaim(deps: EngineDeps, claim: ClaimedMonitor, delayMs: number): Promise<void> {
  if (claim.claim_id === null) return;
  await deps.db
    .updateTable('monitors')
    .set({ next_check_at: sql`now() + make_interval(secs => ${delayMs / 1000})`, claim_id: null })
    .where('id', '=', claim.id)
    .where('claim_id', '=', claim.claim_id)
    .execute();
  deps.stats.deferred++;
}

const ms = (n: number | null | undefined) => (typeof n === 'number' ? Math.round(n) : null);

export function toCheckRow(monitorId: string, outcome: CheckOutcome, region: string) {
  const { result: r, verdict: v } = outcome;
  const t = r.timings;
  return {
    monitor_id: monitorId,
    checked_at: outcome.startedAt,
    ok: v.ok,
    slow: v.ok ? v.slow : false,
    failure_reason: v.ok ? null : v.reason,
    status_code: r.ok ? r.statusCode : null,
    total_ms: ms(t.totalMs),
    dns_ms: ms(t.dnsMs),
    connect_ms: ms(t.connectMs),
    tls_ms: ms(t.tlsMs),
    server_ms: ms(t.serverMs),
    download_ms: ms(t.downloadMs),
    response_bytes: r.ok ? r.body.wireBytes : null,
    redirect_count: r.redirects.length,
    resolved_ip: r.ok ? r.remoteAddress : null,
    tls_version: r.ok ? (r.tls?.protocol ?? null) : null,
    error_message: v.ok ? null : v.message.slice(0, 500),
    region,
  };
}

function summarize(outcome: CheckOutcome) {
  const { result: r, verdict: v } = outcome;
  return {
    ok: v.ok,
    slow: v.ok ? v.slow : false,
    reason: v.ok ? null : v.reason,
    statusCode: r.ok ? r.statusCode : null,
    totalMs: ms(r.timings.totalMs),
    checkedAt: outcome.startedAt.toISOString(),
  };
}

type LockedMonitor = ClaimedMonitor;

const stateOf = (m: LockedMonitor): MonitorState => ({
  status: m.status as MonitorStatus,
  consecutiveFailures: m.consecutive_failures,
  consecutiveSuccesses: m.consecutive_successes,
  firstFailureAt: m.first_failure_at,
  firstSuccessAt: m.first_success_at,
});

const settingsOf = (m: LockedMonitor): Settings => ({
  failureThreshold: m.failure_threshold,
  recoveryThreshold: m.recovery_threshold,
  retryDelaySeconds: m.retry_delay_seconds,
  intervalSeconds: m.interval_seconds,
});

/** The check as the alert payload states it: never secrets (messages were redacted in run-check). */
function checkFacts(outcome: CheckOutcome): NonNullable<AlertPayload['check']> {
  const { result: r, verdict: v } = outcome;
  return {
    at: outcome.startedAt.toISOString(),
    ok: v.ok,
    reason: v.ok ? null : v.reason,
    message: v.ok ? null : v.message,
    statusCode: r.ok ? r.statusCode : null,
    totalMs: ms(r.timings.totalMs),
  };
}

/**
 * The only writer of check rows and monitor state (sections M5 step 7 and M6 step 2). Runs after the
 * probe, in one short transaction that commits all of this or none of it (guarantee 4):
 *
 * lock the claimed monitor → record the check → decide (transition, certificate, slow) → act (open or
 * resolve the incident, write alerts to the outbox) → save the monitor → announce (NOTIFY, delivered
 * only at commit, so listeners never hear about a change that rolled back).
 *
 * If claim_id no longer matches (edited, paused or re-claimed meanwhile) the result is stale and is
 * discarded, so it can't open an incident either (guarantee 5). Returns whether the result was applied.
 */
export async function applyResult(deps: EngineDeps, claim: ClaimedMonitor, outcome: CheckOutcome): Promise<boolean> {
  return deps.db.transaction().execute(async (trx) => {
    // Lock.
    const m = await trx
      .selectFrom('monitors')
      .selectAll()
      .where('id', '=', claim.id)
      .where('claim_id', '=', claim.claim_id)
      .forUpdate()
      .executeTakeFirst();
    if (!m || claim.claim_id === null) {
      deps.stats.staleResults++;
      deps.metrics?.staleResult();
      return false;
    }
    const monitor = { ...m, due_at: claim.due_at };

    // Record.
    await trx
      .insertInto('checks')
      .values(toCheckRow(m.id, outcome, deps.region))
      .execute();

    // Decide.
    const { verdict, result } = outcome;
    const now = new Date();
    const counts = countsTowardThresholds(
      verdict.ok ? { ok: true } : { ok: false, reason: verdict.reason },
      deps.health.isHealthy(),
    );
    const t = transition(stateOf(monitor), { ok: verdict.ok, at: outcome.startedAt, counts }, settingsOf(monitor));
    const tls = result.ok ? result.tls : null;
    const cert = certificateStep({
      validTo: tls ? new Date(tls.validTo) : null,
      now,
      warnDays: m.ssl_warn_days,
      alertedDays: m.ssl_alerted_days,
    });
    const slow = slowStep(
      { consecutiveSlow: m.consecutive_slow, degraded: m.degraded },
      { ok: verdict.ok, slow: verdict.ok && verdict.slow },
      m.slow_alerts,
    );

    // Act.
    const facts = { monitor: { id: m.id, name: m.name, url: m.url }, check: checkFacts(outcome) };
    const alert = (kind: 'down' | 'recovered' | 'ssl_expiring' | 'slow', incidentId: string | null, extra = {}) =>
      enqueueAlert(trx, { kind, userId: m.user_id, monitorId: m.id, incidentId, payload: { ...facts, ...extra } });
    let incidentId = m.current_incident_id;
    let alerted = false;

    if (t.event === 'opened') {
      const silenced = await (deps.isInMaintenance ?? isInMaintenance)(trx, m, outcome.startedAt);
      const reason: FailureReason = verdict.ok ? 'unknown' : verdict.reason;
      const cause = await causeAt(trx, m.id, t.incidentStartedAt, reason);
      incidentId = await openIncident(trx, m, {
        startedAt: t.incidentStartedAt,
        confirmedAt: outcome.startedAt,
        cause,
        lastError: verdict.ok ? null : verdict.message.slice(0, 500),
        snapshot: outcome.snapshot,
        inMaintenance: silenced,
      });
      // In maintenance: the incident is recorded but nobody is paged, and so never told it recovered.
      if (!silenced) {
        alerted = await alert('down', incidentId, {
          incident: {
            id: incidentId,
            startedAt: t.incidentStartedAt.toISOString(),
            confirmedAt: outcome.startedAt.toISOString(),
            resolvedAt: null,
            cause,
          },
        });
      }
    }
    if (t.event === 'resolved' && incidentId) {
      const resolved = await resolveIncident(trx, incidentId, t.resolvedAt);
      // Only recover what was announced (guarantee 6).
      if (resolved && (await downWasSent(trx, incidentId))) {
        const sent = await alert('recovered', incidentId, {
          incident: {
            id: incidentId,
            startedAt: resolved.started_at.toISOString(),
            confirmedAt: resolved.confirmed_at.toISOString(),
            resolvedAt: resolved.resolved_at?.toISOString() ?? null,
            cause: resolved.cause as FailureReason,
          },
        });
        alerted ||= sent;
      }
      incidentId = null;
    }
    if (cert.alert && tls) {
      const sent = await alert('ssl_expiring', null, {
        certificate: {
          daysLeft: cert.alert.daysLeft,
          threshold: cert.alert.threshold,
          validTo: tls.validTo,
          issuer: tls.issuer.slice(0, 200),
        },
      });
      alerted ||= sent;
    }
    if (slow.alert) {
      // The streak that raised it, this check included (it was recorded above).
      const recent = await trx
        .selectFrom('checks')
        .select('total_ms')
        .where('monitor_id', '=', m.id)
        .where('checked_at', '>', sql<Date>`${outcome.startedAt}::timestamptz - interval '1 day'`)
        .orderBy('checked_at', 'desc')
        .limit(SLOW_STREAK)
        .execute();
      const recentMs = recent.map((r) => r.total_ms).filter((v): v is number => v !== null);
      alerted = (await alert('slow', null, { slow: { thresholdMs: m.slow_threshold_ms, recentMs } })) || alerted;
    }

    // Save.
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
        last_checked_at: outcome.startedAt,
        last_check_summary: JSON.stringify(summarize(outcome)),
        ...(tls ? { ssl_info: JSON.stringify(tls), ssl_expires_at: new Date(tls.validTo) } : {}),
        ssl_alerted_days: cert.alertedDays,
        consecutive_slow: slow.consecutiveSlow,
        degraded: slow.degraded,
        ...(outcome.learnedHeadFallback ? { config: sql`jsonb_set(config, '{headFallback}', 'true')` } : {}),
        next_check_at: nextCheckAt(claim.due_at, now, t.nextCheck.delaySeconds, t.nextCheck.mode, deps.random),
        claim_id: null,
        updated_at: now,
      })
      .where('id', '=', m.id)
      .execute();

    // Announce: both are delivered only if this transaction commits.
    if (statusChanged || slow.changed) {
      const event = {
        userId: m.user_id,
        monitorId: m.id,
        status: t.next.status,
        degraded: slow.degraded,
        incidentId,
        at: now.toISOString(),
      };
      await sql`SELECT pg_notify(${MONITOR_EVENTS_CHANNEL}, ${JSON.stringify(event)})`.execute(trx);
    }
    if (alerted) await notifyAlerts(trx);
    return true;
  });
}
