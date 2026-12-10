import type { Logger } from 'pino';
import type { EngineStats } from './types';

/**
 * An idle loop claims every second, and a full one as soon as a slot frees. The longest check holds a slot
 * about 60 s (a 30 s timeout, retried once as GET), so 65 s without a successful claim means the loop is
 * stuck or the database is gone, even for an engine whose every slot holds a slow check.
 */
export const MAX_LOOP_SILENCE_MS = 65_000;
/** Checks starting this late (p95 over the last minute) mean the engine is falling behind. */
export const MAX_P95_LAG_MS = 30_000;
const LAG_WINDOW_MS = 60_000;

export type PingDecision = { ping: true } | { ping: false; reason: 'loop_never_ran' | 'loop_stalled' | 'lagging' };

/**
 * Whether the engine is healthy enough to vouch for (section M11 step 5). Pure: the caller passes `now`.
 * No samples in the window is fine: nothing was due.
 */
export function decidePing(stats: Pick<EngineStats, 'lastLoopAt' | 'lag'>, now: number): PingDecision {
  if (stats.lastLoopAt === null) return { ping: false, reason: 'loop_never_ran' };
  if (now - stats.lastLoopAt > MAX_LOOP_SILENCE_MS) return { ping: false, reason: 'loop_stalled' };
  const recent = stats.lag
    .filter((s) => now - s.at <= LAG_WINDOW_MS)
    .map((s) => s.ms)
    .sort((a, b) => a - b);
  const p95 = recent[Math.ceil(recent.length * 0.95) - 1];
  if (p95 !== undefined && p95 > MAX_P95_LAG_MS) return { ping: false, reason: 'lagging' };
  return { ping: true };
}

export type DeadMansSwitchOptions = {
  url: string;
  stats: EngineStats;
  logger: Logger;
  intervalMs?: number;
  now?: () => number;
  /** Sends one ping; the default is a GET with a 10 s timeout. */
  send?: (url: string) => Promise<void>;
};

async function defaultSend(url: string): Promise<void> {
  // An address the operator configured, not a user's, so it doesn't go through the probe.
  const res = await fetch(url, { method: 'GET', signal: AbortSignal.timeout(10_000) });
  if (!res.ok) throw new Error(`heartbeat service answered ${res.status}`);
}

/**
 * The dead man's switch: once a minute, if the engine is healthy, ping EXTERNAL_HEARTBEAT_URL. The outside
 * service alerts when pings stop, which covers what nothing inside can report: the worker dead, stuck,
 * or cut off from the internet.
 */
export function startDeadMansSwitch(options: DeadMansSwitchOptions): { tick: () => Promise<void>; stop: () => void } {
  const { url, stats, logger } = options;
  const now = options.now ?? Date.now;
  const send = options.send ?? defaultSend;
  let lastReason: string | null = null;

  async function tick(): Promise<void> {
    const decision = decidePing(stats, now());
    if (!decision.ping) {
      // Once per change, not once a minute.
      if (decision.reason !== lastReason)
        logger.warn({ reason: decision.reason }, 'engine unhealthy: heartbeat withheld');
      lastReason = decision.reason;
      return;
    }
    if (lastReason !== null) logger.info('engine healthy again: heartbeat resumed');
    lastReason = null;
    try {
      await send(url);
    } catch (err) {
      // Never the error itself: its message can contain the URL, whose path is the service's secret token.
      const { name, code } = err as { name?: unknown; code?: unknown };
      logger.warn({ error: typeof name === 'string' ? name : 'Error', code }, 'heartbeat ping failed');
    }
  }

  const timer = setInterval(() => void tick(), options.intervalMs ?? 60_000);
  return { tick, stop: () => clearInterval(timer) };
}
