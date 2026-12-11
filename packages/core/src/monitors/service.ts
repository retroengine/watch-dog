import { randomUUID } from 'node:crypto';
import type { Db } from '@watchdog/db';
import {
  AppError,
  CreateMonitor,
  UPDATABLE_FIELDS,
  type CreateHttpMonitorInput,
  type CreateMonitorInput,
  type HeartbeatSchedule,
  type HttpConfig,
  type MonitorDto,
  type MonitorType,
  type UpdateMonitorInput,
} from '@watchdog/shared';
import { sql } from 'kysely';
import { getDomain } from 'tldts';
import { recordAudit } from '../accounts/audit';
import { assertHostNotBlocked } from '../admin/blocked-hosts';
import {
  assertOwnedVerifiedChannels,
  channelIdsByMonitor,
  defaultChannelIds,
  replaceMonitorChannels,
} from '../channels/service';
import { parseStoredSecrets, sealHeader, type StoredSecretHeaders } from '../crypto';
import {
  cronProblem,
  heartbeatDeadline,
  newHeartbeatToken,
  scheduleColumns,
  scheduleOf,
  typicalIntervalSeconds,
} from '../heartbeats/schedule';
import { jsonSchemaProblem, keywordRegexProblem } from '../rules/assertions';
import { assertTargetAllowed, assertTcpTargetAllowed, hostOf } from '../targets';
import { storedConfig, tcpPortOf, toMonitorDto } from './dto';
import { assertInterval, assertTargetRate, assertTcpLimits, planFor } from './limits';
import { resetMonitorState } from './state';
import { lockSuspensions, refreshSuspensions, syncPauseRows } from './suspension';
import { isUuid, type MonitorDeps, type MonitorRow } from './types';

const notFound = () => new AppError('NOT_FOUND', 'Not found');

/** A monitor's DTO with the channels that alert for it. */
async function dtoOf(db: Db, row: MonitorRow): Promise<MonitorDto> {
  return toMonitorDto(row, (await channelIdsByMonitor(db, [row.id])).get(row.id) ?? []);
}

function sealAll(deps: MonitorDeps, monitorId: string, headers: readonly { name: string; value: string }[]) {
  const out: StoredSecretHeaders = {};
  for (const h of headers) out[h.name] = sealHeader(deps.keys, `monitor:${monitorId}`, h.name, h.value);
  return out;
}

function secretsColumn(stored: StoredSecretHeaders): string | null {
  return Object.keys(stored).length > 0 ? JSON.stringify(stored) : null;
}

function configColumn(input: CreateHttpMonitorInput, secretNames: string[]) {
  return JSON.stringify({ ...input.config, secretHeaderNames: secretNames });
}

const invalid = (fieldErrors: Record<string, string[]>) =>
  new AppError('VALIDATION_FAILED', 'Some fields are invalid', fieldErrors);

/**
 * Rules that Zod can't judge: a JSON Schema must compile and a keyword pattern must run on RE2 (section
 * M13 C). Checked before saving, so a broken rule is a clear error now rather than a failing check later.
 */
export function assertHttpRules(config: HttpConfig): void {
  const errors: Record<string, string[]> = {};
  const schema = config.jsonSchema === null ? null : jsonSchemaProblem(config.jsonSchema);
  if (schema) errors['config.jsonSchema'] = [schema];
  const pattern = config.keyword?.regex ? keywordRegexProblem(config.keyword.text) : null;
  if (pattern) errors['config.keyword.text'] = [pattern];
  if (Object.keys(errors).length > 0) throw invalid(errors);
}

function assertSchedule(input: { schedule: HeartbeatSchedule }): void {
  if (input.schedule.kind !== 'cron') return;
  const problem = cronProblem(input.schedule.expression, input.schedule.timezone);
  if (problem) throw invalid({ 'schedule.expression': [problem] });
}

/** The registrable domain the daily domain-expiry job checks (section M13 E): null for IP addresses. */
export function registrableDomainOf(host: string): string | null {
  return getDomain(host, { allowPrivateDomains: false }) ?? null;
}

export async function listMonitors(db: Db, userId: string): Promise<MonitorDto[]> {
  const rows = await db
    .selectFrom('monitors')
    .selectAll()
    .where('user_id', '=', userId)
    .orderBy('created_at')
    .execute();
  const channels = await channelIdsByMonitor(
    db,
    rows.map((r) => r.id),
  );
  return rows.map((r) => toMonitorDto(r, channels.get(r.id) ?? []));
}

async function findOwned(db: Db, userId: string, id: string, lock = false): Promise<MonitorRow> {
  if (!isUuid(id)) throw notFound();
  let query = db.selectFrom('monitors').selectAll().where('id', '=', id).where('user_id', '=', userId);
  if (lock) query = query.forUpdate();
  return query.executeTakeFirstOrThrow(notFound);
}

export async function getMonitor(db: Db, userId: string, id: string): Promise<MonitorDto> {
  return dtoOf(db, await findOwned(db, userId, id));
}

/**
 * Creates a monitor. The profile row lock makes count-then-insert safe under parallel requests
 * (section 16.5); the host advisory lock does the same for the per-target cap.
 */
export async function createMonitor(
  deps: MonitorDeps,
  userId: string,
  input: CreateMonitorInput,
  requestId: string | null,
): Promise<MonitorDto> {
  // Syntax and policy first, before any lock: none of it needs the database.
  const target =
    input.type === 'http'
      ? (() => {
          assertHttpRules(input.config);
          const url = assertTargetAllowed(input.url, deps.targetPolicy);
          return { url: url.href, host: hostOf(url) };
        })()
      : input.type === 'tcp'
        ? { url: null, host: assertTcpTargetAllowed(input.host, input.port, deps.targetPolicy).host }
        : (assertSchedule(input), { url: null, host: null });

  return deps.db.transaction().execute(async (trx) => {
    await lockSuspensions(trx); // so an admin's block or disable can't miss this monitor
    const plan = await planFor(trx, userId, true);
    // Disabled while this request was on its way: the session check ran before the admin's commit.
    if (plan.disabled_at) throw new AppError('ACCOUNT_DISABLED', 'This account has been disabled');
    const { count } = await trx
      .selectFrom('monitors')
      .select((eb) => eb.fn.countAll<number>().as('count'))
      .where('user_id', '=', userId)
      .executeTakeFirstOrThrow();
    if (count >= plan.max_monitors) {
      throw new AppError('QUOTA_EXCEEDED', `Your plan allows ${plan.max_monitors} monitors.`);
    }
    if (target.host !== null && input.type !== 'heartbeat') {
      assertInterval(input.intervalSeconds, plan.min_interval_seconds);
      await assertHostNotBlocked(trx, target.host);
      if (input.type === 'tcp') await assertTcpLimits(trx, userId, target.host, input.port, null);
      await assertTargetRate(trx, target.host, input.intervalSeconds, null);
    }

    // The id is made here, not by the database, because it is part of the secrets' encryption context.
    const id = randomUUID();
    const now = new Date();
    let values;
    if (input.type === 'http') {
      const secrets = sealAll(deps, id, input.secretHeaders);
      values = {
        ...checkedColumns(input),
        url: target.url,
        target_host: target.host,
        registrable_domain: target.host === null ? null : registrableDomainOf(target.host),
        config: configColumn(input, Object.keys(secrets)),
        secrets_encrypted: secretsColumn(secrets),
        ssl_warn_days: input.sslWarnDays,
      };
    } else if (input.type === 'tcp') {
      values = { ...checkedColumns(input), target_host: target.host, config: JSON.stringify({ port: input.port }) };
    } else {
      values = {
        name: input.name,
        interval_seconds: typicalIntervalSeconds(input.schedule, now),
        failure_threshold: input.failureThreshold,
        recovery_threshold: input.recoveryThreshold,
        reminder_minutes: input.reminderMinutes,
        heartbeat_token: newHeartbeatToken(),
        heartbeat_grace_seconds: input.graceSeconds,
        ...scheduleColumns(input.schedule),
        next_check_at: heartbeatDeadline(input.schedule, input.graceSeconds, now),
      };
    }
    const row = await trx
      .insertInto('monitors')
      .values({ id, user_id: userId, type: input.type, ...values })
      .returningAll()
      .executeTakeFirstOrThrow();
    await recordAudit(trx, {
      actorId: userId,
      action: 'monitor.create',
      targetType: 'monitor',
      targetId: id,
      requestId,
      details: { type: input.type, host: target.host },
    });
    // Named channels must be the caller's and verified; none named means every verified channel.
    let channelIds = input.channelIds;
    if (channelIds.length > 0) await assertOwnedVerifiedChannels(trx, userId, channelIds);
    else channelIds = await defaultChannelIds(trx, userId);
    await replaceMonitorChannels(trx, id, channelIds);
    return dtoOf(trx, row);
  });
}

/** The columns HTTP and TCP monitors share. */
function checkedColumns(input: CreateMonitorInput & { type: 'http' | 'tcp' }) {
  return {
    name: input.name,
    interval_seconds: input.intervalSeconds,
    timeout_ms: input.timeoutMs,
    failure_threshold: input.failureThreshold,
    recovery_threshold: input.recoveryThreshold,
    retry_delay_seconds: input.retryDelaySeconds,
    reminder_minutes: input.reminderMinutes,
    slow_threshold_ms: input.slowThresholdMs,
    slow_alerts: input.slowAlerts,
    apdex_t_ms: input.apdexTMs,
  };
}

function rowToInput(row: MonitorRow): CreateMonitorInput {
  const checked = {
    name: row.name,
    intervalSeconds: row.interval_seconds,
    timeoutMs: row.timeout_ms,
    failureThreshold: row.failure_threshold,
    recoveryThreshold: row.recovery_threshold,
    retryDelaySeconds: row.retry_delay_seconds,
    reminderMinutes: row.reminder_minutes,
    slowThresholdMs: row.slow_threshold_ms,
    slowAlerts: row.slow_alerts,
    apdexTMs: row.apdex_t_ms,
  };
  if (row.type === 'tcp') {
    return CreateMonitor.parse({ ...checked, type: 'tcp', host: row.target_host, port: tcpPortOf(row) });
  }
  if (row.type === 'heartbeat') {
    return CreateMonitor.parse({
      name: row.name,
      type: 'heartbeat',
      schedule: scheduleOf(row),
      graceSeconds: row.heartbeat_grace_seconds ?? 0,
      failureThreshold: row.failure_threshold,
      recoveryThreshold: row.recovery_threshold,
      reminderMinutes: row.reminder_minutes,
    });
  }
  return CreateMonitor.parse({
    ...checked,
    type: 'http',
    url: row.url,
    sslWarnDays: row.ssl_warn_days,
    config: storedConfig(row.config),
  });
}

/** What a check sends and how it is judged. A change here resets state; a rename doesn't. */
function checkDefinition(m: CreateMonitorInput, secrets: StoredSecretHeaders) {
  if (m.type === 'heartbeat') return JSON.stringify([m.type, m.schedule, m.graceSeconds]);
  if (m.type === 'tcp') return JSON.stringify([m.type, m.host, m.port, m.intervalSeconds, m.timeoutMs]);
  return JSON.stringify([m.url, m.config, m.intervalSeconds, m.timeoutMs, Object.values(secrets).map((s) => s.sealed)]);
}

export async function updateMonitor(
  deps: MonitorDeps,
  userId: string,
  id: string,
  patch: UpdateMonitorInput,
  requestId: string | null,
): Promise<MonitorDto> {
  return deps.db.transaction().execute(async (trx) => {
    await lockSuspensions(trx); // before the row lock, the order admin actions use
    const row = await findOwned(trx, userId, id, true);
    const type = row.type as MonitorType;
    // A field another type uses is refused, not ignored: a TCP monitor sent a `url` would otherwise "save".
    const foreign = Object.keys(patch).filter((key) => !UPDATABLE_FIELDS[type].includes(key));
    if (foreign.length > 0) {
      throw invalid(Object.fromEntries(foreign.map((key) => [key, [`Not used by ${type} monitors`]])));
    }
    const before = rowToInput(row);
    const { config: configPatch, secretHeaders: secretPatch, channelIds, ...fields } = patch;

    // Validate the merged result with the same schema as create.
    const parsed = CreateMonitor.safeParse({
      ...before,
      ...fields,
      ...(before.type === 'http' ? { config: { ...before.config, ...configPatch } } : {}),
    });
    if (!parsed.success) {
      const fieldErrors: Record<string, string[]> = {};
      for (const issue of parsed.error.issues)
        (fieldErrors[issue.path.join('.') || 'monitor'] ??= []).push(issue.message);
      throw invalid(fieldErrors);
    }
    const merged = parsed.data;

    let stored = parseStoredSecrets(row.secrets_encrypted);
    const storedBefore = stored;
    const now = new Date();
    let set: Record<string, unknown>;
    let host: string | null = row.target_host;
    if (merged.type === 'http') {
      stored = mergeSecrets(deps, row, merged, secretPatch, storedBefore);
      assertHttpRules(merged.config);
      // Always re-check, even an unchanged URL: the policy may have changed since it was saved.
      const url = assertTargetAllowed(merged.url, deps.targetPolicy);
      host = hostOf(url);
      set = {
        url: url.href,
        target_host: host,
        registrable_domain: registrableDomainOf(host),
        config: configColumn(merged, Object.keys(stored)),
        secrets_encrypted: secretsColumn(stored),
        ssl_warn_days: merged.sslWarnDays,
        ...checkedColumns(merged),
      };
    } else if (merged.type === 'tcp') {
      host = assertTcpTargetAllowed(merged.host, merged.port, deps.targetPolicy).host;
      if (before.type !== 'tcp' || host !== row.target_host || merged.port !== before.port) {
        await assertTcpLimits(trx, userId, host, merged.port, row.id);
      }
      set = { target_host: host, config: JSON.stringify({ port: merged.port }), ...checkedColumns(merged) };
    } else {
      assertSchedule(merged);
      set = {
        name: merged.name,
        interval_seconds: typicalIntervalSeconds(merged.schedule, now),
        failure_threshold: merged.failureThreshold,
        recovery_threshold: merged.recoveryThreshold,
        reminder_minutes: merged.reminderMinutes,
        heartbeat_grace_seconds: merged.graceSeconds,
        ...scheduleColumns(merged.schedule),
      };
    }

    if (merged.type !== 'heartbeat' && before.type !== 'heartbeat' && host !== null) {
      if (host !== row.target_host) await assertHostNotBlocked(trx, host);
      if (merged.intervalSeconds !== before.intervalSeconds) {
        assertInterval(merged.intervalSeconds, (await planFor(trx, userId, false)).min_interval_seconds);
      }
      if ((host !== row.target_host || merged.intervalSeconds !== before.intervalSeconds) && !row.is_paused) {
        await assertTargetRate(trx, host, merged.intervalSeconds, row.id);
      }
    }

    const updated = await trx
      .updateTable('monitors')
      .set({ ...set, updated_at: sql`now()` })
      .where('id', '=', row.id)
      .returningAll()
      .executeTakeFirstOrThrow();
    // Choosing other channels changes who is told, not how the monitor is checked: no state reset.
    if (channelIds !== undefined) {
      await assertOwnedVerifiedChannels(trx, userId, channelIds);
      await replaceMonitorChannels(trx, row.id, channelIds);
    }

    // Moved off a blocked host: the suspension no longer applies.
    if (row.suspended_reason === 'target_blocked' && host !== row.target_host) {
      await refreshSuspensions(trx, [userId]);
    }
    const normalised = merged.type === 'http' ? { ...merged, url: String(set.url) } : merged;
    const original = before.type === 'http' ? { ...before, url: row.url ?? '' } : before;
    if (checkDefinition(normalised, stored) !== checkDefinition(original, storedBefore)) {
      await resetMonitorState(trx, row.id);
      await recordAudit(trx, {
        actorId: userId,
        action: 'monitor.update',
        targetType: 'monitor',
        targetId: row.id,
        requestId,
      });
      return dtoOf(trx, await findOwned(trx, userId, row.id));
    }
    return dtoOf(trx, updated);
  });
}

/** The secret headers after an edit: `value: null` keeps a stored value, a string replaces it. */
function mergeSecrets(
  deps: MonitorDeps,
  row: MonitorRow,
  merged: CreateHttpMonitorInput,
  secretPatch: UpdateMonitorInput['secretHeaders'],
  storedBefore: StoredSecretHeaders,
): StoredSecretHeaders {
  const patchNames = (secretPatch ?? []).map((h) => h.name.toLowerCase());
  if (new Set(patchNames).size !== patchNames.length) {
    throw invalid({ secretHeaders: ['A secret header is listed more than once'] });
  }
  let stored = storedBefore;
  if (secretPatch) {
    stored = {};
    for (const h of secretPatch) {
      if (h.value === null) {
        const kept = Object.entries(storedBefore).find(([name]) => name.toLowerCase() === h.name.toLowerCase());
        if (!kept) throw invalid({ secretHeaders: [`No stored value for "${h.name}" to keep`] });
        stored[kept[0]] = kept[1];
      } else {
        stored[h.name] = sealHeader(deps.keys, `monitor:${row.id}`, h.name, h.value);
      }
    }
  }
  const plainNames = new Set(merged.config.headers.map((h) => h.name.toLowerCase()));
  const clash = Object.keys(stored).find((name) => plainNames.has(name.toLowerCase()));
  if (clash) throw invalid({ secretHeaders: [`Header "${clash}" is set more than once`] });
  return stored;
}

/** Idempotent: pausing a paused monitor changes nothing. */
export async function pauseMonitor(db: Db, userId: string, id: string): Promise<MonitorDto> {
  return db.transaction().execute(async (trx) => {
    const row = await findOwned(trx, userId, id, true);
    if (row.is_paused) return dtoOf(trx, row);
    // claim_id = NULL discards a result that is in flight right now.
    await trx
      .updateTable('monitors')
      .set({ is_paused: true, claim_id: null, updated_at: sql`now()` })
      .where('id', '=', row.id)
      .execute();
    await syncPauseRows(trx, [row.id]); // a suspended monitor already has an open pause
    return dtoOf(trx, await findOwned(trx, userId, row.id));
  });
}

/** Idempotent. Resuming closes the pause, resets state and checks now. */
export async function resumeMonitor(db: Db, userId: string, id: string): Promise<MonitorDto> {
  return db.transaction().execute(async (trx) => {
    const row = await findOwned(trx, userId, id, true);
    if (!row.is_paused) return dtoOf(trx, row);
    if (row.target_host) await assertTargetRate(trx, row.target_host, row.interval_seconds, row.id);
    await trx
      .updateTable('monitors')
      .set({ is_paused: false, updated_at: sql`now()` })
      .where('id', '=', row.id)
      .execute();
    await syncPauseRows(trx, [row.id]); // stays open while an admin suspension lasts
    await resetMonitorState(trx, row.id);
    return dtoOf(trx, await findOwned(trx, userId, row.id));
  });
}

export async function deleteMonitor(db: Db, userId: string, id: string, requestId: string | null): Promise<void> {
  if (!isUuid(id)) throw notFound();
  await db.transaction().execute(async (trx) => {
    await lockSuspensions(trx); // before the row lock, the order admin actions use
    const deleted = await trx
      .deleteFrom('monitors')
      .where('id', '=', id)
      .where('user_id', '=', userId)
      .returning(['id', 'target_host'])
      .executeTakeFirst();
    if (!deleted) throw notFound();
    // A freed slot brings back the oldest monitor a plan change suspended.
    const overQuota = await trx
      .selectFrom('monitors')
      .select('id')
      .where('user_id', '=', userId)
      .where('suspended_reason', '=', 'over_quota')
      .executeTakeFirst();
    if (overQuota) await refreshSuspensions(trx, [userId]);
    await recordAudit(trx, {
      actorId: userId,
      action: 'monitor.delete',
      targetType: 'monitor',
      targetId: id,
      requestId,
      details: { host: deleted.target_host },
    });
  });
}
