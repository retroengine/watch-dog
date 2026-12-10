import { sql, type Kysely } from 'kysely';

// Section 10.12. In-app feedback, and hosts nobody may monitor (abuse, or the site owner asked). A blocked
// host also covers its subdomains, the same as BLOCKED_TARGET_HOSTS.
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    CREATE TABLE feedback (
      id         BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      user_id    TEXT REFERENCES "user" (id) ON DELETE SET NULL,
      kind       TEXT NOT NULL CHECK (kind IN ('bug', 'idea', 'other')),
      message    TEXT NOT NULL CHECK (length(message) <= 5000),
      page       TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `.execute(db);
  await sql`CREATE INDEX feedback_created_idx ON feedback (created_at DESC)`.execute(db);

  await sql`
    CREATE TABLE blocked_hosts (
      host       TEXT PRIMARY KEY CHECK (host = lower(host) AND length(host) BETWEEN 1 AND 253 AND host !~ '\\.$'),
      reason     TEXT NOT NULL,
      created_by TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `.execute(db);
}
