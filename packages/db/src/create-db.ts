import { Kysely, PostgresDialect } from 'kysely';
import pg from 'pg';
import type { DB } from './schema.generated';

// BIGINT and COUNT(*) arrive as strings by default; our values fit safely in a JS number (section 16.5).
pg.types.setTypeParser(pg.types.builtins.INT8, (value) => Number(value));
// DATE would become a Date at the *process's* local midnight (a day early in IST, when printed in UTC).
// A calendar day has no time zone, so it stays the 'YYYY-MM-DD' string PostgreSQL sent.
pg.types.setTypeParser(pg.types.builtins.DATE, (value) => value);

export type CreateDbOptions = { max?: number; statementTimeoutMs?: number };

export function createDb(connectionString: string, options: CreateDbOptions = {}) {
  const pool = new pg.Pool({
    connectionString,
    max: options.max ?? 10,
    // Every session in UTC, so date_trunc and partition bounds never follow a server's local zone.
    options: `-c TimeZone=UTC -c statement_timeout=${options.statementTimeoutMs ?? 15000}`,
  });
  // An idle client losing its connection emits 'error' on the pool; without a listener that crashes the process.
  pool.on('error', () => {});
  const db = new Kysely<DB>({ dialect: new PostgresDialect({ pool }) });
  return { db, pool };
}

export type Db = Kysely<DB>;
