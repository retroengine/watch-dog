import type { IncidentSnapshot, KeyRing, MaintenanceCheck, MonitorRow, Verdict } from '@watchdog/core';
import type { Db } from '@watchdog/db';
import type { ProbeDeps, Timings, TlsInfo } from '@watchdog/probe';
import type { Logger } from 'pino';
import type { HostRateLimiter } from './host-rate';
import type { HostLimiter, Limiter } from './limiter';
import type { RedirectBudget } from './redirect-budget';

export type ClaimedMonitor = MonitorRow & { due_at: Date };

/** Whether an admin blocked a host or a parent domain. Synchronous, so the probe's redirect hook can ask. */
export type BlockedHostList = { isBlocked: (host: string) => boolean };

/**
 * What a check observed, whatever its type, in the shape check rows, summaries and alerts record. An HTTP
 * check fills all of it; a TCP check has timings and an address; a missed heartbeat has nothing.
 */
export type CheckFacts = {
  statusCode: number | null;
  timings: Partial<Timings>;
  /** Bytes received on the wire. */
  wireBytes: number | null;
  redirectCount: number;
  remoteAddress: string | null;
  tls: TlsInfo | null;
};

export const NO_FACTS: CheckFacts = {
  statusCode: null,
  timings: {},
  wireBytes: null,
  redirectCount: 0,
  remoteAddress: null,
  tls: null,
};

export type CheckOutcome = {
  startedAt: Date;
  facts: CheckFacts;
  verdict: Verdict;
  learnedHeadFallback: boolean;
  /** For failures: the response details an incident keeps, already redacted. Null for successes. */
  snapshot: IncidentSnapshot | null;
};

/** Whether Watchdog's own network looks healthy (section M6 step 7). */
export type HealthGate = { isHealthy: () => boolean; stop: () => void };

/** No canaries configured: trust every result. */
export const ALWAYS_HEALTHY: HealthGate = { isHealthy: () => true, stop: () => {} };

/** One schedule-lag sample: when the check started (epoch ms) and how late it was. */
export type LagSample = { at: number; ms: number };

/**
 * In-process counters the tests read and the dead man's switch decides on. The Prometheus metrics
 * (`metrics`) are separate, because they only ever go up and can't answer "in the last minute?".
 */
export type EngineStats = {
  checks: number;
  staleResults: number;
  deferred: number;
  /** The last 1,000 samples. */
  lag: LagSample[];
  /** When the loop last claimed successfully: epoch ms. */
  lastLoopAt: number | null;
};

/** Prometheus hooks (section M11 step 2); absent in most tests. */
export type EngineMetrics = {
  observeLag(ms: number): void;
  checkRecorded(outcome: CheckOutcome): void;
  staleResult(): void;
};

export type EngineDeps = {
  db: Db;
  keys: KeyRing;
  probe: ProbeDeps;
  limiter: Limiter;
  hostLimiter: HostLimiter;
  hostRate: HostRateLimiter;
  /**
   * A separate per-host budget for redirect hops, with a per-account share (section M11, ADR 0014).
   * Separate so redirect traffic, which no admission check approved, can never use up the budget
   * admitted monitors rely on.
   */
  redirectRate: RedirectBudget;
  /** Admin-blocked hosts, for refusing redirect hops to them; absent in most tests. */
  blockedHosts?: BlockedHostList;
  logger: Logger;
  region: string;
  stats: EngineStats;
  metrics?: EngineMetrics;
  /** The engine health gate; network failures don't count while it says unhealthy. */
  health: HealthGate;
  /** The maintenance hook (core's isInMaintenance unless a test replaces it). */
  isInMaintenance?: MaintenanceCheck;
  /** How long a claim lasts before another engine may take the monitor (default 120 s). */
  leaseSeconds?: number;
  random?: () => number;
};

export function newStats(): EngineStats {
  return { checks: 0, staleResults: 0, deferred: 0, lag: [], lastLoopAt: null };
}
