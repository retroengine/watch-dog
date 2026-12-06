import type { IncidentSnapshot, KeyRing, MaintenanceCheck, MonitorRow, Verdict } from '@watchdog/core';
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
  /** For failures: the response details an incident keeps, already redacted. Null for successes. */
  snapshot: IncidentSnapshot | null;
};

/** Whether Watchdog's own network looks healthy (section M6 step 7). */
export type HealthGate = { isHealthy: () => boolean; stop: () => void };

/** No canaries configured: trust every result. */
export const ALWAYS_HEALTHY: HealthGate = { isHealthy: () => true, stop: () => {} };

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
  /** The engine health gate; network failures don't count while it says unhealthy. */
  health: HealthGate;
  /** The maintenance hook (core's isInMaintenance unless a test replaces it). */
  isInMaintenance?: MaintenanceCheck;
  /** How long a claim lasts before another engine may take the monitor (default 120 s). */
  leaseSeconds?: number;
  random?: () => number;
};

export function newStats(): EngineStats {
  return { checks: 0, staleResults: 0, deferred: 0, scheduleLagMs: [] };
}
