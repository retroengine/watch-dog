import type { KeyRing, MonitorRow, Verdict } from '@watchdog/core';
import type { Db } from '@watchdog/db';
import type { ProbeDeps, ProbeResult } from '@watchdog/probe';
import type { Logger } from 'pino';
import type { HostRateLimiter } from './host-rate';
import type { HostLimiter, Limiter } from './limiter';

export type ClaimedMonitor = MonitorRow & { due_at: Date };

export type CheckOutcome = {
  startedAt: Date;
  result: ProbeResult;
  verdict: Verdict;
  learnedHeadFallback: boolean;
};

/** Plain counters until prom-client arrives in M11. */
export type EngineStats = { checks: number; staleResults: number; deferred: number; scheduleLagMs: number[] };

export type EngineDeps = {
  db: Db;
  keys: KeyRing;
  probe: ProbeDeps;
  limiter: Limiter;
  hostLimiter: HostLimiter;
  hostRate: HostRateLimiter;
  logger: Logger;
  region: string;
  stats: EngineStats;
  /** How long a claim lasts before another engine may take the monitor (default 120 s). */
  leaseSeconds?: number;
  random?: () => number;
};

export function newStats(): EngineStats {
  return { checks: 0, staleResults: 0, deferred: 0, scheduleLagMs: [] };
}
