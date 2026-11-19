import { migrateToLatest } from '../migrate';

const url = process.env.DATABASE_URL;
if (!url) {
  console.error('DATABASE_URL is not set (copy .env.example to .env)');
  process.exit(1);
}
try {
  const results = await migrateToLatest(url);
  for (const r of results) console.log(`${r.status}: ${r.migrationName}`);
  if (results.length === 0) console.log('database is up to date');
} catch (error) {
  console.error('migration failed:', error);
  process.exit(1);
}
