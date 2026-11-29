import { sql, type Kysely } from 'kysely';

// Section 10.6.
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    CREATE TABLE monitors (
      id                    UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id               TEXT NOT NULL REFERENCES "user" (id) ON DELETE CASCADE,
      name                  TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 100),
      type                  TEXT NOT NULL CHECK (type IN ('http', 'tcp', 'heartbeat')),
      url                   TEXT,
      target_host           TEXT,
      config                JSONB NOT NULL DEFAULT '{}'::jsonb,
      secrets_encrypted     TEXT,

      interval_seconds      INT NOT NULL CHECK (interval_seconds >= 30),
      timeout_ms            INT NOT NULL DEFAULT 10000 CHECK (timeout_ms BETWEEN 1000 AND 30000),
      failure_threshold     INT NOT NULL DEFAULT 3 CHECK (failure_threshold BETWEEN 1 AND 10),
      recovery_threshold    INT NOT NULL DEFAULT 2 CHECK (recovery_threshold BETWEEN 1 AND 10),
      retry_delay_seconds   INT NOT NULL DEFAULT 30 CHECK (retry_delay_seconds BETWEEN 10 AND 300),
      reminder_minutes      INT CHECK (reminder_minutes IN (30, 60, 360, 1440)),
      slow_threshold_ms     INT CHECK (slow_threshold_ms > 0),
      slow_alerts           BOOLEAN NOT NULL DEFAULT FALSE,
      apdex_t_ms            INT NOT NULL DEFAULT 500 CHECK (apdex_t_ms > 0),
      ssl_warn_days         INT NOT NULL DEFAULT 14 CHECK (ssl_warn_days IN (0, 7, 14, 30)),

      status                TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'up', 'down')),
      is_paused             BOOLEAN NOT NULL DEFAULT FALSE,
      suspended_reason      TEXT,
      degraded              BOOLEAN NOT NULL DEFAULT FALSE,
      consecutive_failures  INT NOT NULL DEFAULT 0,
      consecutive_successes INT NOT NULL DEFAULT 0,
      consecutive_slow      INT NOT NULL DEFAULT 0,
      first_failure_at      TIMESTAMPTZ,
      first_success_at      TIMESTAMPTZ,
      last_checked_at       TIMESTAMPTZ,
      last_status_change_at TIMESTAMPTZ,
      last_check_summary    JSONB,
      current_incident_id   UUID,
      ssl_info              JSONB,
      ssl_expires_at        TIMESTAMPTZ,
      ssl_alerted_days      INT,
      next_check_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
      claim_id              UUID,
      created_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at            TIMESTAMPTZ NOT NULL DEFAULT now(),

      CONSTRAINT monitors_target_rule CHECK (
           (type = 'http'      AND url IS NOT NULL AND target_host IS NOT NULL)
        OR (type = 'tcp'       AND url IS NULL AND target_host IS NOT NULL)
        OR (type = 'heartbeat' AND url IS NULL)
      )
    )
  `.execute(db);
  await sql`CREATE INDEX monitors_due_idx ON monitors (next_check_at) WHERE NOT is_paused AND suspended_reason IS NULL`.execute(
    db,
  );
  await sql`CREATE INDEX monitors_user_idx ON monitors (user_id, created_at)`.execute(db);
  await sql`CREATE INDEX monitors_target_host_idx ON monitors (target_host) WHERE NOT is_paused`.execute(db);

  await sql`
    CREATE TABLE monitor_pauses (
      id         BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      monitor_id UUID NOT NULL REFERENCES monitors (id) ON DELETE CASCADE,
      paused_at  TIMESTAMPTZ NOT NULL,
      resumed_at TIMESTAMPTZ,
      CHECK (resumed_at IS NULL OR resumed_at >= paused_at)
    )
  `.execute(db);
  await sql`CREATE UNIQUE INDEX monitor_pauses_one_open_uq ON monitor_pauses (monitor_id) WHERE resumed_at IS NULL`.execute(
    db,
  );

  await sql`
    CREATE TABLE test_runs (
      id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id     TEXT NOT NULL REFERENCES "user" (id) ON DELETE CASCADE,
      kind        TEXT NOT NULL CHECK (kind IN ('monitor', 'channel')),
      input       JSONB NOT NULL,
      status      TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'done', 'error')),
      result      JSONB,
      created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
      started_at  TIMESTAMPTZ,
      finished_at TIMESTAMPTZ
    )
  `.execute(db);
  await sql`CREATE INDEX test_runs_queued_idx ON test_runs (created_at) WHERE status = 'queued'`.execute(db);
  await sql`CREATE INDEX test_runs_user_idx ON test_runs (user_id, created_at DESC)`.execute(db);
}
