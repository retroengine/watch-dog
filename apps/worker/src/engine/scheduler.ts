import { setTimeout as sleep } from 'node:timers/promises';
import { applyResult, deferClaim } from './apply-result';
import { claimDueMonitors } from './claim';
import { heartbeatMissed, runHttpCheck, runTcpCheck } from './run-check';
import type { ClaimedMonitor, EngineDeps } from './types';

const MAX_CLAIM = 50;

/**
 * Checks and records one claimed monitor. Never throws: probe failures are results, and database errors
 * are logged (the lease brings the monitor back).
 */
export async function checkAndRecord(deps: EngineDeps, monitor: ClaimedMonitor): Promise<void> {
  try {
    const now = Date.now();
    const lagMs = now - new Date(monitor.due_at).getTime();
    deps.stats.lag.push({ at: now, ms: lagMs });
    if (deps.stats.lag.length > 1000) deps.stats.lag.shift();
    deps.metrics?.observeLag(lagMs);
    // A heartbeat makes no request: its claim alone means the ping is overdue.
    if (monitor.type === 'heartbeat') {
      const missed = heartbeatMissed();
      if (await applyResult(deps, monitor, missed)) {
        deps.stats.checks++;
        deps.metrics?.checkRecorded(missed);
      }
      return;
    }
    const take = deps.hostRate.tryTake(monitor.target_host ?? '');
    if (!take.ok) {
      await deferClaim(deps, monitor, take.retryAfterMs);
      return;
    }
    const outcome = monitor.type === 'tcp' ? await runTcpCheck(deps, monitor) : await runHttpCheck(deps, monitor);
    if ('hostBusy' in outcome) {
      // Two requests already in flight to this host: try again in a few seconds, without a request.
      await deferClaim(deps, monitor, 5000 + (deps.random ?? Math.random)() * 5000);
      return;
    }
    if ('redirectDeferMs' in outcome) {
      // A redirect led to a host whose rate budget is used up: try again once it has refilled.
      await deferClaim(deps, monitor, outcome.redirectDeferMs);
      return;
    }
    if (await applyResult(deps, monitor, outcome)) {
      deps.stats.checks++;
      deps.metrics?.checkRecorded(outcome);
    }
  } catch (err) {
    deps.logger.error({ err, monitorId: monitor.id }, 'check pipeline failed');
  }
}

/** Claims one batch that fits the free concurrency and processes it fully. For tests and the loop. */
export async function runOnce(deps: EngineDeps): Promise<number> {
  const claimed = await claimDueMonitors(deps.db, Math.min(deps.limiter.available, MAX_CLAIM), deps.leaseSeconds);
  await Promise.all(claimed.map((m) => deps.limiter.run(() => checkAndRecord(deps, m))));
  return claimed.length;
}

async function sleepUnlessAborted(ms: number, signal: AbortSignal): Promise<void> {
  try {
    await sleep(ms, undefined, { signal });
  } catch {
    // aborted: the loop condition ends it
  }
}

/**
 * The engine loop (section M5 step 3): claim what fits the free concurrency, run each check in the
 * background, sleep a second when nothing more is due. On abort, stop claiming and let running checks
 * finish (up to 35 s).
 */
export async function runScheduler(deps: EngineDeps, signal: AbortSignal): Promise<void> {
  const inFlight = new Set<Promise<void>>();
  while (!signal.aborted) {
    const free = Math.min(deps.limiter.available, MAX_CLAIM);
    if (free <= 0) {
      // Every slot is busy: wait for one to free up (or a second). Without an await here the loop
      // would spin forever, blocking the event loop so no check could ever finish.
      // lastLoopAt is not refreshed here: a loop whose slots never free up is stuck, and the dead man's
      // switch must stop vouching for it. A freed slot leads to a claim, which refreshes it.
      await Promise.race([deps.limiter.whenSlotFreed(), sleepUnlessAborted(1000, signal)]);
      continue;
    }
    let claimed: ClaimedMonitor[];
    try {
      claimed = await claimDueMonitors(deps.db, free, deps.leaseSeconds);
      deps.stats.lastLoopAt = Date.now(); // the dead man's switch vouches only for a loop that reaches the database
    } catch (err) {
      deps.logger.error({ err }, 'claim failed; backing off');
      await sleepUnlessAborted(5000, signal);
      continue;
    }
    for (const monitor of claimed) {
      const task = deps.limiter.run(() => checkAndRecord(deps, monitor));
      inFlight.add(task);
      void task.finally(() => inFlight.delete(task));
    }
    if (claimed.length < free) await sleepUnlessAborted(1000, signal); // nothing else is due yet
  }
  // Graceful shutdown: let running checks finish, up to 35 s, then return at once.
  const grace = new AbortController();
  await Promise.race([Promise.allSettled([...inFlight]), sleepUnlessAborted(35_000, grace.signal)]);
  grace.abort();
}
