import pg from 'pg';
import { DATABASE_URL, MAILPIT_URL, MOCK_URL } from './config';

/** Polls until `check` returns a value, or fails after `timeoutMs`. */
export async function poll<T>(check: () => Promise<T | undefined>, what: string, timeoutMs = 30_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await check();
    if (value !== undefined) return value;
    if (Date.now() > deadline) throw new Error(`Timed out after ${timeoutMs} ms waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 500));
  }
}

/** The verification link from the email Mailpit caught for this address. */
export async function verificationLink(email: string): Promise<string> {
  return poll(async () => {
    const search = await fetch(`${MAILPIT_URL}/api/v1/search?query=${encodeURIComponent(`to:"${email}"`)}`);
    const { messages } = (await search.json()) as { messages: { ID: string }[] };
    const id = messages[0]?.ID;
    if (!id) return undefined;
    const message = (await (await fetch(`${MAILPIT_URL}/api/v1/message/${id}`)).json()) as { Text: string };
    return /https?:\/\/\S+\/api\/auth\/verify-email\?\S+/.exec(message.Text)?.[0];
  }, `the verification email to ${email}`);
}

/** Switches the mock site up or down, with the request the plan's "Try it yourself" uses. */
export async function setSite(name: string, state: 'up' | 'down') {
  const res = await fetch(`${MOCK_URL}/control/site/${name}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ state }),
  });
  if (!res.ok) throw new Error(`mock target refused ${state}`);
}

/** A message to the fake Telegram bot, as if the user typed it in a chat. */
export async function sendToBot(chatId: number, text: string) {
  await fetch(`${MOCK_URL}/control/telegram/updates`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ chatId, text }),
  });
}

/** Texts the fake Telegram received for one chat. */
export async function telegramMessages(chatId: number): Promise<string[]> {
  const res = await fetch(`${MOCK_URL}/fake/inbox?provider=telegram`);
  const entries = (await res.json()) as { path: string; body: { chat_id?: unknown; text?: unknown } | null }[];
  return entries
    .filter((e) => e.path === 'sendMessage' && Number(e.body?.chat_id) === chatId)
    .map((e) => String(e.body?.text ?? ''));
}

/**
 * Test setup, not product behaviour: puts the user on a plan allowing 30-second checks, so the outage is
 * detected in seconds rather than the free plan's five minutes.
 */
export async function useFastPlan(email: string) {
  const db = new pg.Client({ connectionString: DATABASE_URL });
  await db.connect();
  try {
    await db.query(`
      INSERT INTO plans (id, name, max_monitors, min_interval_seconds, max_status_pages, channel_types,
                         raw_retention_days, rollup_retention_days)
      VALUES ('e2e-fast', 'E2E', 20, 30, 1, ARRAY['email', 'telegram'], 30, 365)
      ON CONFLICT (id) DO NOTHING`);
    const res = await db.query(
      `UPDATE profiles SET plan_id = 'e2e-fast' WHERE user_id = (SELECT id FROM "user" WHERE email = $1)`,
      [email],
    );
    if (res.rowCount !== 1) throw new Error(`no profile for ${email}`);
  } finally {
    await db.end();
  }
}
