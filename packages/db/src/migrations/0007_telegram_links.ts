import { sql, type Kysely } from 'kysely';

// Section 10.9. One-time codes that link a Telegram chat to an account (section M7 step 8), and the index
// behind the per-channel rate limit: "how many messages did this channel send in the last hour?".
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    CREATE TABLE telegram_link_codes (
      code       TEXT PRIMARY KEY,
      user_id    TEXT NOT NULL REFERENCES "user" (id) ON DELETE CASCADE,
      label      TEXT NOT NULL,
      expires_at TIMESTAMPTZ NOT NULL,
      used_at    TIMESTAMPTZ
    )
  `.execute(db);
  await sql`
    CREATE INDEX alert_deliveries_channel_sent_idx ON alert_deliveries (channel_id, sent_at DESC)
      WHERE status = 'sent'
  `.execute(db);
}
