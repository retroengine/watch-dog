import type { BadgeDto, MonitorDto } from '@watchdog/shared';
import request, { type Agent } from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createSignedInAgent } from '../test/sign-in';
import { APP_URL, createTestApp, type TestApp } from '../test/test-app';

let t: TestApp;
beforeAll(async () => {
  t = await createTestApp();
});
afterAll(() => t.close());

async function monitorWithBadge(name = 'Shop'): Promise<{ agent: Agent; monitorId: string; publicId: string }> {
  const { agent } = await createSignedInAgent(t);
  const created = await agent
    .post('/api/v1/monitors')
    .set('origin', APP_URL)
    .send({ name, type: 'http', url: 'https://shop.example/' });
  expect(created.status).toBe(201);
  const monitorId = created.body.id as string;
  const res = await agent.post(`/api/v1/monitors/${monitorId}/badge`).set('origin', APP_URL);
  expect(res.status).toBe(200);
  const { publicId } = res.body as BadgeDto;
  if (!publicId) throw new Error('no public id');
  return { agent, monitorId, publicId };
}

const badge = (publicId: string, kind?: string) =>
  request(t.app)
    .get(`/badge/${publicId}.svg`)
    .query(kind ? { kind } : {})
    .buffer(true)
    .parse((res, done) => {
      let text = '';
      res.on('data', (c: Buffer) => (text += c.toString('utf8')));
      res.on('end', () => done(null, text));
    });

describe('badges', () => {
  it('escapes a monitor named <script> in the SVG', async () => {
    const { publicId } = await monitorWithBadge('<script>alert(1)</script>');
    const res = await badge(publicId);
    expect(res.status).toBe(200);
    const svg = res.body as string;
    expect(svg).not.toContain('<script');
    expect(svg).toContain('&#60;script&#62;alert(1)&#60;/script&#62;');
  });

  it('sets the SVG type, public caching and a CSP that stops scripts if the image is opened directly', async () => {
    const { publicId } = await monitorWithBadge();
    const res = await badge(publicId);
    expect(res.headers['content-type']).toBe('image/svg+xml; charset=utf-8');
    expect(res.headers['cache-control']).toBe('public, max-age=300');
    expect(res.headers['content-security-policy']).toBe("default-src 'none'; style-src 'unsafe-inline'");
    expect(res.headers['x-content-type-options']).toBe('nosniff');
  });

  it('shows the status, or the 30-day uptime', async () => {
    const { publicId } = await monitorWithBadge('API');
    expect((await badge(publicId)).body).toContain('>unknown</text>'); // not checked yet
    expect((await badge(publicId, 'uptime30d')).body).toContain('>100%</text>');
    expect((await badge(publicId, 'nonsense')).status).toBe(400);
  });

  it('uses a random public id, never the monitor UUID, and keeps it when enabled twice', async () => {
    const { agent, monitorId, publicId } = await monitorWithBadge();
    expect(publicId).not.toBe(monitorId);
    expect(publicId).toMatch(/^[A-Za-z0-9_-]{16}$/);
    const again = await agent.post(`/api/v1/monitors/${monitorId}/badge`).set('origin', APP_URL);
    expect((again.body as BadgeDto).publicId).toBe(publicId);
    expect(((await agent.get(`/api/v1/monitors/${monitorId}`)).body as MonitorDto).publicId).toBe(publicId);
    expect((await badge(monitorId)).status).toBe(404);
  });

  it('returns 404 for an unknown id, and for a badge that was turned off', async () => {
    expect((await badge('AAAAAAAAAAAAAAAA')).status).toBe(404);
    expect((await badge('../../etc/passwd')).status).toBe(404);
    const { agent, monitorId, publicId } = await monitorWithBadge();
    const off = await agent.delete(`/api/v1/monitors/${monitorId}/badge`).set('origin', APP_URL);
    expect(off.body).toEqual({ publicId: null });
    expect((await badge(publicId)).status).toBe(404);
  });

  it("returns 404 when someone turns on another user's badge", async () => {
    const { monitorId } = await monitorWithBadge();
    const { agent: other } = await createSignedInAgent(t);
    expect((await other.post(`/api/v1/monitors/${monitorId}/badge`).set('origin', APP_URL)).status).toBe(404);
    expect((await other.delete(`/api/v1/monitors/${monitorId}/badge`).set('origin', APP_URL)).status).toBe(404);
  });
});
