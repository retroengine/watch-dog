import { sql, type Kysely } from 'kysely';

// Section 10.10. Hourly and daily summaries of raw checks (section M8 steps 4 and 5), kept after the raw
// partitions are dropped. Histograms hold 14 counts, one per latency bucket (section 8.5); the CHECK makes a
// changed bucket list fail loudly instead of mixing old and new histograms.
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    CREATE TABLE check_rollups_hourly (
      monitor_id       UUID NOT NULL REFERENCES monitors (id) ON DELETE CASCADE,
      hour             TIMESTAMPTZ NOT NULL,
      total            INT NOT NULL,
      failed           INT NOT NULL,
      slow             INT NOT NULL,
      sum_ms           BIGINT NOT NULL,
      min_ms           INT,
      max_ms           INT,
      latency_hist     INT[] NOT NULL CHECK (cardinality(latency_hist) = 14),
      apdex_satisfied  INT NOT NULL,
      apdex_tolerating INT NOT NULL,
      PRIMARY KEY (monitor_id, hour)
    )
  `.execute(db);

  await sql`
    CREATE TABLE check_rollups_daily (
      monitor_id       UUID NOT NULL REFERENCES monitors (id) ON DELETE CASCADE,
      day              DATE NOT NULL,
      total            INT NOT NULL,
      failed           INT NOT NULL,
      slow             INT NOT NULL,
      sum_ms           BIGINT NOT NULL,
      min_ms           INT,
      max_ms           INT,
      latency_hist     INT[] NOT NULL CHECK (cardinality(latency_hist) = 14),
      apdex_satisfied  INT NOT NULL,
      apdex_tolerating INT NOT NULL,
      PRIMARY KEY (monitor_id, day)
    )
  `.execute(db);

  // Retention deletes by age across all monitors; the primary keys lead with monitor_id.
  await sql`CREATE INDEX check_rollups_hourly_hour_idx ON check_rollups_hourly (hour)`.execute(db);
  await sql`CREATE INDEX check_rollups_daily_day_idx ON check_rollups_daily (day)`.execute(db);
  await sql`CREATE INDEX test_runs_created_idx ON test_runs (created_at)`.execute(db);
}
