import { sql, type Kysely } from 'kysely';

// Section 10.5.
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    CREATE TABLE profiles (
      user_id         TEXT PRIMARY KEY REFERENCES "user" (id) ON DELETE CASCADE,
      plan_id         TEXT NOT NULL DEFAULT 'free' REFERENCES plans (id),
      role            TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('user', 'admin')),
      timezone        TEXT NOT NULL DEFAULT 'UTC',
      disabled_at     TIMESTAMPTZ,
      disabled_reason TEXT,
      created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `.execute(db);

  // No foreign key on actor_id or target_id: audit rows outlive the users they describe.
  await sql`
    CREATE TABLE audit_log (
      id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      actor_id    TEXT,
      action      TEXT NOT NULL,
      target_type TEXT NOT NULL,
      target_id   TEXT NOT NULL,
      request_id  TEXT,
      details     JSONB NOT NULL DEFAULT '{}'::jsonb,
      created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `.execute(db);
  await sql`CREATE INDEX audit_log_target_idx ON audit_log (target_type, target_id)`.execute(db);
  await sql`CREATE INDEX audit_log_created_idx ON audit_log (created_at DESC)`.execute(db);
}
