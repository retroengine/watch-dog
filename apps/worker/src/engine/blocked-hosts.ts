import { hostCandidates } from '@watchdog/core';
import type { Db } from '@watchdog/db';
import type { Logger } from 'pino';
import type { BlockedHostList } from './types';

/** Why a redirect to a blocked host was not followed, for the check result. */
export function blockedHopMessage(host: string): string {
  return `The redirect to ${host} was not followed: that site can't be monitored on Watchdog.`;
}

/** Why a redirect to a host with no budget left was not followed, for the check result. */
export function busyHopMessage(host: string): string {
  return `The redirect to ${host} was not followed: Watchdog already sends that site as many requests as it allows.`;
}

/**
 * The admin-blocked hosts in memory, reloaded every minute (section M11, abuse protection). The probe asks
 * about a redirect hop synchronously, mid-request, so it can't query the database; a block reaches redirect
 * hops within a minute. Monitors on a blocked host itself are suspended at once by the admin action.
 * `ready` resolves after the first successful load (retried every 5 s), so the engine never starts with an
 * empty list; a later failed reload keeps the last one.
 */
export function startBlockedHosts(
  db: Db,
  logger: Logger,
  intervalMs = 60_000,
): BlockedHostList & { ready: Promise<void>; reload: () => Promise<boolean>; stop: () => void } {
  let hosts = new Set<string>();
  let markReady: () => void = () => {};
  const ready = new Promise<void>((resolve) => {
    markReady = resolve;
  });
  let firstRetry: NodeJS.Timeout | undefined;

  async function reload(): Promise<boolean> {
    try {
      const rows = await db.selectFrom('blocked_hosts').select('host').execute();
      hosts = new Set(rows.map((r) => r.host));
      markReady();
      return true;
    } catch (err) {
      logger.error({ err }, 'loading blocked hosts failed; keeping the last list');
      return false;
    }
  }

  async function firstLoad(): Promise<void> {
    if (!(await reload())) firstRetry = setTimeout(() => void firstLoad(), 5000);
  }

  void firstLoad();
  const timer = setInterval(() => void reload(), intervalMs);
  timer.unref();
  return {
    isBlocked: (host) => hostCandidates(host).some((h) => hosts.has(h)),
    ready,
    reload,
    stop: () => {
      clearInterval(timer);
      clearTimeout(firstRetry);
    },
  };
}
