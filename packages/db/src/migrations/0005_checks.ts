import { sql, type Kysely } from 'kysely';

// Section 10.7. Daily UTC partitions, no default partition: a missing partition fails loudly, and the
// partitions job keeps a week ready. No foreign key: rows age out with their partition.
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    CREATE TABLE checks (
      monitor_id     UUID NOT NULL,
      checked_at     TIMESTAMPTZ NOT NULL,
      ok             BOOLEAN NOT NULL,
      slow           BOOLEAN NOT NULL DEFAULT FALSE,
      failure_reason TEXT,
      status_code    SMALLINT,
      total_ms       INT,
      dns_ms         INT,
      connect_ms     INT,
      tls_ms         INT,
      server_ms      INT,
      download_ms    INT,
      response_bytes INT,
      redirect_count SMALLINT,
      resolved_ip    INET,
      tls_version    TEXT,
      error_message  TEXT CHECK (length(error_message) <= 500),
      region         TEXT NOT NULL DEFAULT 'primary',
      PRIMARY KEY (monitor_id, checked_at)
    ) PARTITION BY RANGE (checked_at)
  `.execute(db);

  // `day::timestamp AT TIME ZONE 'UTC'` makes bounds UTC midnight whatever the session's zone;
  // `day::timestamptz` would silently use the session's zone (section 16.5).
  await sql`
    CREATE FUNCTION ensure_checks_partition(day DATE) RETURNS void LANGUAGE plpgsql AS $$
    DECLARE
      part_name TEXT := format('checks_%s', to_char(day, 'YYYYMMDD'));
    BEGIN
      EXECUTE format(
        'CREATE TABLE IF NOT EXISTS %I PARTITION OF checks FOR VALUES FROM (%L) TO (%L)',
        part_name,
        (day::timestamp AT TIME ZONE 'UTC'),
        ((day + 1)::timestamp AT TIME ZONE 'UTC'));
    END $$
  `.execute(db);

  await sql`
    SELECT ensure_checks_partition(d::date)
    FROM generate_series((now() AT TIME ZONE 'UTC')::date - 1,
                         (now() AT TIME ZONE 'UTC')::date + 7,
                         interval '1 day') AS d
  `.execute(db);
}
