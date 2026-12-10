import type { Db } from '@watchdog/db';
import { sql } from 'kysely';
import { enqueueAlert, notifyAlerts } from '../alerts/enqueue';
import { DOMAIN_THRESHOLDS, expiryStep } from '../state/certificates';

/** How often a domain is looked up again (section M13 E step 1). */
export const DOMAIN_CHECK_EVERY_HOURS = 24;

/**
 * Registrable domains of active HTTP monitors not looked up in the last 24 hours. A domain is shared by
 * every user monitoring it, so it is looked up once. Paused and suspended monitors don't count.
 */
export async function dueDomains(db: Db, now: Date, limit = 500): Promise<string[]> {
  const before = new Date(now.getTime() - DOMAIN_CHECK_EVERY_HOURS * 3600_000);
  const { rows } = await sql<{ domain: string }>`
    SELECT DISTINCT m.registrable_domain AS domain
    FROM monitors m
    LEFT JOIN domain_status d ON d.domain = m.registrable_domain
    WHERE m.type = 'http'
      AND m.registrable_domain IS NOT NULL
      AND NOT m.is_paused
      AND m.suspended_reason IS NULL
      AND (d.checked_at IS NULL OR d.checked_at < ${before})
    ORDER BY 1
    LIMIT ${limit}
  `.execute(db);
  return rows.map((r) => r.domain);
}

export type DomainLookup =
  | { status: 'ok'; expiresAt: Date | null; registrar: string | null; rdapServer: string }
  | { status: 'unsupported' }
  | { status: 'error'; rdapServer: string | null };

/**
 * Stores one lookup and raises any `domain_expiring` alerts, in one transaction (the outbox rule). An
 * error keeps the last known expiry, so a registry's bad day doesn't blank the card; `unsupported`
 * clears it, because there is nothing to show. Returns how many alerts were enqueued.
 */
export async function saveDomainLookup(db: Db, domain: string, lookup: DomainLookup, now: Date): Promise<number> {
  return db.transaction().execute(async (trx) => {
    if (lookup.status === 'error') {
      await sql`
        INSERT INTO domain_status (domain, rdap_server, status, checked_at)
        VALUES (${domain}, ${lookup.rdapServer}, 'error', ${now})
        ON CONFLICT (domain) DO UPDATE SET status = 'error', rdap_server = excluded.rdap_server, checked_at = excluded.checked_at
      `.execute(trx);
      return 0;
    }
    const ok = lookup.status === 'ok' ? lookup : null;
    await sql`
      INSERT INTO domain_status (domain, expires_at, registrar, rdap_server, status, checked_at)
      VALUES (${domain}, ${ok?.expiresAt ?? null}, ${ok?.registrar ?? null}, ${ok?.rdapServer ?? null}, ${lookup.status}, ${now})
      ON CONFLICT (domain) DO UPDATE SET
        expires_at = excluded.expires_at, registrar = excluded.registrar, rdap_server = excluded.rdap_server,
        status = excluded.status, checked_at = excluded.checked_at
    `.execute(trx);
    if (!ok?.expiresAt) return 0;
    const alerts = await domainExpiryAlerts(trx, domain, ok.expiresAt, ok.registrar, now);
    if (alerts > 0) await notifyAlerts(trx);
    return alerts;
  });
}

/**
 * The certificate threshold logic (30, 14 and 7 days) per user and domain: a user with five monitors on
 * subdomains of one domain gets one alert, through their oldest monitor's channels, and the threshold
 * reached is remembered on all five (`domain_alerted_days`). A renewal clears it, as for certificates.
 */
async function domainExpiryAlerts(
  trx: Db,
  domain: string,
  expiresAt: Date,
  registrar: string | null,
  now: Date,
): Promise<number> {
  // Postgres can't lock rows under DISTINCT ON, so lock every active monitor on the domain (a handful)
  // and keep each user's oldest. The lock stops a concurrent edit racing the alerted-days update.
  const { rows } = await sql<{
    id: string;
    user_id: string;
    name: string;
    url: string | null;
    domain_alerted_days: number | null;
  }>`
    SELECT id, user_id, name, url, domain_alerted_days
    FROM monitors
    WHERE registrable_domain = ${domain} AND type = 'http' AND NOT is_paused AND suspended_reason IS NULL
    ORDER BY user_id, created_at, id
    FOR UPDATE
  `.execute(trx);
  const oldest = rows.filter((m, i) => i === 0 || rows[i - 1]?.user_id !== m.user_id);
  let alerts = 0;
  for (const m of oldest) {
    const step = expiryStep({
      validTo: expiresAt,
      now,
      thresholds: DOMAIN_THRESHOLDS,
      alertedDays: m.domain_alerted_days,
    });
    if (step.alertedDays !== m.domain_alerted_days) {
      await trx
        .updateTable('monitors')
        .set({ domain_alerted_days: step.alertedDays })
        .where('user_id', '=', m.user_id)
        .where('registrable_domain', '=', domain)
        .execute();
    }
    if (!step.alert) continue;
    await enqueueAlert(trx, {
      kind: 'domain_expiring',
      userId: m.user_id,
      monitorId: m.id,
      incidentId: null,
      payload: {
        monitor: { id: m.id, name: m.name, url: m.url },
        domain: {
          name: domain,
          daysLeft: step.alert.daysLeft,
          threshold: step.alert.threshold,
          expiresAt: expiresAt.toISOString(),
          registrar,
        },
      },
    });
    alerts++;
  }
  return alerts;
}
