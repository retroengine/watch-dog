// Section M12 step 9: the restore drill restores last night's backup into a scratch database and runs this.
// It checks the guarantees once (read-only: no report saved, no email) and exits 1 if any is broken.
// A snapshot is frozen at backup time, so "now" defaults to now but can be set to the backup's time:
//   node apps/worker/dist/doctor.js --at 2026-12-10T02:00:00Z
import { failingChecks, runDoctor } from '@watchdog/core';
import { createDb } from '@watchdog/db';
import { parseArgs } from 'node:util';

const { values } = parseArgs({ options: { at: { type: 'string' } } });
const now = values.at ? new Date(values.at) : new Date();
const url = process.env.DATABASE_URL;
if (!url || Number.isNaN(now.getTime())) {
  console.error('usage: node apps/worker/dist/doctor.js [--at <ISO time>]   (DATABASE_URL must be set)');
  process.exit(2);
}

const { db } = createDb(url);
try {
  const report = await runDoctor(db, now);
  console.log(JSON.stringify(report, null, 2));
  const failing = failingChecks(report);
  console.log(failing.length === 0 ? 'doctor: every guarantee holds' : `doctor: broken: ${failing.join(', ')}`);
  if (failing.length > 0) process.exitCode = 1;
} catch (error) {
  console.error('doctor failed:', error);
  process.exitCode = 1;
} finally {
  await db.destroy();
}
