import { randomBytes, randomInt, randomUUID } from 'node:crypto';
import type { Db, DB } from '@watchdog/db';
import {
  AppError,
  type AlertFeedbackInfoDto,
  type ChannelDto,
  type ChannelType,
  type CreateChannelInput,
  type CreatedChannelDto,
  type TelegramLinkDto,
  type UpdateChannelInput,
} from '@watchdog/shared';
import { sql, type Selectable } from 'kysely';
import { recordAudit } from '../accounts/audit';
import { verifyLink, type KeyRing } from '../crypto';
import { isUuid } from '../monitors/types';
import { assertHostNotBlocked } from '../admin/blocked-hosts';
import { assertTargetAllowed, hostOf, type TargetPolicy } from '../targets';
import { displayFor, isChannelType, sealChannelConfig, type ChannelConfig } from './config';

export type ChannelRow = Selectable<DB['alert_channels']>;
export type ChannelDeps = { db: Db; keys: KeyRing; targetPolicy: TargetPolicy };

/** Channels per account. Enough for every team setup we know; a bound on what one account can create. */
export const MAX_CHANNELS = 20;
/** Unused Telegram link codes per account at once. */
const MAX_OPEN_LINK_CODES = 5;
const LINK_CODE_TTL_MS = 10 * 60_000;
// No 0/O or 1/I: the code may be read aloud or typed by hand.
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

const notFound = () => new AppError('NOT_FOUND', 'Channel not found');

export function toChannelDto(row: ChannelRow): ChannelDto {
  return {
    id: row.id,
    type: isChannelType(row.type) ? row.type : 'email',
    label: row.label,
    display: row.display,
    verifiedAt: row.verified_at?.toISOString() ?? null,
    enabled: row.enabled,
    health: row.health === 'broken' ? 'broken' : 'ok',
    consecutiveFailures: row.consecutive_failures,
    lastError: row.last_error,
    createdAt: row.created_at.toISOString(),
  };
}

export async function listChannels(db: Db, userId: string): Promise<ChannelDto[]> {
  const rows = await db
    .selectFrom('alert_channels')
    .selectAll()
    .where('user_id', '=', userId)
    .orderBy('created_at')
    .execute();
  return rows.map(toChannelDto);
}

async function findOwned(db: Db, userId: string, id: string): Promise<ChannelRow> {
  if (!isUuid(id)) throw notFound();
  return db
    .selectFrom('alert_channels')
    .selectAll()
    .where('id', '=', id)
    .where('user_id', '=', userId)
    .executeTakeFirstOrThrow(notFound);
}

/** Locks the profile row (serialising quota checks, section 16.5) and checks plan and count. */
export async function assertMayAddChannel(trx: Db, userId: string, type: ChannelType): Promise<void> {
  const plan = await trx
    .selectFrom('profiles')
    .innerJoin('plans', 'plans.id', 'profiles.plan_id')
    .select('plans.channel_types')
    .where('profiles.user_id', '=', userId)
    .forUpdate('profiles')
    .executeTakeFirstOrThrow(() => new AppError('NOT_FOUND', 'Not found'));
  if (!plan.channel_types.includes(type)) {
    throw new AppError('CHANNEL_TYPE_NOT_IN_PLAN', `Your plan doesn't include ${type} channels.`);
  }
  const { count } = await trx
    .selectFrom('alert_channels')
    .select((eb) => eb.fn.countAll<number>().as('count'))
    .where('user_id', '=', userId)
    .executeTakeFirstOrThrow();
  if (count >= MAX_CHANNELS) throw new AppError('QUOTA_EXCEEDED', `You can have up to ${MAX_CHANNELS} channels.`);
}

export async function insertChannel(
  trx: Db,
  keys: KeyRing,
  values: { userId: string; label: string; config: ChannelConfig; verified: boolean },
): Promise<ChannelRow> {
  // The id is made here because it is part of the config's encryption context.
  const id = randomUUID();
  return trx
    .insertInto('alert_channels')
    .values({
      id,
      user_id: values.userId,
      type: values.config.type,
      label: values.label,
      config_encrypted: sealChannelConfig(keys, id, values.config),
      display: displayFor(values.config),
      verified_at: values.verified ? sql<Date>`now()` : null,
    })
    .returningAll()
    .executeTakeFirstOrThrow();
}

/**
 * Creates an email, Discord, Slack or webhook channel (section M7 step 1). It starts unverified and can't
 * be attached to monitors until a test proves it works. A webhook gets a signing secret generated here and
 * returned once. A webhook URL is a user-supplied address like any monitor target, so it passes the same
 * target rules; the notifier's requests go through the probe's guard as well.
 */
export async function createChannel(
  deps: ChannelDeps,
  userId: string,
  accountEmail: string,
  input: CreateChannelInput,
  requestId: string | null,
): Promise<CreatedChannelDto> {
  let config: ChannelConfig;
  let secret: string | undefined;
  switch (input.type) {
    case 'email':
      config = { type: 'email', address: input.address };
      break;
    case 'discord':
    case 'slack':
      config = { type: input.type, webhookUrl: input.webhookUrl };
      break;
    case 'webhook': {
      const url = assertTargetAllowed(input.url, deps.targetPolicy);
      await assertHostNotBlocked(deps.db, hostOf(url));
      secret = `whsec_${randomBytes(24).toString('base64url')}`;
      config = { type: 'webhook', url: url.href, secret };
      break;
    }
  }
  // The account's own address is already verified by sign-up (section M7 step 1).
  const verified = config.type === 'email' && config.address.toLowerCase() === accountEmail.toLowerCase();

  const row = await deps.db.transaction().execute(async (trx) => {
    await assertMayAddChannel(trx, userId, input.type);
    const created = await insertChannel(trx, deps.keys, { userId, label: input.label, config, verified });
    await recordAudit(trx, {
      actorId: userId,
      action: 'channel.create',
      targetType: 'channel',
      targetId: created.id,
      requestId,
      details: { type: created.type },
    });
    return created;
  });
  return secret ? { ...toChannelDto(row), secret } : toChannelDto(row);
}

/**
 * The default "Account email" channel, created verified in the same transaction as the profile, so every
 * account starts with one working channel exactly once (deleting it doesn't bring it back).
 */
export async function createAccountEmailChannel(trx: Db, keys: KeyRing, userId: string, email: string): Promise<void> {
  await insertChannel(trx, keys, {
    userId,
    label: 'Account email',
    config: { type: 'email', address: email },
    verified: true,
  });
}

export async function updateChannel(
  db: Db,
  userId: string,
  id: string,
  patch: UpdateChannelInput,
  requestId: string | null,
): Promise<ChannelDto> {
  const row = await findOwned(db, userId, id);
  const updated = await db.transaction().execute(async (trx) => {
    const next = await trx
      .updateTable('alert_channels')
      .set({
        ...(patch.label !== undefined && { label: patch.label }),
        ...(patch.enabled !== undefined && { enabled: patch.enabled }),
      })
      .where('id', '=', row.id)
      .where('user_id', '=', userId)
      .returningAll()
      .executeTakeFirstOrThrow(notFound);
    await recordAudit(trx, {
      actorId: userId,
      action: 'channel.update',
      targetType: 'channel',
      targetId: row.id,
      requestId,
      details: { ...(patch.enabled !== undefined && { enabled: patch.enabled }) },
    });
    return next;
  });
  return toChannelDto(updated);
}

export async function deleteChannel(db: Db, userId: string, id: string, requestId: string | null): Promise<void> {
  const row = await findOwned(db, userId, id);
  await db.transaction().execute(async (trx) => {
    await trx.deleteFrom('alert_channels').where('id', '=', row.id).where('user_id', '=', userId).execute();
    await recordAudit(trx, {
      actorId: userId,
      action: 'channel.delete',
      targetType: 'channel',
      targetId: row.id,
      requestId,
      details: { type: row.type },
    });
  });
}

/** Every id must be the caller's (else 404, like any other user's resource) and verified (else 422). */
export async function assertOwnedVerifiedChannels(trx: Db, userId: string, ids: readonly string[]): Promise<void> {
  if (ids.length === 0) return;
  if (!ids.every(isUuid)) throw notFound();
  const rows = await trx
    .selectFrom('alert_channels')
    .select(['id', 'verified_at'])
    .where('user_id', '=', userId)
    .where('id', 'in', ids)
    .execute();
  if (rows.length !== new Set(ids).size) throw notFound();
  if (rows.some((r) => r.verified_at === null)) {
    throw new AppError('CHANNEL_NOT_VERIFIED', 'Send a test to this channel and confirm it before using it.');
  }
}

/** The verified, enabled channels new monitors get when the request names none (section M7 step 1). */
export async function defaultChannelIds(trx: Db, userId: string): Promise<string[]> {
  const rows = await trx
    .selectFrom('alert_channels')
    .select('id')
    .where('user_id', '=', userId)
    .where('verified_at', 'is not', null)
    .where('enabled', '=', true)
    .orderBy('created_at')
    .limit(20)
    .execute();
  return rows.map((r) => r.id);
}

/** Replaces a monitor's channels. The caller has checked the monitor is the user's. */
export async function replaceMonitorChannels(trx: Db, monitorId: string, ids: readonly string[]): Promise<void> {
  await trx.deleteFrom('monitor_channels').where('monitor_id', '=', monitorId).execute();
  const unique = [...new Set(ids)];
  if (unique.length > 0) {
    await trx
      .insertInto('monitor_channels')
      .values(unique.map((channelId) => ({ monitor_id: monitorId, channel_id: channelId })))
      .execute();
  }
}

/** Channel ids per monitor, for monitor DTOs. */
export async function channelIdsByMonitor(db: Db, monitorIds: readonly string[]): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  if (monitorIds.length === 0) return out;
  const rows = await db
    .selectFrom('monitor_channels')
    .innerJoin('alert_channels', 'alert_channels.id', 'monitor_channels.channel_id')
    .select(['monitor_channels.monitor_id', 'monitor_channels.channel_id'])
    .where('monitor_channels.monitor_id', 'in', monitorIds)
    .orderBy('alert_channels.created_at')
    .execute();
  for (const r of rows) {
    const list = out.get(r.monitor_id) ?? [];
    list.push(r.channel_id);
    out.set(r.monitor_id, list);
  }
  return out;
}

/** PUT /monitors/:id/channels: choose which channels alert for this monitor. */
export async function setMonitorChannels(
  db: Db,
  userId: string,
  monitorId: string,
  channelIds: readonly string[],
): Promise<{ channelIds: string[] }> {
  if (!isUuid(monitorId)) throw new AppError('NOT_FOUND', 'Not found');
  await db.transaction().execute(async (trx) => {
    await trx
      .selectFrom('monitors')
      .select('id')
      .where('id', '=', monitorId)
      .where('user_id', '=', userId)
      .forUpdate()
      .executeTakeFirstOrThrow(() => new AppError('NOT_FOUND', 'Not found'));
    await assertOwnedVerifiedChannels(trx, userId, channelIds);
    await replaceMonitorChannels(trx, monitorId, channelIds);
  });
  return { channelIds: (await channelIdsByMonitor(db, [monitorId])).get(monitorId) ?? [] };
}

/**
 * Step 1 of Telegram linking (section M7 step 8): a one-time code, valid for 10 minutes, inside a t.me
 * link. The user presses Start in Telegram; the notifier's poller sees "/start <code>" and creates the
 * channel. Telegram chats are only ever created this way, so a chat id can't be typed in.
 */
export async function createTelegramLink(
  db: Db,
  userId: string,
  options: { label: string; botUsername: string; now?: Date },
): Promise<TelegramLinkDto> {
  const now = options.now ?? new Date();
  const code = Array.from({ length: 8 }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]).join('');
  const expiresAt = new Date(now.getTime() + LINK_CODE_TTL_MS);
  await db.transaction().execute(async (trx) => {
    await assertMayAddChannel(trx, userId, 'telegram');
    const { count } = await trx
      .selectFrom('telegram_link_codes')
      .select((eb) => eb.fn.countAll<number>().as('count'))
      .where('user_id', '=', userId)
      .where('used_at', 'is', null)
      .where('expires_at', '>', now)
      .executeTakeFirstOrThrow();
    if (count >= MAX_OPEN_LINK_CODES) {
      throw new AppError('RATE_LIMITED', 'Use one of your open Telegram links, or wait 10 minutes.');
    }
    await trx
      .insertInto('telegram_link_codes')
      .values({ code, user_id: userId, label: options.label, expires_at: expiresAt })
      .execute();
  });
  return { url: `https://t.me/${options.botUsername}?start=${code}`, code, expiresAt: expiresAt.toISOString() };
}

export type TelegramLinkOutcome = { ok: true; channelId: string } | { ok: false; reason: 'invalid' | 'limit' };

/**
 * Step 4 of Telegram linking, run by the notifier's poller. Marking the code used and creating the channel
 * happen in one transaction, and `used_at IS NULL` in the UPDATE means a code works exactly once, even if
 * the same "/start" message is processed twice.
 */
export async function linkTelegramChat(
  db: Db,
  keys: KeyRing,
  code: string,
  chatId: string,
  now = new Date(),
): Promise<TelegramLinkOutcome> {
  if (!/^[A-Z0-9]{8}$/.test(code) || !/^-?\d{1,20}$/.test(chatId)) return { ok: false, reason: 'invalid' };
  return db.transaction().execute(async (trx) => {
    const used = await trx
      .updateTable('telegram_link_codes')
      .set({ used_at: now })
      .where('code', '=', code)
      .where('used_at', 'is', null)
      .where('expires_at', '>', now)
      .returning(['user_id', 'label'])
      .executeTakeFirst();
    if (!used) return { ok: false, reason: 'invalid' } as const;
    try {
      await assertMayAddChannel(trx, used.user_id, 'telegram');
    } catch {
      return { ok: false, reason: 'limit' } as const;
    }
    const row = await insertChannel(trx, keys, {
      userId: used.user_id,
      label: used.label,
      config: { type: 'telegram', chatId },
      verified: true,
    });
    await recordAudit(trx, {
      actorId: used.user_id,
      action: 'channel.create',
      targetType: 'channel',
      targetId: row.id,
      details: { type: 'telegram' },
    });
    return { ok: true, channelId: row.id } as const;
  });
}

const badLink = () => new AppError('LINK_CODE_EXPIRED', 'This link is invalid or has expired.');

/** POST from the email verification page: the signed link proves the address received our test email. */
export async function verifyChannelByToken(
  db: Db,
  signingSecret: string,
  token: string,
  now = new Date(),
): Promise<{ label: string }> {
  const channelId = verifyLink(signingSecret, 'verify_channel', token, now);
  if (!channelId || !isUuid(channelId)) throw badLink();
  const row = await db
    .updateTable('alert_channels')
    .set({ verified_at: sql<Date>`coalesce(verified_at, now())` })
    .where('id', '=', channelId)
    .where('type', '=', 'email')
    .returning('label')
    .executeTakeFirst();
  if (!row) throw badLink();
  return { label: row.label };
}

/** What the feedback page shows before the user presses a button. A GET: it never changes anything. */
export async function alertFeedbackInfo(
  db: Db,
  signingSecret: string,
  token: string,
  now = new Date(),
): Promise<AlertFeedbackInfoDto> {
  const deliveryId = verifyLink(signingSecret, 'feedback', token, now);
  if (!deliveryId || !isUuid(deliveryId)) throw badLink();
  const row = await db
    .selectFrom('alert_deliveries as d')
    .innerJoin('alert_events as e', 'e.id', 'd.event_id')
    .innerJoin('monitors as m', 'm.id', 'e.monitor_id')
    .select(['e.kind', 'm.name', 'd.useful'])
    .where('d.id', '=', deliveryId)
    .executeTakeFirst();
  if (!row) throw badLink();
  return { kind: row.kind, monitorName: row.name, useful: row.useful };
}

/** The POST behind "Was this alert useful?". Email scanners open links, but they don't press buttons. */
export async function recordAlertFeedback(
  db: Db,
  signingSecret: string,
  token: string,
  useful: boolean,
  now = new Date(),
): Promise<void> {
  const deliveryId = verifyLink(signingSecret, 'feedback', token, now);
  if (!deliveryId || !isUuid(deliveryId)) throw badLink();
  const result = await db
    .updateTable('alert_deliveries')
    .set({ useful })
    .where('id', '=', deliveryId)
    .executeTakeFirst();
  if (Number(result.numUpdatedRows) === 0) throw badLink();
}
