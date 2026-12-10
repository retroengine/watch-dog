// Section M12 step 8: migrations run as a deploy step, before the new containers start, never on app start
// (several containers would race, and a failed migration would crash-loop the app).
// Production: `docker compose -f compose.prod.yaml run --rm api node apps/api/dist/migrate.js`
import { migrateToLatest } from '@watchdog/db';

const url = process.env.DATABASE_URL;
if (!url) {
  console.error('DATABASE_URL is not set');
  process.exit(2);
}
try {
  const results = await migrateToLatest(url);
  for (const r of results) console.log(`${r.status}: ${r.migrationName}`);
  if (results.length === 0) console.log('database is up to date');
} catch (error) {
  console.error('migration failed:', error);
  process.exitCode = 1;
}
