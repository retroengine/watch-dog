import {
  ALERTS_CHANNEL,
  hostOf,
  isHostBlocked,
  openChannelConfig,
  recordAudit,
  renderAlert,
  renderChannelBroken,
  renderChannelTest,
  renderSummary,
  signLink,
  TEST_RUNS_CHANNEL,
  toEmail,
  withFeedback,
  type AlertKind,
  type AlertMessage,
  type AlertPayload,
  type ChannelConfig,
  type KeyRing,
} from '@watchdog/core';
import { listen, type Db } from '@watchdog/db';
import type { ChannelTestResult } from '@watchdog/shared';
import { sql } from 'kysely';
import type { Logger } from 'pino';
import { Limiter } from '../engine/limiter';
import { sendTo, type Outgoing, type SenderDeps, type SendResult, type WebhookEvent } from './channels';
import { MAX_ATTEMPTS, retryDelayMs } from './retry';

const BLOCKED_WEBHOOK = "The webhook's site is blocked on Watchdog.";

/** Prometheus hooks (section M11 step 2). `latencyMs`: sent minus incident confirmed, for sent deliveries. */
export type NotifierMetrics = {
  delivery(channel: string, status: 'sent' | 'retry' | 'failed' | 'skipped', latencyMs?: number): void;
};

export type NotifierDeps = {
  db: Db;
  keys: KeyRing;
  logger: Logger;
  senders: SenderDeps;
  appUrl: string;
  signingSecret: string;
  random?: () => number;
  /** Messages per channel per hour (section M7 step 3). */
  maxPerHour?: number;
  metrics?: NotifierMetrics;
};

/** Three or more `down` (or `recovered`) deliveries for one channel in a batch become one summary. */
export const SUMMARY_FROM = 3;
/** Final failures in a row after which a channel is marked broken (guarantee 11). */
export const BROKEN_AFTER = 3;
const BATCH = 50;
/** Deliveries one channel may take from one claim, so one busy channel can't fill a batch. */
const PER_CHANNEL = 20;
/** Channels delivered at once by one notifier. */
const PARALLEL_CHANNELS = 20;
const LEASE = '60 seconds';

type Claimed = { id: string; attempts: number };

type Delivery = {
  id: string;
  attempts: number;
  channelId: string;
  kind: AlertKind;
  payload: AlertPayload;
  eventAt: Date;
  userId: string;
  timezone: string;
  channel: { type: string; label: string; enabled: boolean; verified: boolean; configEncrypted: string };
};

type Message = { deliveries: Delivery[]; out: Outgoing };

const WEBHOOK_EVENTS: Record<AlertKind, string> = {
  down: 'monitor.down',
  recovered: 'monitor.recovered',
  reminder: 'monitor.still_down',
  ssl_expiring: 'certificate.expiring',
  slow: 'monitor.slow',
  domain_expiring: 'domain.expiring',
};

/**
 * The notifier role (section M7, concept 28): delivers every outbox row at least once. Claim a batch with
 * SKIP LOCKED and a lease, commit; send with no transaction open; record each outcome in a new short
 * transaction. Retries, rate limits, summaries and channel health live here, not in the adapters.
 */
export function createNotifier(deps: NotifierDeps) {
  const maxPerHour = deps.maxPerHour ?? 30;
  const random = deps.random ?? Math.random;
  const pool = new Limiter(PARALLEL_CHANNELS);
  /** Channels this notifier is sending to right now; never claimed again until they finish. */
  const busy = new Set<string>();

  /**
   * The plan's claim (step 2): due rows, plus rows whose sender died mid-send (lease expired), at most
   * PER_CHANNEL per channel and none for channels already in flight here. The due conditions are repeated
   * on the locked rows: if another notifier claimed a row after this statement's snapshot, re-checking the
   * locked row's latest version drops it instead of claiming it twice.
   */
  async function claim(): Promise<Claimed[]> {
    const { rows } = await sql<Claimed>`
      WITH ranked AS (
        SELECT id, next_attempt_at,
               row_number() OVER (PARTITION BY channel_id ORDER BY next_attempt_at, id) AS rn
        FROM alert_deliveries
        WHERE ((status = 'pending' AND next_attempt_at <= now())
            OR (status = 'sending' AND locked_until < now()))
          AND NOT (channel_id = ANY(${[...busy]}::uuid[]))
      ),
      due AS (
        SELECT a.id FROM alert_deliveries a
        JOIN ranked r ON r.id = a.id
        WHERE r.rn <= ${PER_CHANNEL}
          AND ((a.status = 'pending' AND a.next_attempt_at <= now())
            OR (a.status = 'sending' AND a.locked_until < now()))
        ORDER BY r.next_attempt_at
        LIMIT ${BATCH}
        FOR UPDATE OF a SKIP LOCKED
      )
      UPDATE alert_deliveries AS d
      SET status = 'sending', locked_until = now() + ${LEASE}::interval, attempts = d.attempts + 1
      FROM due
      WHERE d.id = due.id
      RETURNING d.id, d.attempts
    `.execute(deps.db);
    return rows;
  }

  async function load(claimed: Claimed[]): Promise<Delivery[]> {
    const ids = claimed.map((c) => c.id);
    const rows = await deps.db
      .selectFrom('alert_deliveries as d')
      .innerJoin('alert_events as e', 'e.id', 'd.event_id')
      .innerJoin('alert_channels as c', (join) =>
        join.onRef('c.id', '=', 'd.channel_id').onRef('c.user_id', '=', 'e.user_id'),
      )
      .leftJoin('profiles as p', 'p.user_id', 'e.user_id')
      .select([
        'd.id',
        'd.attempts',
        'd.channel_id',
        'e.kind',
        'e.payload',
        'e.created_at',
        'e.user_id',
        'p.timezone',
        'c.type',
        'c.label',
        'c.enabled',
        'c.verified_at',
        'c.config_encrypted',
      ])
      .where('d.id', 'in', ids)
      .execute();
    return rows.map((r) => ({
      id: r.id,
      attempts: r.attempts,
      channelId: r.channel_id,
      kind: r.kind as AlertKind,
      payload: r.payload as AlertPayload, // written only by enqueueAlert
      eventAt: r.created_at,
      userId: r.user_id,
      timezone: r.timezone ?? 'UTC',
      channel: {
        type: r.type,
        label: r.label,
        enabled: r.enabled,
        verified: r.verified_at !== null,
        configEncrypted: r.config_encrypted,
      },
    }));
  }

  const feedbackUrl = (deliveryId: string) =>
    `${deps.appUrl}/links/feedback?token=${signLink(deps.signingSecret, 'feedback', deliveryId)}`;

  function webhookEvent(d: Delivery): WebhookEvent {
    const p = d.payload;
    return {
      event: WEBHOOK_EVENTS[d.kind],
      deliveryId: d.id,
      occurredAt: d.eventAt.toISOString(),
      monitor: p.monitor,
      ...(p.incident && { incident: { ...p.incident, message: p.check?.message ?? null } }),
      ...(p.certificate && { certificate: p.certificate }),
      ...(p.slow && { slow: p.slow }),
      ...(p.domain && { domain: p.domain }),
    };
  }

  function single(d: Delivery): Message {
    const message = renderAlert(d.kind, d.payload, { timeZone: d.timezone, appUrl: deps.appUrl, at: d.eventAt });
    return { deliveries: [d], out: { message: withFeedback(message, feedbackUrl(d.id)), webhook: webhookEvent(d) } };
  }

  /** One channel's deliveries as messages, oldest first, with floods of down/recovered summarised. */
  function messagesFor(list: Delivery[], type: string): Message[] {
    const sorted = [...list].sort((a, b) => a.eventAt.getTime() - b.eventAt.getTime());
    const messages: Message[] = [];
    const summarised = new Set<string>();
    // Webhooks are read by programs, which want every event; people want one message per flood.
    if (type !== 'webhook') {
      for (const kind of ['down', 'recovered'] as const) {
        const group = sorted.filter((d) => d.kind === kind);
        if (group.length < SUMMARY_FROM) continue;
        const first = group[0]!;
        const message = renderSummary(
          kind,
          group.map((d) => d.payload.monitor.name),
          deps.appUrl,
        );
        messages.push({
          deliveries: group,
          out: { message: withFeedback(message, feedbackUrl(first.id)), webhook: webhookEvent(first) },
        });
        for (const d of group) summarised.add(d.id);
      }
    }
    for (const d of sorted) if (!summarised.has(d.id)) messages.push(single(d));
    return messages.sort((a, b) => a.deliveries[0]!.eventAt.getTime() - b.deliveries[0]!.eventAt.getTime());
  }

  /**
   * Updates only rows still in `sending` with the attempt number we claimed. If our lease ran out and
   * another notifier re-claimed a delivery, its attempt number moved on, and our late result is ignored.
   */
  const fenced = (list: readonly { id: string; attempts: number }[]) =>
    sql`(d.id, d.attempts) IN (SELECT * FROM unnest(${list.map((d) => d.id)}::uuid[], ${list.map((d) => d.attempts)}::int[]))
        AND d.status = 'sending'`;

  async function markSkipped(list: readonly Delivery[], reason: string): Promise<void> {
    if (list.length === 0) return;
    await sql`
      UPDATE alert_deliveries AS d SET status = 'skipped', last_error = ${reason}, locked_until = NULL
      WHERE ${fenced(list)}
    `.execute(deps.db);
    for (const d of list) deps.metrics?.delivery(d.channel.type, 'skipped');
  }

  /** Records one message's outcome for all its deliveries, and the channel's health, in one transaction. */
  async function record(channelId: string, list: Delivery[], result: SendResult, now = new Date()): Promise<void> {
    type Broken = { userId: string; label: string; error: string };
    const retried = new Set<string>();
    const becameBroken = await deps.db.transaction().execute(async (trx): Promise<Broken | null> => {
      if (result.ok) {
        await sql`
          UPDATE alert_deliveries AS d
          SET status = 'sent', sent_at = ${now}, locked_until = NULL, last_error = NULL,
              latency_ms = greatest(0, round(extract(epoch FROM (${now}::timestamptz - e.created_at)) * 1000))::int
          FROM alert_events e
          WHERE e.id = d.event_id AND ${fenced(list)}
        `.execute(trx);
        await trx
          .updateTable('alert_channels')
          .set({ consecutive_failures: 0, health: 'ok', last_error: null })
          .where('id', '=', channelId)
          .execute();
        return null;
      }
      const error = result.error.slice(0, 500);
      const retry: { d: Delivery; at: Date }[] = [];
      const final: Delivery[] = [];
      for (const d of list) {
        const delay = result.permanent ? null : retryDelayMs(d.attempts, result.retryAfterMs, random);
        if (delay === null) final.push(d);
        else retry.push({ d, at: new Date(now.getTime() + delay) });
      }
      for (const r of retry) retried.add(r.d.id);
      if (retry.length > 0) {
        await sql`
          UPDATE alert_deliveries AS d
          SET status = 'pending', locked_until = NULL, last_error = ${error},
              next_attempt_at = r.at
          FROM unnest(${retry.map((r) => r.d.id)}::uuid[], ${retry.map((r) => r.at.toISOString())}::timestamptz[]) AS r(id, at)
          WHERE d.id = r.id AND ${fenced(retry.map((r) => r.d))}
        `.execute(trx);
      }
      if (final.length > 0) {
        await sql`
          UPDATE alert_deliveries AS d SET status = 'failed', locked_until = NULL, last_error = ${error}
          WHERE ${fenced(final)}
        `.execute(trx);
        // A push subscription the browser dropped: stop sending there, and say why on the channels page.
        if (result.disableChannel) {
          await trx.updateTable('alert_channels').set({ enabled: false }).where('id', '=', channelId).execute();
        }
        // One failed message is one strike, however many deliveries it carried.
        const channel = await trx
          .updateTable('alert_channels')
          .set((eb) => ({
            consecutive_failures: eb('consecutive_failures', '+', 1),
            last_error: error,
            health: sql<string>`CASE WHEN consecutive_failures + 1 >= ${BROKEN_AFTER} THEN 'broken' ELSE health END`,
          }))
          .where('id', '=', channelId)
          .returning(['user_id', 'label', 'health', 'consecutive_failures'])
          .executeTakeFirst();
        if (channel && channel.health === 'broken' && channel.consecutive_failures === BROKEN_AFTER) {
          await recordAudit(trx, {
            actorId: null,
            action: 'channel.broken',
            targetType: 'channel',
            targetId: channelId,
            details: { error },
          });
          return { userId: channel.user_id, label: channel.label, error };
        }
      }
      return null;
    });
    // Counted after the commit, so a rolled-back outcome is never reported.
    for (const d of list) {
      if (result.ok) deps.metrics?.delivery(d.channel.type, 'sent', now.getTime() - d.eventAt.getTime());
      else deps.metrics?.delivery(d.channel.type, retried.has(d.id) ? 'retry' : 'failed');
    }
    if (becameBroken) await tellOwner(channelId, becameBroken);
  }

  /**
   * Guarantee 11: the owner hears about a broken channel through another route, by email to the account
   * address, after the commit (no network inside a transaction). If the broken channel is that very
   * address, email can't help; the dashboard banner is the signal.
   */
  async function tellOwner(channelId: string, broken: { userId: string; label: string; error: string }) {
    try {
      const user = await deps.db.selectFrom('user').select('email').where('id', '=', broken.userId).executeTakeFirst();
      if (!user) return;
      const row = await deps.db
        .selectFrom('alert_channels')
        .select(['id', 'type', 'config_encrypted'])
        .where('id', '=', channelId)
        .executeTakeFirst();
      if (row?.type === 'email') {
        const config = openChannelConfig(deps.keys, row);
        if (config.type === 'email' && config.address.toLowerCase() === user.email.toLowerCase()) return;
      }
      const email = toEmail(renderChannelBroken(broken.label, broken.error, deps.appUrl));
      await deps.senders.mailer.sendAlertEmail(user.email, email.subject, { text: email.text, html: email.html });
    } catch (err) {
      deps.logger.error({ err, channelId }, 'telling the owner about a broken channel failed');
    }
  }

  /** Messages this channel sent in the last hour. A summary marks several rows with one sent_at: one message. */
  async function sentLastHour(channelId: string): Promise<number> {
    const { rows } = await sql<{ n: number }>`
      SELECT count(DISTINCT sent_at)::int AS n FROM alert_deliveries
      WHERE channel_id = ${channelId} AND status = 'sent' AND sent_at > now() - interval '1 hour'
    `.execute(deps.db);
    return rows[0]?.n ?? 0;
  }

  /**
   * Renews the lease on deliveries we are about to send and returns the ids still ours. A delivery that
   * waited past its lease may have been claimed by another notifier; sending it here too would duplicate it.
   */
  async function renewLease(list: readonly Delivery[]): Promise<Set<string>> {
    if (list.length === 0) return new Set();
    const { rows } = await sql<{ id: string }>`
      UPDATE alert_deliveries AS d SET locked_until = now() + ${LEASE}::interval
      WHERE ${fenced(list)}
      RETURNING d.id
    `.execute(deps.db);
    return new Set(rows.map((r) => r.id));
  }

  async function webhookHostBlocked(config: ChannelConfig): Promise<boolean> {
    return config.type === 'webhook' && isHostBlocked(deps.db, hostOf(new URL(config.url)));
  }

  async function deliverChannel(channelId: string, claimed: Delivery[]): Promise<void> {
    const owned = await renewLease(claimed);
    const list = claimed.filter((d) => owned.has(d.id));
    if (list.length === 0) return;
    const channel = list[0]!.channel;
    if (!channel.enabled) return markSkipped(list, 'The channel is disabled');
    if (!channel.verified) return markSkipped(list, 'The channel is not verified');
    const exhausted = list.filter((d) => d.attempts > MAX_ATTEMPTS);
    if (exhausted.length > 0)
      await record(channelId, exhausted, { ok: false, permanent: true, error: 'Gave up after repeated attempts' });
    const live = list.filter((d) => d.attempts <= MAX_ATTEMPTS);
    if (live.length === 0) return;

    let config: ChannelConfig;
    try {
      config = openChannelConfig(deps.keys, {
        id: channelId,
        type: channel.type,
        config_encrypted: channel.configEncrypted,
      });
    } catch {
      return record(channelId, live, { ok: false, permanent: true, error: 'The channel settings could not be read' });
    }
    // Blocking a host stops webhooks to it too, not only monitors (section M11 step 1).
    if (await webhookHostBlocked(config)) return markSkipped(live, BLOCKED_WEBHOOK);

    const messages = messagesFor(live, config.type);
    let allowance = maxPerHour - (await sentLastHour(channelId));
    for (const [index, m] of messages.entries()) {
      if (allowance <= 0) {
        await markSkipped(m.deliveries, `Over the limit of ${maxPerHour} messages per hour for this channel`);
        continue;
      }
      const remaining = messages.slice(index).flatMap((x) => x.deliveries);
      const stillOurs = await renewLease(remaining);
      const deliveries = m.deliveries.filter((d) => stillOurs.has(d.id));
      if (deliveries.length === 0) continue;
      allowance--;
      const result = await sendTo(config, { ...m.out }, deps.senders);
      if (!result.ok) {
        // The channel is failing: the rest of this pass gets the same outcome without being sent, so a dead
        // or hanging endpoint costs one timeout per pass, and the failure is one strike, not one per message.
        const rest = messages.slice(index + 1).flatMap((x) => x.deliveries.filter((d) => stillOurs.has(d.id)));
        await record(channelId, [...deliveries, ...rest], result);
        return;
      }
      await record(channelId, deliveries, result);
    }
  }

  /** Loads a claim and groups it by channel; deliveries that can't be loaded are failed at once. */
  async function prepare(claimed: Claimed[]): Promise<Map<string, Delivery[]>> {
    const loaded = await load(claimed);
    // A delivery whose channel or event vanished, or whose channel isn't the event owner's, is never sent.
    const missing = claimed.filter((c) => !loaded.some((d) => d.id === c.id));
    if (missing.length > 0) {
      await sql`
        UPDATE alert_deliveries AS d SET status = 'failed', last_error = 'The channel is no longer available', locked_until = NULL
        WHERE ${fenced(missing)}
      `.execute(deps.db);
    }
    const byChannel = new Map<string, Delivery[]>();
    for (const d of loaded) byChannel.set(d.channelId, [...(byChannel.get(d.channelId) ?? []), d]);
    return byChannel;
  }

  /** Delivers one channel's share in the pool; one failing channel never stops the others. */
  function startChannel(channelId: string, list: Delivery[]): Promise<void> {
    busy.add(channelId);
    return pool
      .run(() => deliverChannel(channelId, list))
      .catch((err: unknown) => deps.logger.error({ err, channelId }, 'delivering to a channel failed'))
      .finally(() => busy.delete(channelId));
  }

  /** Claims one batch and delivers all of it before returning. For tests; the loop uses pump(). */
  async function runOnce(): Promise<number> {
    const claimed = await claim();
    if (claimed.length === 0) return 0;
    await Promise.all([...(await prepare(claimed))].map(([channelId, list]) => startChannel(channelId, list)));
    return claimed.length;
  }

  // Channel tests (step 9): the same adapters, a test message, and verification on success.

  type ClaimedTest = { id: string; user_id: string; input: unknown };
  const testPool = new Limiter(5);

  async function claimTests(limit: number): Promise<ClaimedTest[]> {
    if (limit <= 0) return [];
    const { rows } = await sql<ClaimedTest>`
      UPDATE test_runs SET status = 'running', started_at = now()
      WHERE id IN (
        SELECT id FROM test_runs WHERE status = 'queued' AND kind = 'channel'
        ORDER BY created_at LIMIT ${limit}
        FOR UPDATE SKIP LOCKED
      )
      RETURNING id, user_id, input
    `.execute(deps.db);
    return rows;
  }

  /** Claims queued channel tests and runs them all before returning. For tests; the loop uses pump(). */
  async function runChannelTestsOnce(limit = 5): Promise<number> {
    const runs = await claimTests(limit);
    await Promise.all(runs.map((run) => testChannel(run)));
    return runs.length;
  }

  async function testChannel(run: { id: string; user_id: string; input: unknown }): Promise<void> {
    let result: ChannelTestResult;
    try {
      result = await sendTest(run);
    } catch (err) {
      deps.logger.error({ err, testRunId: run.id }, 'channel test failed');
      result = { ok: false, message: 'The test could not be run' };
    }
    await deps.db
      .updateTable('test_runs')
      .set({ status: 'done', result: JSON.stringify(result), finished_at: sql`now()` })
      .where('id', '=', run.id)
      .where('status', '=', 'running')
      .execute();
  }

  async function sendTest(run: { id: string; user_id: string; input: unknown }): Promise<ChannelTestResult> {
    const channelId = (run.input as { channelId?: unknown } | null)?.channelId;
    const row =
      typeof channelId === 'string'
        ? await deps.db
            .selectFrom('alert_channels')
            .selectAll()
            .where('id', '=', channelId)
            .where('user_id', '=', run.user_id)
            .executeTakeFirst()
        : undefined;
    if (!row) return { ok: false, message: 'The channel no longer exists.' };
    const config = openChannelConfig(deps.keys, row);
    if (await webhookHostBlocked(config)) return { ok: false, message: BLOCKED_WEBHOOK };
    const verifyUrl =
      config.type === 'email' && row.verified_at === null
        ? `${deps.appUrl}/links/verify-channel?token=${signLink(deps.signingSecret, 'verify_channel', row.id)}`
        : null;
    const message: AlertMessage = renderChannelTest(row.label, verifyUrl);
    const sent = await sendTo(
      config,
      {
        message,
        webhook: { event: 'test', deliveryId: run.id, occurredAt: new Date().toISOString(), text: message.title },
      },
      deps.senders,
    );
    if (!sent.ok) return { ok: false, message: sent.error };
    // A test that gets through proves the channel works: verified (email waits for its link), healthy again.
    await deps.db
      .updateTable('alert_channels')
      .set({
        ...(config.type !== 'email' && { verified_at: sql<Date>`coalesce(verified_at, now())` }),
        consecutive_failures: 0,
        health: 'ok',
        last_error: null,
      })
      .where('id', '=', row.id)
      .execute();
    return {
      ok: true,
      message: verifyUrl ? 'Test email sent. Open the link in it to confirm this address.' : 'Test message delivered.',
    };
  }

  // The loop: wake on NOTIFY, poll every few seconds anyway (NOTIFY only wakes; rows are the truth).

  let stopped = false;
  let pumping = false;
  let again = false;
  const inFlight = new Set<Promise<void>>();

  /**
   * Claims while there are free channel slots, without waiting for earlier channels to finish: a slow
   * channel holds one slot, never the next claim. Each finished channel pumps again (like the test runner).
   */
  async function pump(): Promise<void> {
    if (stopped) return;
    if (pumping) {
      again = true;
      return;
    }
    pumping = true;
    try {
      do {
        again = false;
        // Channel tests run in their own small pool, so a hanging test endpoint never holds up alerts.
        for (const run of await claimTests(testPool.available)) {
          const task: Promise<void> = testPool
            .run(() => testChannel(run))
            .finally(() => {
              inFlight.delete(task);
              void pump();
            });
          inFlight.add(task);
        }
        while (!stopped && pool.available > 0) {
          const claimed = await claim();
          if (claimed.length === 0) break;
          for (const [channelId, list] of await prepare(claimed)) {
            const task: Promise<void> = startChannel(channelId, list).finally(() => {
              inFlight.delete(task);
              void pump();
            });
            inFlight.add(task);
          }
        }
      } while (again && !stopped);
    } catch (err) {
      deps.logger.error({ err }, 'notifier pass failed');
    } finally {
      pumping = false;
    }
  }

  function start(databaseUrl: string, options: { pollMs?: number } = {}) {
    const listener = listen(databaseUrl, [ALERTS_CHANNEL, TEST_RUNS_CHANNEL], () => void pump(), deps.logger, {
      onConnected: () => void pump(),
    });
    const poll = setInterval(() => void pump(), options.pollMs ?? 5000);
    void pump();
    return {
      /** Stops claiming and waits for channels in flight; unsent rows are picked up after their lease. */
      stop: async () => {
        stopped = true;
        clearInterval(poll);
        await listener.stop();
        while (pumping) await new Promise((resolve) => setTimeout(resolve, 50));
        await Promise.allSettled([...inFlight]);
      },
    };
  }

  return { runOnce, runChannelTestsOnce, start };
}
