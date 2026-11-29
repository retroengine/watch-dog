// Makes a user admin and writes an audit row (section M3 step 8). There is no API to become admin.
// Usage: pnpm --filter @watchdog/api make-admin you@example.in
import { setRoleByEmail } from '@watchdog/core';
import { createDb } from '@watchdog/db';

const email = process.argv[2];
const url = process.env.DATABASE_URL;
if (!email || !url) {
  console.error('usage: pnpm --filter @watchdog/api make-admin <email>   (DATABASE_URL must be set)');
  process.exit(2);
}
const { db } = createDb(url);
try {
  const userId = await setRoleByEmail(db, email, 'admin', null);
  console.log(`${email} (${userId}) is now an admin`);
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  await db.destroy();
}
