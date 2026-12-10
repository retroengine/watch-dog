import { randomUUID } from 'node:crypto';
import net from 'node:net';
import { getSiteChecks } from '@watchdog/core';
import { createDb, type Db } from '@watchdog/db';
import { createTestDatabase, type TestDatabase } from '@watchdog/db/testing';
import { startMockTarget, type MockTarget } from '@watchdog/mock-target';
import { MAX_BODY_BYTES, type ProbeDeps } from '@watchdog/probe';
import type { SecurityFinding } from '@watchdog/shared';
import { sql } from 'kysely';
import pino from 'pino';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { securityScanJob, type SiteJobDeps } from './security-scans';

let testDb: TestDatabase;
let db: Db;
let target: MockTarget;
let deps: SiteJobDeps;

beforeAll(async () => {
  testDb = await createTestDatabase(inject('templateDatabaseUrl'));
  db = createDb(testDb.url).db;
  target = await startMockTarget();
  const probe: ProbeDeps = {
    resolver: { resolve4: () => Promise.reject(new Error('no dns')), resolve6: () => Promise.resolve([]) },
    policy: { allowPrivateTargets: true, allowAnyPort: true, blockedHosts: new Set() },
    userAgent: 'WatchdogBot/test',
    maxBodyBytes: MAX_BODY_BYTES,
    extraCa: target.caPem ?? undefined,
  };
  deps = { db, logger: pino({ level: 'silent' }), probe };
});
afterAll(async () => {
  await target.close();
  await db.destroy();
  await testDb.drop();
});

const https = (port: 'good' | 'expired', path: string) => `https://127.0.0.1:${target.httpsPorts?.[port]}${path}`;

async function monitorOn(url: string): Promise<{ userId: string; id: string }> {
  const userId = randomUUID();
  await sql`INSERT INTO "user" (id, name, email, "emailVerified") VALUES (${userId}, 'S', ${`${userId}@test.example`}, true)`.execute(
    db,
  );
  const id = randomUUID();
  await db
    .insertInto('monitors')
    .values({
      id,
      user_id: userId,
      name: 'Shop',
      type: 'http',
      url,
      target_host: '127.0.0.1',
      config: JSON.stringify({}),
      interval_seconds: 300,
      next_check_at: sql<Date>`now() + interval '1 day'`,
    })
    .execute();
  return { userId, id };
}

async function gradeOf(url: string) {
  const m = await monitorOn(url);
  await securityScanJob(db, deps);
  return { ...m, checks: await getSiteChecks(db, m.userId, m.id) };
}

const failing = (findings: SecurityFinding[]) => findings.filter((f) => !f.ok).map((f) => f.check);

describe('security-headers grade', () => {
  it('gives an A with every point to a site that sends every header', async () => {
    const { checks } = await gradeOf(https('good', '/security-headers/strong'));
    expect(checks.security).toMatchObject({ grade: 'A', score: 100 });
    expect(failing(checks.security!.findings)).toEqual([]);
    expect(checks.security!.findings.every((f) => f.fix === null)).toBe(true);
  });

  it('gives a C at exactly 60 points, with a one-line fix for each miss', async () => {
    const { checks } = await gradeOf(https('good', '/security-headers/mixed'));
    expect(checks.security).toMatchObject({ grade: 'C', score: 60 });
    const misses = checks.security!.findings.filter((f) => !f.ok);
    expect(misses.map((f) => f.check)).toEqual(['Content-Security-Policy', 'Cookies', 'Software versions']);
    expect(misses[0]?.message).toBe('Only a report-only policy is set, which blocks nothing.');
    expect(misses[2]?.message).toContain('Apache/2.4.41');
    expect(misses.every((f) => typeof f.fix === 'string' && f.fix.length > 0)).toBe(true);
  });

  it('gives an F to a site with no security headers', async () => {
    const { checks } = await gradeOf(https('good', '/security-headers/none'));
    expect(checks.security?.grade).toBe('F');
  });

  it('gives an automatic F for an expired certificate, whatever the headers', async () => {
    const { checks } = await gradeOf(https('expired', '/security-headers/strong'));
    expect(checks.security?.grade).toBe('F');
    expect(checks.security?.findings[0]).toMatchObject({ check: 'HTTPS', ok: false });
  });

  it('gives an automatic F when HTTPS redirects down to plain HTTP', async () => {
    const { checks } = await gradeOf(https('good', '/downgrade'));
    expect(checks.security?.grade).toBe('F');
    expect(checks.security?.findings[0]?.check).toBe('HTTPS');
  });

  it('skips a site that is down, and tries again on a later run', async () => {
    const server = net.createServer();
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as net.AddressInfo;
    await new Promise<void>((resolve) => server.close(() => resolve()));
    const { checks } = await gradeOf(`https://127.0.0.1:${port}/`);
    expect(checks.security).toBeNull();
  });

  it('grades each site once a day, and never a paused one', async () => {
    const graded = await monitorOn(https('good', '/security-headers/strong'));
    const paused = await monitorOn(https('good', '/security-headers/strong'));
    await db.updateTable('monitors').set({ is_paused: true }).where('id', '=', paused.id).execute();
    await securityScanJob(db, deps);
    const again = await securityScanJob(db, deps);
    expect(again.graded).toBe(0);
    const rows = await db
      .selectFrom('security_scans')
      .select('monitor_id')
      .where('monitor_id', 'in', [graded.id, paused.id])
      .execute();
    expect(rows).toEqual([{ monitor_id: graded.id }]);
  });

  it("returns 404 for another user's monitor", async () => {
    const { id } = await monitorOn(https('good', '/security-headers/strong'));
    await expect(getSiteChecks(db, randomUUID(), id)).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});
