import { sql, type Kysely } from 'kysely';

// Section 10.11. What M10 makes public or shareable: maintenance windows (which silence alerts and are left
// out of uptime), status pages and the monitors they show, badge ids, and the services contact form.
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    CREATE TABLE maintenance_windows (
      id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id    TEXT NOT NULL REFERENCES "user" (id) ON DELETE CASCADE,
      monitor_id UUID REFERENCES monitors (id) ON DELETE CASCADE,
      starts_at  TIMESTAMPTZ NOT NULL,
      ends_at    TIMESTAMPTZ NOT NULL,
      reason     TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      CHECK (ends_at > starts_at)
    )
  `.execute(db);
  await sql`COMMENT ON COLUMN maintenance_windows.monitor_id IS 'NULL = all of the user''s monitors'`.execute(db);
  await sql`CREATE INDEX maintenance_windows_user_idx ON maintenance_windows (user_id, ends_at)`.execute(db);

  await sql`
    CREATE TABLE status_pages (
      id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id     TEXT NOT NULL REFERENCES "user" (id) ON DELETE CASCADE,
      slug        TEXT NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9](?:[a-z0-9-]{1,38}[a-z0-9])$'),
      title       TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 80),
      description TEXT CHECK (length(description) <= 500),
      timezone    TEXT NOT NULL DEFAULT 'UTC',
      published   BOOLEAN NOT NULL DEFAULT FALSE,
      created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `.execute(db);

  await sql`
    CREATE TABLE status_page_monitors (
      status_page_id UUID NOT NULL REFERENCES status_pages (id) ON DELETE CASCADE,
      monitor_id     UUID NOT NULL REFERENCES monitors (id) ON DELETE CASCADE,
      display_name   TEXT NOT NULL,
      position       INT NOT NULL,
      PRIMARY KEY (status_page_id, monitor_id)
    )
  `.execute(db);

  // Random; for badges, never the monitor's UUID.
  await sql`ALTER TABLE monitors ADD COLUMN public_id TEXT UNIQUE`.execute(db);

  await sql`
    CREATE TABLE contact_messages (
      id         BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      name       TEXT NOT NULL,
      email      TEXT NOT NULL,
      message    TEXT NOT NULL CHECK (length(message) <= 5000),
      ip         INET,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `.execute(db);
}
