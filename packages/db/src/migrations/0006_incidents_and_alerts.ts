import { sql, type Kysely } from 'kysely';

// Section 10.8. Incidents, alert channels and the alert outbox (events + one delivery per channel).
// The unique indexes are guarantees 2 and 3 of section 9.5: a logic bug becomes a failed transaction,
// never a second open incident or a duplicate alert.
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    CREATE TABLE incidents (
      id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      monitor_id       UUID NOT NULL REFERENCES monitors (id) ON DELETE CASCADE,
      user_id          TEXT NOT NULL,
      started_at       TIMESTAMPTZ NOT NULL,
      confirmed_at     TIMESTAMPTZ NOT NULL,
      resolved_at      TIMESTAMPTZ,
      cause            TEXT NOT NULL,
      last_error       TEXT,
      snapshot         JSONB,
      in_maintenance   BOOLEAN NOT NULL DEFAULT FALSE,
      acknowledged_at  TIMESTAMPTZ,
      acknowledged_by  TEXT,
      last_reminder_at TIMESTAMPTZ,
      CHECK (confirmed_at >= started_at),
      CHECK (resolved_at IS NULL OR resolved_at >= started_at)
    )
  `.execute(db);
  await sql`CREATE UNIQUE INDEX incidents_one_open_per_monitor_uq ON incidents (monitor_id) WHERE resolved_at IS NULL`.execute(
    db,
  );
  await sql`CREATE INDEX incidents_monitor_idx ON incidents (monitor_id, started_at DESC)`.execute(db);
  await sql`CREATE INDEX incidents_user_idx ON incidents (user_id, started_at DESC)`.execute(db);

  // monitors.current_incident_id was created in 0004, before this table existed.
  await sql`
    ALTER TABLE monitors ADD CONSTRAINT monitors_current_incident_fk
      FOREIGN KEY (current_incident_id) REFERENCES incidents (id) ON DELETE SET NULL
  `.execute(db);

  await sql`
    CREATE TABLE alert_channels (
      id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id              TEXT NOT NULL REFERENCES "user" (id) ON DELETE CASCADE,
      type                 TEXT NOT NULL CHECK (type IN ('email', 'telegram', 'discord', 'slack', 'webhook', 'push')),
      label                TEXT NOT NULL CHECK (length(label) BETWEEN 1 AND 60),
      config_encrypted     TEXT NOT NULL,
      display              TEXT NOT NULL,
      verified_at          TIMESTAMPTZ,
      enabled              BOOLEAN NOT NULL DEFAULT TRUE,
      health               TEXT NOT NULL DEFAULT 'ok' CHECK (health IN ('ok', 'broken')),
      consecutive_failures INT NOT NULL DEFAULT 0,
      last_error           TEXT,
      created_at           TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `.execute(db);
  await sql`CREATE INDEX alert_channels_user_idx ON alert_channels (user_id)`.execute(db);

  await sql`
    CREATE TABLE monitor_channels (
      monitor_id UUID NOT NULL REFERENCES monitors (id) ON DELETE CASCADE,
      channel_id UUID NOT NULL REFERENCES alert_channels (id) ON DELETE CASCADE,
      PRIMARY KEY (monitor_id, channel_id)
    )
  `.execute(db);

  await sql`
    CREATE TABLE alert_events (
      id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id     TEXT NOT NULL,
      monitor_id  UUID NOT NULL REFERENCES monitors (id) ON DELETE CASCADE,
      incident_id UUID REFERENCES incidents (id) ON DELETE CASCADE,
      kind        TEXT NOT NULL CHECK (kind IN ('down', 'recovered', 'reminder', 'ssl_expiring', 'slow')),
      payload     JSONB NOT NULL,
      created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `.execute(db);
  await sql`
    CREATE UNIQUE INDEX alert_events_once_per_incident_uq ON alert_events (incident_id, kind)
      WHERE kind IN ('down', 'recovered')
  `.execute(db);
  await sql`CREATE INDEX alert_events_created_idx ON alert_events (created_at)`.execute(db);

  await sql`
    CREATE TABLE alert_deliveries (
      id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      event_id        UUID NOT NULL REFERENCES alert_events (id) ON DELETE CASCADE,
      channel_id      UUID NOT NULL REFERENCES alert_channels (id) ON DELETE CASCADE,
      status          TEXT NOT NULL DEFAULT 'pending'
                      CHECK (status IN ('pending', 'sending', 'sent', 'failed', 'skipped')),
      attempts        INT NOT NULL DEFAULT 0,
      next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      locked_until    TIMESTAMPTZ,
      last_error      TEXT,
      sent_at         TIMESTAMPTZ,
      latency_ms      INT,
      useful          BOOLEAN,
      created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
      UNIQUE (event_id, channel_id)
    )
  `.execute(db);
  await sql`
    CREATE INDEX alert_deliveries_due_idx ON alert_deliveries (next_attempt_at)
      WHERE status IN ('pending', 'sending')
  `.execute(db);
}
