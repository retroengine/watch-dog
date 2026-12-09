import { parseArgs } from 'node:util';
import { rollupDays, rollupHours } from '@watchdog/core';
import { createDb } from '@watchdog/db';
import { seedChecks, type Outage } from '../checks';
import { seededRandom } from '../random';

// pnpm --filter @watchdog/seed run checks --monitor <id> --days 40 [--interval 300] [--median 250] [--seed 1]
const { values } = parseArgs({
  options: {
    monitor: { type: 'string' },
    days: { type: 'string', default: '40' },
    interval: { type: 'string', default: '300' },
    median: { type: 'string', default: '250' },
    seed: { type: 'string', default: '1' },
  },
});
if (!values.monitor) throw new Error('--monitor <id> is required');
const url = process.env.DATABASE_URL;
if (!url) throw new Error('DATABASE_URL is not set');

const HOUR = 3600_000;
const to = new Date(Math.floor(Date.now() / HOUR) * HOUR);
const from = new Date(to.getTime() - Number(values.days) * 24 * HOUR);
const seed = Number(values.seed);

// A few outages of 5 to 45 minutes, spread over the period.
const random = seededRandom(seed + 1);
const outages: Outage[] = Array.from({ length: Math.max(1, Math.round(Number(values.days) / 10)) }, () => {
  const start = from.getTime() + random() * (to.getTime() - from.getTime() - HOUR);
  return { start: new Date(start), end: new Date(start + (5 + random() * 40) * 60_000) };
});

const { db } = createDb(url, { statementTimeoutMs: 120_000 });
try {
  const checks = await seedChecks(db, {
    monitorId: values.monitor,
    from,
    to,
    intervalSeconds: Number(values.interval),
    medianMs: Number(values.median),
    outages,
    seed,
  });
  // The jobs only roll up forward from their watermark; history written behind it is rolled up here.
  await rollupHours(db, from, to);
  await rollupDays(db, from.toISOString().slice(0, 10), to.toISOString().slice(0, 10));
  console.log(`Wrote ${checks.length} checks and ${outages.length} incidents, and rolled them up.`);
} finally {
  await db.destroy();
}
