import type { Db } from '@watchdog/db';
import { AppError, type BlockedHostDto } from '@watchdog/shared';
import { sql } from 'kysely';
import { recordAudit } from '../accounts/audit';
import { lockSuspensions, refreshSuspensions } from '../monitors/suspension';
import { hostOf } from '../targets';

/**
 * The host of a pasted URL or bare host in the form monitors store (`target_host`): lower case, no
 * trailing dot, IDN as punycode, IPv6 without brackets. Throws VALIDATION_FAILED if it isn't one.
 */
export function normalizeBlockedHost(raw: string): string {
  const bareIpv6 = !raw.includes('://') && !raw.startsWith('[') && raw.split(':').length > 2;
  let host = '';
  try {
    host = hostOf(new URL(raw.includes('://') ? raw : `http://${bareIpv6 ? `[${raw}]` : raw}`));
  } catch {
    // reported below
  }
  // `*.example.com` parses (the URL parser allows `*`) but would match nothing: block example.com instead.
  if (host.length === 0 || host.length > 253 || host.includes('*')) {
    throw new AppError('VALIDATION_FAILED', 'Some fields are invalid', {
      host: ['Enter a host name such as example.com (it covers its subdomains too)'],
    });
  }
  return host;
}

/** A host and each parent domain: blocking example.com also blocks api.example.com, like BLOCKED_TARGET_HOSTS. */
export function hostCandidates(host: string): string[] {
  const out = [host];
  for (let dot = host.indexOf('.'); dot !== -1; dot = host.indexOf('.', dot + 1)) out.push(host.slice(dot + 1));
  return out;
}

/** True when an admin blocked this host or a parent domain (section M11 step 1). */
export async function isHostBlocked(db: Db, host: string): Promise<boolean> {
  const row = await db
    .selectFrom('blocked_hosts')
    .select('host')
    .where('host', 'in', hostCandidates(host))
    .executeTakeFirst();
  return row !== undefined;
}

/** For new monitors, edits, "Test now" and webhooks: a blocked host is refused like any disallowed target. */
export async function assertHostNotBlocked(db: Db, host: string, field = 'url'): Promise<void> {
  if (await isHostBlocked(db, host)) {
    const message = "This site can't be monitored on Watchdog.";
    throw new AppError('TARGET_NOT_ALLOWED', message, { [field]: [message] });
  }
}

/** Users with a monitor on this host or a subdomain of it. */
async function usersOnHost(trx: Db, host: string): Promise<string[]> {
  const { rows } = await sql<{ user_id: string }>`
    SELECT DISTINCT user_id FROM monitors
    WHERE target_host = ${host} OR right(target_host, length(${host}) + 1) = '.' || ${host}
  `.execute(trx);
  return rows.map((r) => r.user_id);
}

type Actor = { id: string; requestId: string | null };

/**
 * Blocks a host: every monitor on it is suspended with `target_blocked` and new ones are refused. One
 * transaction with its audit row. Blocking again only updates the reason.
 */
export async function blockHost(db: Db, actor: Actor, host: string, reason: string): Promise<{ suspended: number }> {
  return db.transaction().execute(async (trx) => {
    await lockSuspensions(trx);
    await trx
      .insertInto('blocked_hosts')
      .values({ host, reason, created_by: actor.id })
      .onConflict((oc) => oc.column('host').doUpdateSet({ reason }))
      .execute();
    const changes = await refreshSuspensions(trx, await usersOnHost(trx, host));
    const suspended = changes.filter((c) => c.to === 'target_blocked').length;
    await recordAudit(trx, {
      actorId: actor.id,
      action: 'admin.host.block',
      targetType: 'host',
      targetId: host,
      requestId: actor.requestId,
      details: { reason, suspended },
    });
    return { suspended };
  });
}

/** Unblocks a host and restores what the block suspended, unless something else still applies. */
export async function unblockHost(db: Db, actor: Actor, host: string): Promise<{ restored: number }> {
  return db.transaction().execute(async (trx) => {
    await lockSuspensions(trx);
    const deleted = await trx.deleteFrom('blocked_hosts').where('host', '=', host).returning('host').executeTakeFirst();
    if (!deleted) throw new AppError('NOT_FOUND', 'That host is not blocked');
    const changes = await refreshSuspensions(trx, await usersOnHost(trx, host));
    const restored = changes.filter((c) => c.from === 'target_blocked' && c.to === null).length;
    await recordAudit(trx, {
      actorId: actor.id,
      action: 'admin.host.unblock',
      targetType: 'host',
      targetId: host,
      requestId: actor.requestId,
      details: { restored, pausedAtHostCap: changes.filter((c) => c.paused).length },
    });
    return { restored };
  });
}

export async function listBlockedHosts(db: Db): Promise<BlockedHostDto[]> {
  const { rows } = await sql<{
    host: string;
    reason: string;
    created_by: string | null;
    created_at: Date;
    suspended: number;
  }>`
    SELECT b.host, b.reason, b.created_by, b.created_at,
      (SELECT count(*)::int FROM monitors m
       WHERE m.suspended_reason = 'target_blocked'
         AND (m.target_host = b.host OR right(m.target_host, length(b.host) + 1) = '.' || b.host)) AS suspended
    FROM blocked_hosts b
    ORDER BY b.created_at DESC
  `.execute(db);
  return rows.map((r) => ({
    host: r.host,
    reason: r.reason,
    createdBy: r.created_by,
    createdAt: r.created_at.toISOString(),
    suspendedMonitors: r.suspended,
  }));
}
