import { createECDH, randomBytes, randomUUID } from 'node:crypto';
import type { ChannelDto, PushConfigDto } from '@watchdog/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createSignedInAgent } from '../test/sign-in';
import { APP_URL, createTestApp, type TestApp } from '../test/test-app';

// A real-looking public key: 65 bytes, base64url. The API never sends; the worker's test does.
const VAPID_PUBLIC_KEY = createECDH('prime256v1').generateKeys().toString('base64url');

let t: TestApp;
let off: TestApp;
beforeAll(async () => {
  t = await createTestApp({ env: { VAPID_PUBLIC_KEY } });
  off = await createTestApp();
});
afterAll(async () => {
  await t.close();
  await off.close();
});

function subscription(endpoint: string) {
  const ecdh = createECDH('prime256v1');
  return {
    endpoint,
    keys: { p256dh: ecdh.generateKeys().toString('base64url'), auth: randomBytes(16).toString('base64url') },
  };
}

const fcm = () => `https://fcm.googleapis.com/fcm/send/${randomUUID()}`;

describe('push subscriptions', () => {
  it('gives the browser the public VAPID key', async () => {
    const { agent } = await createSignedInAgent(t);
    expect((await agent.get('/api/v1/push/config')).body).toEqual({
      publicKey: VAPID_PUBLIC_KEY,
    } satisfies PushConfigDto);
  });

  it('turns a subscription on a known push service into a verified push channel', async () => {
    const { agent } = await createSignedInAgent(t);
    for (const endpoint of [
      fcm(),
      'https://updates.push.services.mozilla.com/wpush/v2/gAAAAA',
      'https://web.push.apple.com/QGx7',
      'https://wns2-par02p.notify.windows.com/w/?token=BQYAAA',
    ]) {
      const res = await agent.post('/api/v1/push-subscriptions').set('origin', APP_URL).send(subscription(endpoint));
      expect(res.status, endpoint).toBe(201);
      expect(res.body as ChannelDto).toMatchObject({ type: 'push', verifiedAt: expect.any(String), enabled: true });
    }
  });

  it('returns the same channel when the same browser subscribes again', async () => {
    const { agent } = await createSignedInAgent(t);
    const sub = subscription(fcm());
    const first = await agent.post('/api/v1/push-subscriptions').set('origin', APP_URL).send(sub);
    const again = await agent.post('/api/v1/push-subscriptions').set('origin', APP_URL).send(sub);
    expect(again.status).toBe(201);
    expect((again.body as ChannelDto).id).toBe((first.body as ChannelDto).id);
    const list = (await agent.get('/api/v1/channels')).body as { items: ChannelDto[] };
    expect(list.items.filter((c) => c.type === 'push')).toHaveLength(1);
  });

  it('refuses endpoints that are not on a known push service', async () => {
    const { agent } = await createSignedInAgent(t);
    for (const endpoint of [
      'https://evil.example/push',
      'https://fcm.googleapis.com.evil.example/fcm/send/x',
      'https://evilfcm.googleapis.com/x',
      'https://notify.windows.com.evil.example/x',
      'https://evilnotify.windows.com/x',
      'http://fcm.googleapis.com/fcm/send/x',
      'https://fcm.googleapis.com:8443/fcm/send/x',
      'https://user:pw@fcm.googleapis.com/fcm/send/x',
      'https://127.0.0.1/push',
      'https://169.254.169.254/latest/meta-data/',
    ]) {
      const res = await agent.post('/api/v1/push-subscriptions').set('origin', APP_URL).send(subscription(endpoint));
      expect(res.status, endpoint).toBe(400);
      expect(res.body.error.code, endpoint).toBe('VALIDATION_FAILED');
    }
    const list = (await agent.get('/api/v1/channels')).body as { items: ChannelDto[] };
    expect(list.items.filter((c) => c.type === 'push')).toEqual([]);
  });

  it('refuses malformed keys and unknown fields', async () => {
    const { agent } = await createSignedInAgent(t);
    const sub = subscription(fcm());
    const bad = [
      { ...sub, keys: { ...sub.keys, p256dh: 'short' } },
      { ...sub, keys: { ...sub.keys, auth: 'not base64url!!' } },
      { ...sub, extra: true },
    ];
    for (const body of bad)
      expect((await agent.post('/api/v1/push-subscriptions').set('origin', APP_URL).send(body)).status).toBe(400);
  });

  it('says push is unavailable when the server has no VAPID keys', async () => {
    const { agent } = await createSignedInAgent(off);
    expect((await agent.get('/api/v1/push/config')).body).toEqual({ publicKey: null });
    const res = await agent.post('/api/v1/push-subscriptions').set('origin', APP_URL).send(subscription(fcm()));
    expect(res.status).toBe(503);
  });
});
