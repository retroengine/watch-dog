import { sql, type Kysely } from 'kysely';

// Section 10.13. Heartbeat monitors, domain expiry, security-header scans, and the domain_expiring alert.
// Beyond the plan's SQL: a rule that every heartbeat monitor has a token and exactly one kind of schedule,
// and an index for the daily domain job.
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    ALTER TABLE monitors
      ADD COLUMN heartbeat_token          TEXT UNIQUE,
      ADD COLUMN heartbeat_period_seconds INT CHECK (heartbeat_period_seconds >= 60),
      ADD COLUMN heartbeat_grace_seconds  INT CHECK (heartbeat_grace_seconds >= 0),
      ADD COLUMN cron_expression          TEXT,
      ADD COLUMN cron_timezone            TEXT,
      ADD COLUMN last_ping_at             TIMESTAMPTZ,
      ADD COLUMN last_start_at            TIMESTAMPTZ,
      ADD COLUMN registrable_domain       TEXT,
      ADD COLUMN domain_alerted_days      INT,
      ADD CONSTRAINT monitors_heartbeat_rule CHECK (
        type <> 'heartbeat' OR (
          heartbeat_token IS NOT NULL
          AND heartbeat_grace_seconds IS NOT NULL
          AND (heartbeat_period_seconds IS NULL) <> (cron_expression IS NULL)
          AND (cron_expression IS NULL) = (cron_timezone IS NULL)
        )
      )
  `.execute(db);
  await sql`CREATE INDEX monitors_registrable_domain_idx ON monitors (registrable_domain) WHERE registrable_domain IS NOT NULL`.execute(
    db,
  );

  // The inline CHECK from 0006 is named alert_events_kind_check.
  await sql`
    ALTER TABLE alert_events
      DROP CONSTRAINT alert_events_kind_check,
      ADD CONSTRAINT alert_events_kind_check
        CHECK (kind IN ('down', 'recovered', 'reminder', 'ssl_expiring', 'slow', 'domain_expiring'))
  `.execute(db);

  await sql`
    CREATE TABLE heartbeat_pings (
      id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      monitor_id  UUID NOT NULL REFERENCES monitors (id) ON DELETE CASCADE,
      kind        TEXT NOT NULL CHECK (kind IN ('success', 'start', 'fail')),
      received_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      duration_ms INT,
      source_ip   INET,
      body        TEXT CHECK (length(body) <= 10000)
    )
  `.execute(db);
  await sql`CREATE INDEX heartbeat_pings_monitor_idx ON heartbeat_pings (monitor_id, received_at DESC)`.execute(db);

  await sql`
    CREATE TABLE domain_status (
      domain      TEXT PRIMARY KEY,
      expires_at  TIMESTAMPTZ,
      registrar   TEXT,
      rdap_server TEXT,
      status      TEXT NOT NULL CHECK (status IN ('ok', 'unsupported', 'error')),
      checked_at  TIMESTAMPTZ NOT NULL
    )
  `.execute(db);

  await sql`
    CREATE TABLE security_scans (
      monitor_id UUID NOT NULL REFERENCES monitors (id) ON DELETE CASCADE,
      scanned_at TIMESTAMPTZ NOT NULL,
      grade      TEXT NOT NULL CHECK (grade IN ('A', 'B', 'C', 'D', 'F')),
      score      INT NOT NULL CHECK (score BETWEEN 0 AND 100),
      findings   JSONB NOT NULL,
      PRIMARY KEY (monitor_id, scanned_at)
    )
  `.execute(db);
}
