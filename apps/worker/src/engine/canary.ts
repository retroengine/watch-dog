import { probeHttp, type ProbeDeps } from '@watchdog/probe';
import type { Logger } from 'pino';
import { ALWAYS_HEALTHY, type HealthGate } from './types';

export type CanaryOptions = {
  urls: readonly string[];
  probe: ProbeDeps;
  logger: Logger;
  /** Default once a minute: canaries are someone else's servers. */
  intervalMs?: number;
};

/**
 * The engine health gate (section M6 step 7, guarantee 12). A few well-known connectivity-check URLs are
 * fetched once a minute; if at least half of the last two rounds failed, Watchdog's own network is
 * probably the problem, and network-level failures stop counting toward thresholds until it recovers.
 * With no canaries configured, every result counts.
 */
export function startCanaries(options: CanaryOptions): HealthGate & { round: () => Promise<void> } {
  const { urls, probe, logger } = options;
  if (urls.length === 0) return { ...ALWAYS_HEALTHY, round: async () => {} };
  const recent: boolean[] = []; // the last two rounds of results
  let wasHealthy = true;

  function isHealthy(): boolean {
    return recent.length === 0 || recent.filter(Boolean).length * 2 >= recent.length;
  }

  async function round(): Promise<void> {
    const results = await Promise.all(
      urls.map((url) =>
        probeHttp({ url, method: 'GET', timeoutMs: 5000, followRedirects: true, maxRedirects: 3, headers: {} }, probe),
      ),
    );
    recent.push(...results.map((r) => r.ok && r.statusCode < 500));
    recent.splice(0, Math.max(0, recent.length - urls.length * 2));
    const healthy = isHealthy();
    if (healthy !== wasHealthy) {
      // Rare and important: an operator wants to know when the gate closes or opens.
      if (healthy) logger.info('canaries healthy again: network failures count again');
      else logger.warn('canaries failing: network failures no longer count toward thresholds');
      wasHealthy = healthy;
    }
  }

  const tick = () => void round().catch((err: unknown) => logger.warn({ err }, 'canary round failed'));
  tick();
  const timer = setInterval(tick, options.intervalMs ?? 60_000);
  return { isHealthy, round, stop: () => clearInterval(timer) };
}
