// Creates a verified user and a Supertest agent signed in as them (section M3 step 9). Test-only.
import { randomInt, randomUUID } from 'node:crypto';
import { findAuthUserByEmail, markEmailVerified } from '@watchdog/core';
import request from 'supertest';
import { APP_URL, type BuiltApp } from './test-app';

export const TEST_PASSWORD = 'correct-horse-battery-staple';

/** A unique made-up client address per agent, so Better Auth's per-IP sign-in limits never collide. */
export function fakeClientIp(): string {
  return `10.${randomInt(256)}.${randomInt(256)}.${randomInt(1, 255)}`;
}

export async function createSignedInAgent(t: BuiltApp, options: { email?: string; name?: string } = {}) {
  const email = options.email ?? `user-${randomUUID()}@test.example`;
  await t.auth.api.signUpEmail({ body: { email, password: TEST_PASSWORD, name: options.name ?? 'Test User' } });
  const user = await findAuthUserByEmail(t.db, email);
  if (!user) throw new Error(`sign-up for ${email} created no user`);
  await markEmailVerified(t.db, user.id);

  const ip = fakeClientIp();
  const agent = request.agent(t.app).set('x-forwarded-for', ip);
  const res = await agent
    .post('/api/auth/sign-in/email')
    .set('origin', APP_URL)
    .send({ email, password: TEST_PASSWORD });
  if (res.status !== 200) throw new Error(`sign-in failed with ${res.status}: ${res.text}`);
  // The session cookie as a Cookie header, for requests to another app instance.
  const cookie = ([] as string[])
    .concat(res.headers['set-cookie'] ?? [])
    .map((c) => c.split(';', 1)[0])
    .join('; ');
  return { agent, userId: user.id, email, ip, cookie };
}
