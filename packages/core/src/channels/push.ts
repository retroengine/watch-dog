import type { Db } from '@watchdog/db';
import { AppError, type ChannelDto, type PushSubscriptionInput } from '@watchdog/shared';
import { recordAudit } from '../accounts/audit';
import type { KeyRing } from '../crypto';
import { openChannelConfig } from './config';
import { assertMayAddChannel, insertChannel, toChannelDto } from './service';

async function lockProfile(trx: Db, userId: string): Promise<void> {
  await trx.selectFrom('profiles').select('user_id').where('user_id', '=', userId).forUpdate().executeTakeFirst();
}

/**
 * The push services a subscription may point at (section M13 F step 4). The endpoint comes from the
 * browser, so an attacker could submit any URL, and the web-push library makes its own request to it:
 * this list is the guard (the documented exception to "every request goes through the probe").
 */
const PUSH_HOSTS = new Set(['fcm.googleapis.com', 'updates.push.services.mozilla.com', 'web.push.apple.com']);
const PUSH_HOST_SUFFIXES = ['.notify.windows.com'];

/**
 * Whether web push may send to this endpoint: https on the default port, on a known push service.
 * `testOrigin` is for integration tests only (the mock push service); nothing in the environment sets it.
 */
export function isAllowedPushEndpoint(endpoint: string, testOrigin?: string): boolean {
  const url = URL.parse(endpoint);
  if (!url || url.protocol !== 'https:' || url.username || url.password) return false;
  if (testOrigin !== undefined && url.origin === testOrigin) return true;
  if (url.port !== '') return false;
  const host = url.hostname.toLowerCase();
  return (
    PUSH_HOSTS.has(host) || PUSH_HOST_SUFFIXES.some((suffix) => host.endsWith(suffix) && host.length > suffix.length)
  );
}

export type PushDeps = { db: Db; keys: KeyRing; testOrigin?: string };

/**
 * Creates a push channel for this browser (section M13 F step 3), or returns the existing one if this
 * browser already subscribed. A push subscription proves itself: only that browser can receive on it, so
 * the channel starts verified. The subscription is stored encrypted, like every channel config.
 */
export async function createPushChannel(
  deps: PushDeps,
  userId: string,
  input: PushSubscriptionInput,
  requestId: string | null,
): Promise<ChannelDto> {
  if (!isAllowedPushEndpoint(input.endpoint, deps.testOrigin)) {
    throw new AppError('VALIDATION_FAILED', 'This push service is not supported', {
      endpoint: ['Use a current version of Chrome, Edge, Firefox or Safari'],
    });
  }
  return deps.db.transaction().execute(async (trx) => {
    // Locks the user's profile, so two subscribes from one browser can't both insert. The same browser
    // subscribing again gets its channel back, not a duplicate (and not a quota error). Configs are
    // encrypted, so compare the decrypted endpoints of this user's few push channels.
    await lockProfile(trx, userId);
    const existing = await trx
      .selectFrom('alert_channels')
      .selectAll()
      .where('user_id', '=', userId)
      .where('type', '=', 'push')
      .execute();
    for (const row of existing) {
      try {
        const config = openChannelConfig(deps.keys, row);
        if (config.type === 'push' && config.endpoint === input.endpoint) {
          const updated = await trx
            .updateTable('alert_channels')
            .set({ enabled: true, health: 'ok', consecutive_failures: 0, last_error: null })
            .where('id', '=', row.id)
            .returningAll()
            .executeTakeFirstOrThrow();
          return toChannelDto(updated);
        }
      } catch {
        // an unreadable config is someone else's problem; it can't be this subscription
      }
    }
    await assertMayAddChannel(trx, userId, 'push');
    const created = await insertChannel(trx, deps.keys, {
      userId,
      label: input.label,
      config: { type: 'push', endpoint: input.endpoint, keys: input.keys },
      verified: true,
    });
    await recordAudit(trx, {
      actorId: userId,
      action: 'channel.create',
      targetType: 'channel',
      targetId: created.id,
      requestId,
      details: { type: 'push' },
    });
    return toChannelDto(created);
  });
}
