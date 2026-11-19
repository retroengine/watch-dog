import { randomUUID } from 'node:crypto';
import pg from 'pg';

export type TestDatabase = { url: string; drop: () => Promise<void> };

/**
 * A private database for one test file (section 14.2): a copy of the migrated template, made in
 * milliseconds, so test files run in parallel without seeing each other's rows.
 * `empty: true` copies template0 instead, for tests that run migrations themselves.
 */
export async function createTestDatabase(
  templateUrl: string,
  options: { empty?: boolean } = {},
): Promise<TestDatabase> {
  const templateName = options.empty ? 'template0' : new URL(templateUrl).pathname.slice(1);
  const name = `t_${randomUUID().replaceAll('-', '')}`; // generated, never user input

  const adminUrl = new URL(templateUrl);
  adminUrl.pathname = '/postgres';
  const admin = new pg.Client({ connectionString: adminUrl.toString() });
  await admin.connect();
  try {
    // PostgreSQL refuses to copy a template that has other sessions; copy one at a time.
    await admin.query('SELECT pg_advisory_lock(4242)');
    await admin.query(`CREATE DATABASE ${name} TEMPLATE ${pg.escapeIdentifier(templateName)}`);
  } finally {
    await admin.query('SELECT pg_advisory_unlock(4242)');
    await admin.end();
  }

  const url = new URL(templateUrl);
  url.pathname = `/${name}`;
  return {
    url: url.toString(),
    async drop() {
      const c = new pg.Client({ connectionString: adminUrl.toString() });
      await c.connect();
      try {
        await c.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
      } finally {
        await c.end();
      }
    },
  };
}

// Provided by vitest.global-setup.ts; declared here too so every package's typecheck knows the key.
declare module 'vitest' {
  export interface ProvidedContext {
    templateDatabaseUrl: string;
  }
}
