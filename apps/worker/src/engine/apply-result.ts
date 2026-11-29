import { nextCheckAt } from '@watchdog/core';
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

/**
 * The only writer of check rows and monitor state (section M5 step 7). Runs after the probe, in a short
 * transaction. If claim_id no longer matches (edited, paused or re-claimed meanwhile) the result is stale
 * and discarded. Returns whether the result was applied. M6 adds the state machine here.
 */
export async function applyResult(deps: EngineDeps, claim: ClaimedMonitor, outcome: CheckOutcome): Promise<boolean> {
  return deps.db.transaction().execute(async (trx) => {
    const m = await trx
      .selectFrom('monitors')
      .select(['id', 'interval_seconds'])
      .where('id', '=', claim.id)
      .where('claim_id', '=', claim.claim_id)
      .forUpdate()
      .executeTakeFirst();
    if (!m || claim.claim_id === null) {
      deps.stats.staleResults++;
      return false;
    }
    await trx
      .insertInto('checks')
      .values(toCheckRow(m.id, outcome, deps.region))
      .execute();

    const tls = outcome.result.ok ? outcome.result.tls : null;
    const now = new Date();
    await trx
      .updateTable('monitors')
      .set({
        last_checked_at: outcome.startedAt,
        last_check_summary: JSON.stringify(summarize(outcome)),
        ...(tls ? { ssl_info: JSON.stringify(tls), ssl_expires_at: new Date(tls.validTo) } : {}),
        ...(outcome.learnedHeadFallback ? { config: sql`jsonb_set(config, '{headFallback}', 'true')` } : {}),
        next_check_at: nextCheckAt(claim.due_at, now, m.interval_seconds, 'interval', deps.random),
        claim_id: null,
        updated_at: now,
      })
      .where('id', '=', m.id)
      .execute();
    return true;
  });
}
