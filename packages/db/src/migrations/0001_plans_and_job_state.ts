import { sql, type Kysely } from 'kysely';

// Section 10.3. Append-only once on main: fix mistakes with a new migration.
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    CREATE TABLE plans (
      id                    TEXT PRIMARY KEY,
      name                  TEXT NOT NULL,
      max_monitors          INT  NOT NULL CHECK (max_monitors >= 0),
      min_interval_seconds  INT  NOT NULL CHECK (min_interval_seconds >= 30),
      max_status_pages      INT  NOT NULL CHECK (max_status_pages >= 0),
      channel_types         TEXT[] NOT NULL,
      raw_retention_days    INT  NOT NULL,
      rollup_retention_days INT  NOT NULL,
      updated_at            TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `.execute(db);

  await sql`
    INSERT INTO plans (id, name, max_monitors, min_interval_seconds, max_status_pages,
                       channel_types, raw_retention_days, rollup_retention_days)
    VALUES ('free', 'Free', 20, 300, 1,
            ARRAY['email', 'telegram', 'discord', 'slack', 'webhook', 'push'], 30, 365)
  `.execute(db);

  // Small key-value store for jobs: rollup watermarks, last run times.
  await sql`
    CREATE TABLE job_state (
      name       TEXT PRIMARY KEY,
      value      JSONB NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `.execute(db);
}
