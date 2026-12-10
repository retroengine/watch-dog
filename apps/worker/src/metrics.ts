import { readDoctorReport } from '@watchdog/core';
import type { Db } from '@watchdog/db';
import { DOCTOR_CHECKS, FAILURE_REASONS, type FailureReason } from '@watchdog/shared';
import { sql } from 'kysely';
import { collectDefaultMetrics, Counter, Gauge, Histogram, Registry } from 'prom-client';
import type { CheckOutcome, EngineMetrics } from './engine/types';
import type { NotifierMetrics } from './notifier/notifier';

/** pg.Pool's counters, for the database connections panel. */
export type PoolStats = { totalCount: number; idleCount: number; waitingCount: number };

/** Read at scrape time, from whichever roles run in this process. */
export type MetricsSources = {
  inFlight?: () => number;
  concurrency?: () => number;
  canaryHealthy?: () => boolean;
  pool?: PoolStats;
};

/** Connections in this process's pool: total, idle, and requests waiting for one. */
export function poolGauge(registry: Registry, pool: () => PoolStats | undefined): Gauge<'state'> {
  return new Gauge({
    name: 'watchdog_db_pool_connections',
    help: 'Database pool connections by state',
    labelNames: ['state'] as const,
    registers: [registry],
    collect() {
      const p = pool();
      if (!p) return;
      this.set({ state: 'total' }, p.totalCount);
      this.set({ state: 'idle' }, p.idleCount);
      this.set({ state: 'waiting' }, p.waitingCount);
    },
  });
}

const REASONS = new Set<string>(FAILURE_REASONS);

/** A scrape must never wait on a slow database: after 2 s the gauge keeps its last value. */
async function withinTwoSeconds<T>(work: Promise<T>): Promise<T | null> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), 2000);
  });
  try {
    return await Promise.race([work, timeout]);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The worker's metrics (section M11 step 2). Labels are small fixed sets: a result, a failure reason from
 * FAILURE_REASONS, a channel type, a delivery status, a doctor check. Never a user, monitor, host or URL.
 */
export function createWorkerMetrics(db: Db, sources: MetricsSources = {}) {
  const registry = new Registry();
  const registers = [registry];
  collectDefaultMetrics({ register: registry });

  const checks = new Counter({
    name: 'watchdog_checks_total',
    help: 'Checks recorded, by result and failure reason',
    labelNames: ['result', 'reason'] as const,
    registers,
  });
  const checkDuration = new Histogram({
    name: 'watchdog_check_duration_seconds',
    help: 'Time a check took, connection to last byte',
    buckets: [0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30, 60],
    registers,
  });
  const scheduleLag = new Histogram({
    name: 'watchdog_schedule_lag_seconds',
    help: 'How late a check started after it was due',
    buckets: [0.1, 0.5, 1, 2, 5, 10, 30, 60, 120, 300],
    registers,
  });
  new Gauge({
    name: 'watchdog_checks_in_flight',
    help: 'Checks running now',
    registers,
    collect() {
      this.set(sources.inFlight?.() ?? 0);
    },
  });
  new Gauge({
    name: 'watchdog_engine_concurrency',
    help: 'Checks the engine may run at once (ENGINE_CONCURRENCY)',
    registers,
    collect() {
      this.set(sources.concurrency?.() ?? 0);
    },
  });
  poolGauge(registry, () => sources.pool);
  const staleResults = new Counter({
    name: 'watchdog_stale_results_total',
    help: 'Results thrown away because the claim had moved on',
    registers,
  });
  new Gauge({
    name: 'watchdog_canary_healthy',
    help: '1 while the engine health gate trusts network failures, 0 while it ignores them',
    registers,
    collect() {
      this.set(sources.canaryHealthy ? Number(sources.canaryHealthy()) : 1);
    },
  });
  const deliveries = new Counter({
    name: 'watchdog_alert_deliveries_total',
    help: 'Alert delivery attempts, by channel type and outcome',
    labelNames: ['channel', 'status'] as const,
    registers,
  });
  const alertLatency = new Histogram({
    name: 'watchdog_alert_latency_seconds',
    help: 'Delivery sent minus incident confirmed',
    labelNames: ['channel'] as const,
    buckets: [1, 2, 5, 10, 30, 60, 120, 300, 900, 3600],
    registers,
  });
  new Gauge({
    name: 'watchdog_outbox_pending',
    help: 'Alert deliveries waiting or being sent',
    registers,
    async collect() {
      const rows = await withinTwoSeconds(
        sql<{
          n: number;
        }>`SELECT count(*)::int AS n FROM alert_deliveries WHERE status IN ('pending', 'sending')`.execute(db),
      );
      if (rows?.rows[0]) this.set(rows.rows[0].n);
    },
  });
  new Gauge({
    name: 'watchdog_doctor_failures',
    help: "Rows breaking each guarantee at the doctor's last run",
    labelNames: ['check'] as const,
    registers,
    async collect() {
      const report = await withinTwoSeconds(readDoctorReport(db));
      if (!report) return;
      for (const check of DOCTOR_CHECKS) this.set({ check }, report.failures[check] ?? 0);
    },
  });

  const engine: EngineMetrics = {
    observeLag: (ms) => scheduleLag.observe(Math.max(0, ms) / 1000),
    checkRecorded: (outcome: CheckOutcome) => {
      const reason: FailureReason | 'none' = outcome.verdict.ok ? 'none' : outcome.verdict.reason;
      checks.inc({
        result: outcome.verdict.ok ? 'ok' : 'fail',
        reason: REASONS.has(reason) || reason === 'none' ? reason : 'unknown',
      });
      const totalMs = outcome.result.timings.totalMs;
      if (typeof totalMs === 'number') checkDuration.observe(totalMs / 1000);
    },
    staleResult: () => staleResults.inc(),
  };
  const notifier: NotifierMetrics = {
    delivery: (channel, status, latencyMs) => {
      deliveries.inc({ channel, status });
      if (latencyMs !== undefined) alertLatency.observe({ channel }, Math.max(0, latencyMs) / 1000);
    },
  };
  return { registry, engine, notifier, sources };
}

export type WorkerMetrics = ReturnType<typeof createWorkerMetrics>;
