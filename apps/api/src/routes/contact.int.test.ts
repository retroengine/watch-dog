import { createTestDatabase, type TestDatabase } from '@watchdog/db/testing';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { fakeClientIp } from '../test/sign-in';
import { APP_URL, buildApp, type BuiltApp } from '../test/test-app';

let testDb: TestDatabase;
let t: BuiltApp;
beforeAll(async () => {
  testDb = await createTestDatabase(inject('templateDatabaseUrl'));
  t = buildApp(testDb.url, undefined, { env: { CONTACT_INBOX: 'owner@watchdog.example' } });
});
afterAll(async () => {
  await t.destroy();
  await testDb.drop();
});

const message = (over: Record<string, unknown> = {}) => ({
  name: 'Priya',
  email: 'priya@shop.example',
  message: 'We need a new website for our shop, and monitoring for it.',
  ...over,
});
const send = (ip: string, body: Record<string, unknown>) =>
  request(t.app).post('/api/v1/contact').set('origin', APP_URL).set('x-forwarded-for', ip).send(body);
const stored = (email: string) => t.db.selectFrom('contact_messages').selectAll().where('email', '=', email).execute();

/** The email is sent without being awaited; give it a moment. */
async function until(check: () => boolean, timeoutMs = 2000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) throw new Error('timed out waiting');
    await new Promise((r) => setTimeout(r, 10));
  }
}

describe('contact form', () => {
  it('stores the message and emails it to the inbox, escaping what the visitor typed', async () => {
    const email = `visitor-${Date.now()}@shop.example`;
    const res = await send(
      fakeClientIp(),
      message({ email, name: 'Priya <b>', message: 'Hello <script>alert(1)</script> there' }),
    );
    expect(res.status).toBe(204);
    const [row] = await stored(email);
    expect(row).toMatchObject({ name: 'Priya <b>', message: 'Hello <script>alert(1)</script> there' });
    expect(row?.ip).not.toBeNull();

    await until(() => t.sent.some((m) => m.text.includes(email)));
    const mail = t.sent.find((m) => m.text.includes(email));
    expect(mail?.to).toBe('owner@watchdog.example');
    expect(mail?.html).not.toContain('<script>');
    expect(mail?.html).toContain('&#60;script&#62;');
  });

  it('drops a message whose honeypot field is filled in, with the same answer a person gets', async () => {
    const email = `bot-${Date.now()}@spam.example`;
    const res = await send(fakeClientIp(), message({ email, website: 'https://cheap-pills.example' }));
    expect(res.status).toBe(204);
    expect(await stored(email)).toEqual([]);
    // Emails go out in order; once a later real message's email has arrived, the bot's would have too.
    const later = `person-${Date.now()}@shop.example`;
    await send(fakeClientIp(), message({ email: later }));
    await until(() => t.sent.some((m) => m.text.includes(later)));
    expect(t.sent.some((m) => m.text.includes(email))).toBe(false);
  });

  it('refuses a NUL byte or a line break in the name with 400, not a 500', async () => {
    const nul = await send(fakeClientIp(), message({ message: 'hello\u0000world, a long enough message' }));
    expect(nul.status).toBe(400);
    expect(nul.body.error.fields).toHaveProperty('message');
    const header = await send(fakeClientIp(), message({ name: 'Priya\r\nBcc: everyone@example.com' }));
    expect(header.status).toBe(400);
    expect(header.body.error.fields).toHaveProperty('name');
  });

  it('answers the sixth message in an hour from one address with 429', async () => {
    const ip = fakeClientIp();
    for (let i = 0; i < 5; i++) expect((await send(ip, message())).status).toBe(204);
    const sixth = await send(ip, message());
    expect(sixth.status).toBe(429);
    expect(sixth.body.error.code).toBe('RATE_LIMITED');
    expect(Number(sixth.headers['retry-after'])).toBeGreaterThan(60);
    expect((await send(fakeClientIp(), message())).status).toBe(204); // another address is unaffected
  });

  it('validates the fields and refuses a cross-site post', async () => {
    const bad = await send(fakeClientIp(), message({ email: 'not-an-email', message: 'hi' }));
    expect(bad.status).toBe(400);
    expect(Object.keys(bad.body.error.fields as object).sort()).toEqual(['email', 'message']);

    const crossSite = await request(t.app)
      .post('/api/v1/contact')
      .set('origin', 'https://evil.example')
      .set('x-forwarded-for', fakeClientIp())
      .send(message());
    expect(crossSite.status).toBe(403);
  });
});
