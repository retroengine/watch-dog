import type { AddressInfo } from 'node:net';
import { randomUUID } from 'node:crypto';
import { parseKeyRing, saveDoctorReport, serveMetrics } from '@watchdog/core';
import { createDb, type Db } from '@watchdog/db';
import { createTestDatabase, type TestDatabase } from '@watchdog/db/testing';
import { startMockTarget, type MockTarget } from '@watchdog/mock-target';
import { MAX_BODY_BYTES } from '@watchdog/probe';
import { DOCTOR_CHECKS, type DoctorCheck } from '@watchdog/shared';
import { sql } from 'kysely';
import pino from 'pino';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { HostRateLimiter } from './engine/host-rate';
import { RedirectBudget } from './engine/redirect-budget';
import { HostLimiter, Limiter } from './engine/limiter';
import { runOnce } from './engine/scheduler';
import { ALWAYS_HEALTHY, newStats } from './engine/types';
import { createWorkerMetrics } from './metrics';

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

let testDb: TestDatabase;
let db: Db;
let target: MockTarget;

beforeAll(async () => {
  testDb = await createTestDatabase(inject('templateDatabaseUrl'));
  db = createDb(testDb.url).db;
  target = await startMockTarget({ httpsPorts: false });
});
afterAll(async () => {
  await target.close();
  await db.destroy();
  await testDb.drop();
});

async function dueMonitor(userId: string, path: string): Promise<void> {
  await db
    .insertInto('monitors')
    .values({
      id: randomUUID(),
      user_id: userId,
      name: 'metrics',
      type: 'http',
      url: target.url(path),
      target_host: '127.0.0.1',
      config: JSON.stringify({}),
      interval_seconds: 300,
      next_check_at: sql<Date>`now() - interval '1 second'`,
    })
    .execute();
}

describe('worker /metrics', () => {
  it('exports every metric of section M11 with only fixed labels, never ids, hosts or URLs', async () => {
    const userId = randomUUID();
    await sql`INSERT INTO "user" (id, name, email, "emailVerified") VALUES (${userId}, 'M', ${`${userId}@test.example`}, true)`.execute(
      db,
    );
    await dueMonitor(userId, '/ok');
    await dueMonitor(userId, '/status/503');
    const failures = Object.fromEntries(DOCTOR_CHECKS.map((c) => [c, 0])) as Record<DoctorCheck, number>;
    await saveDoctorReport(db, {
      ranAt: new Date().toISOString(),
      failures: { ...failures, overdue_monitors: 2 },
      samples: {},
    });

    const limiter = new Limiter(10);
    const metrics = createWorkerMetrics(db, {
      inFlight: () => limiter.max - limiter.available,
      canaryHealthy: () => true,
    });
    await runOnce({
      db,
      keys: parseKeyRing(`t:${Buffer.alloc(32, 1).toString('base64')}`, 't'),
      probe: {
        resolver: { resolve4: () => Promise.reject(new Error('no dns')), resolve6: () => Promise.resolve([]) },
        policy: { allowPrivateTargets: true, allowAnyPort: true, blockedHosts: new Set() },
        userAgent: 'WatchdogBot/test',
        maxBodyBytes: MAX_BODY_BYTES,
      },
      limiter,
      hostLimiter: new HostLimiter(2),
      hostRate: new HostRateLimiter(1000),
      redirectRate: new RedirectBudget(1000),
      logger: pino({ level: 'silent' }),
      region: 'test',
      stats: newStats(),
      metrics: metrics.engine,
      health: ALWAYS_HEALTHY,
    });
    metrics.notifier.delivery('email', 'sent', 1800);
    metrics.notifier.delivery('webhook', 'retry');

    const server = await serveMetrics(metrics.registry, 0, '127.0.0.1');
    try {
      const { port } = server.address() as AddressInfo;
      const body = await (await fetch(`http://127.0.0.1:${port}/metrics`)).text();
      for (const name of [
        'watchdog_checks_total',
        'watchdog_check_duration_seconds',
        'watchdog_schedule_lag_seconds',
        'watchdog_checks_in_flight',
        'watchdog_stale_results_total',
        'watchdog_canary_healthy',
        'watchdog_alert_deliveries_total',
        'watchdog_alert_latency_seconds',
        'watchdog_outbox_pending',
        'watchdog_doctor_failures',
        'nodejs_eventloop_lag_p99_seconds',
      ]) {
        expect(body).toContain(`# TYPE ${name}`);
      }
      expect(body).toContain('watchdog_checks_total{result="ok",reason="none"} 1');
      expect(body).toContain('watchdog_checks_total{result="fail",reason="status"} 1');
      expect(body).toContain('watchdog_doctor_failures{check="overdue_monitors"} 2');
      expect(body).toContain('watchdog_alert_deliveries_total{channel="email",status="sent"} 1');
      expect(body).toContain('watchdog_canary_healthy 1');
      expect(body).not.toMatch(UUID);
      expect(body).not.toMatch(/https?:\/\//);
      expect(body).not.toContain('127.0.0.1');
    } finally {
      server.close();
    }
  });
});
