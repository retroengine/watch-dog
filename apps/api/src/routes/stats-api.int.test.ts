import { bucketIndex, rollupDays, rollupHours, WATERMARKS } from '@watchdog/core';
import { seedChecks, type SeededCheck } from '@watchdog/seed';
import type { MonitorStatsDto } from '@watchdog/shared';
import type { Agent } from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createSignedInAgent } from '../test/sign-in';
import { APP_URL, createTestApp, type TestApp } from '../test/test-app';

let t: TestApp;
beforeAll(async () => {
  t = await createTestApp();
});
afterAll(() => t.close());

const HOUR = 3600_000;
const DAY = 24 * HOUR;

async function signedInMonitor(): Promise<{ agent: Agent; userId: string; monitorId: string }> {
  const { agent, userId } = await createSignedInAgent(t);
  await agent.patch('/api/v1/me').set('origin', APP_URL).send({ timezone: 'Asia/Kolkata' });
  const res = await agent
    .post('/api/v1/monitors')
    .set('origin', APP_URL)
    .send({ name: 'Shop homepage', type: 'http', url: 'https://shop.example/' });
  expect(res.status).toBe(201);
  return { agent, userId, monitorId: res.body.id as string };
}

async function setWatermark(name: string, until: string) {
  await t.db.deleteFrom('job_state').where('name', '=', name).execute();
  await t.db
    .insertInto('job_state')
    .values({ name, value: JSON.stringify({ until }) })
    .execute();
}

/**
 * Forty days of five-minute checks, an hour-long outage two hours ago and a 30-minute one three days ago,
 * rolled up the way the jobs would leave it: hourly rollups until two hours ago, daily ones until that day.
 * Everything after the watermarks has to come from the newer tiers for the totals to add up.
 */
async function seededMonitor() {
  const m = await signedInMonitor();
  const now = Date.now();
  const from = new Date(Math.floor(now / HOUR) * HOUR - 40 * DAY);
  await t.db.updateTable('monitors').set({ created_at: from }).where('id', '=', m.monitorId).execute();
  const outages = [
    { start: new Date(now - 2 * HOUR), end: new Date(now - HOUR) },
    { start: new Date(now - 3 * DAY), end: new Date(now - 3 * DAY + 30 * 60_000) },
  ];
  const checks = await seedChecks(t.db, {
    monitorId: m.monitorId,
    from,
    to: new Date(now),
    intervalSeconds: 300,
    outages,
    seed: 3,
  });
  const hourlyUntil = new Date(Math.floor(now / HOUR) * HOUR - 2 * HOUR);
  await rollupHours(t.db, from, hourlyUntil);
  await setWatermark(WATERMARKS.hourly, hourlyUntil.toISOString());
  const dailyUntil = hourlyUntil.toISOString().slice(0, 10);
  await rollupDays(t.db, from.toISOString().slice(0, 10), dailyUntil);
  await setWatermark(WATERMARKS.daily, dailyUntil);
  return { ...m, checks };
}

async function stats(agent: Agent, monitorId: string, range: string) {
  const res = await agent.get(`/api/v1/monitors/${monitorId}/stats`).query({ range });
  expect(res.status).toBe(200);
  return { body: res.body as MonitorStatsDto, headers: res.headers };
}

/** PostgreSQL's percentile_cont: linear interpolation between the two closest ranks. */
function percentileCont(values: readonly number[], p: number): number {
  const s = [...values].sort((a, b) => a - b);
  const pos = p * (s.length - 1);
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return s[lo]! + (s[hi]! - s[lo]!) * (pos - lo);
}

const inside = (checks: readonly SeededCheck[], body: MonitorStatsDto) =>
  checks.filter((c) => c.checkedAt >= new Date(body.from) && c.checkedAt < new Date(body.to));

describe('GET /monitors/:id/stats', () => {
  it('answers every range with its resolution, a series and one uptime bar per local day', async () => {
    const { agent, monitorId } = await seededMonitor();
    const expected = {
      '24h': ['5m', 1],
      '7d': ['1h', 7],
      '30d': ['1h', 30],
      '90d': ['1d', 90],
      '1y': ['1d', 365],
    } as const;
    for (const [range, [resolution, days]] of Object.entries(expected)) {
      const { body, headers } = await stats(agent, monitorId, range);
      expect(body.range).toBe(range);
      expect(body.resolution).toBe(resolution);
      expect(body.timeZone).toBe('Asia/Kolkata');
      expect(body.series.length).toBeGreaterThan(0);
      // A window of N days touches N or N + 1 local days.
      expect(body.days.length - days).toBeGreaterThanOrEqual(0);
      expect(body.days.length - days).toBeLessThanOrEqual(1);
      expect(body.days.reduce((sum, d) => sum + d.downtimeMs, 0)).toBe(body.downtimeMs);
      expect(headers['cache-control']).toBe('private, max-age=30');
      if (range === '90d' || range === '1y') {
        expect(body.latency.exact).toBe(false);
        expect(body.phases).toBeNull();
        expect(body.failureReasons).toBeNull();
      } else {
        expect(body.latency.exact).toBe(true);
        expect(body.phases?.serverMs).toBeGreaterThan(0);
      }
    }
  });

  it('computes uptime, MTTR and MTBF from incidents, and latency and Apdex from the checks', async () => {
    const { agent, monitorId, checks } = await seededMonitor();

    const day = (await stats(agent, monitorId, '24h')).body;
    expect(day.incidents).toBe(1);
    expect(day.downtimeMs).toBe(HOUR);
    expect(day.observedMs).toBe(DAY);
    expect(day.uptime).toBeCloseTo(1 - 1 / 24, 10);
    expect(day.mttrMs).toBe(HOUR);
    expect(day.mtbfMs).toBeNull(); // one incident: not enough to say
    expect(day.errorBudget).toEqual({ target: 0.999, allowedMs: Math.round(0.001 * DAY), usedMs: HOUR });

    const window = inside(checks, day);
    const ok = window.filter((c) => c.ok).map((c) => c.totalMs);
    expect(day.checks).toEqual({ total: window.length, failed: window.length - ok.length, slow: 0 });
    expect(day.failureReasons).toEqual([{ reason: 'timeout', count: window.length - ok.length }]);
    expect(day.latency.p50Ms).toBe(Math.round(percentileCont(ok, 0.5)));
    expect(day.latency.p95Ms).toBe(Math.round(percentileCont(ok, 0.95)));
    expect(day.latency.p99Ms).toBeNull(); // under 1,000 samples
    const satisfied = ok.filter((ms) => ms <= 500).length;
    const tolerating = ok.filter((ms) => ms > 500 && ms <= 2000).length;
    expect(day.apdex?.score).toBeCloseTo((satisfied + tolerating / 2) / window.length, 10);
    expect(day.apdex?.thresholdMs).toBe(500);

    const week = (await stats(agent, monitorId, '7d')).body;
    expect(week.incidents).toBe(2);
    expect(week.downtimeMs).toBe(HOUR + 30 * 60_000);
    expect(week.mttrMs).toBe(45 * 60_000);
    expect(week.mtbfMs).toBe(Math.round((7 * DAY - 90 * 60_000) / 2));
    // The series is whole UTC hours, so its first point also holds the minutes before `from`.
    const firstHour = new Date(Math.floor(Date.parse(week.from) / HOUR) * HOUR);
    const inHours = checks.filter((c) => c.checkedAt >= firstHour && c.checkedAt < new Date(week.to));
    expect(week.series.reduce((sum, p) => sum + p.checks, 0)).toBe(inHours.length);

    const month = (await stats(agent, monitorId, '30d')).body;
    expect(month.latency.p99Ms).not.toBeNull(); // 8,000-odd samples
  });

  it('adds daily rollups, hourly rollups and raw checks up to every check in 90 days, p95 within a bucket', async () => {
    const { agent, monitorId, checks } = await seededMonitor();
    const { body } = await stats(agent, monitorId, '90d');
    const window = inside(checks, body);
    const ok = window.filter((c) => c.ok).map((c) => c.totalMs);
    expect(body.checks.total).toBe(window.length);
    expect(body.series.reduce((sum, p) => sum + p.checks, 0)).toBe(window.length);
    expect(body.latency.samples).toBe(ok.length);
    expect(Math.abs(bucketIndex(body.latency.p95Ms!) - bucketIndex(percentileCont(ok, 0.95)))).toBeLessThanOrEqual(1);
    // The monitor is 40 days old: observed time starts at its creation, not 90 days ago.
    expect(body.observedMs).toBeLessThan(41 * DAY);
  });

  it('returns null, not zero, when there is nothing to measure', async () => {
    const { agent, monitorId } = await signedInMonitor();
    const { body } = await stats(agent, monitorId, '24h');
    expect(body.uptime).toBe(1);
    expect(body.latency).toEqual({ p50Ms: null, p95Ms: null, p99Ms: null, samples: 0, exact: true });
    expect(body.apdex).toBeNull();
    expect(body.phases).toBeNull();
    expect(body.series).toEqual([]);
    expect(body.mttrMs).toBeNull();
  });

  it('answers 404 for another user’s monitor and rejects unknown ranges and targets', async () => {
    const { monitorId } = await signedInMonitor();
    const other = await signedInMonitor();
    const res = await other.agent.get(`/api/v1/monitors/${monitorId}/stats`);
    expect(res.status).toBe(404);
    expect((await other.agent.get('/api/v1/monitors/not-a-uuid/stats')).status).toBe(404);
    expect((await other.agent.get(`/api/v1/monitors/${other.monitorId}/stats`).query({ range: '2d' })).status).toBe(
      400,
    );
    expect((await other.agent.get(`/api/v1/monitors/${other.monitorId}/stats`).query({ target: '0.5' })).status).toBe(
      400,
    );
  });
});
