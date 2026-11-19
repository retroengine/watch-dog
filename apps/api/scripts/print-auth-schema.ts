// Prints the SQL Better Auth needs, compiled against an empty scratch database (section 10.4).
// Review it, then paste it into a new migration. Only options that change the schema matter here;
// keep them in step with src/auth.ts.
// Usage: pnpm --filter @watchdog/api auth:schema   (needs DATABASE_URL pointing at a server you can create databases on)
import { randomUUID } from 'node:crypto';
import { getMigrations } from 'better-auth/db/migration';
import pg from 'pg';

const base = process.env.DATABASE_URL;
if (!base) throw new Error('DATABASE_URL is not set');
const name = `auth_schema_${randomUUID().replaceAll('-', '')}`;
const admin = new pg.Client({ connectionString: base });
await admin.connect();
await admin.query(`CREATE DATABASE ${name} TEMPLATE template0`);
const url = new URL(base);
url.pathname = `/${name}`;
const pool = new pg.Pool({ connectionString: url.toString() });
try {
  const { compileMigrations } = await getMigrations({
    database: pool,
    emailAndPassword: { enabled: true },
    rateLimit: { enabled: true, storage: 'database' },
  });
  console.log(await compileMigrations());
} finally {
  await pool.end();
  await admin.query(`DROP DATABASE ${name}`);
  await admin.end();
}
