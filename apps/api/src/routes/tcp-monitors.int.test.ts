import type { MonitorDto, TcpMonitorDto } from '@watchdog/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createSignedInAgent } from '../test/sign-in';
import { APP_URL, createTestApp, type TestApp } from '../test/test-app';

let t: TestApp;
beforeAll(async () => {
  t = await createTestApp();
});
afterAll(() => t.close());

async function owner() {
  const { agent } = await createSignedInAgent(t);
  const create = (host: string, port: number, name = 'Database') =>
    agent.post('/api/v1/monitors').set('origin', APP_URL).send({ type: 'tcp', name, host, port });
  return { agent, create };
}

describe('TCP monitors', () => {
  it('creates one with its host and port, and lists it like any monitor', async () => {
    const { agent, create } = await owner();
    const res = await create('DB.Example.com', 5432);
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ type: 'tcp', host: 'db.example.com', port: 5432 });
    const list = (await agent.get('/api/v1/monitors')).body as { items: MonitorDto[] };
    expect(list.items.map((m) => m.type)).toEqual(['tcp']);
  });

  it('refuses private and reserved targets, and hosts with a port or path in them', async () => {
    const { create } = await owner();
    for (const host of ['127.0.0.1', 'localhost', '10.0.0.5', '169.254.169.254', '::1', '2130706433']) {
      const res = await create(host, 22);
      expect(res.status, host).toBe(422);
      expect(res.body.error.code, host).toBe('TARGET_NOT_ALLOWED');
      expect(res.body.error.fields.host, host).toBeDefined();
    }
    // Ports and paths belong in their own field: the schema refuses them before any target rule runs.
    for (const host of ['db.example.com:22', 'db.example.com/x', 'user@db.example.com']) {
      expect((await create(host, 22)).status, host).toBe(400);
    }
    expect((await create('db.example.com', 0)).status).toBe(400);
    expect((await create('db.example.com', 65_536)).status).toBe(400);
  });

  it('allows three different ports on one host, refuses a fourth, and allows the same port again', async () => {
    const { create } = await owner();
    for (const port of [22, 5432, 6379]) expect((await create('db.example.com', port)).status).toBe(201);
    const fourth = await create('db.example.com', 3306);
    expect(fourth.status).toBe(422);
    expect(fourth.body.error).toMatchObject({ code: 'QUOTA_EXCEEDED' });
    expect(fourth.body.error.message).toContain('3 different ports');
    expect((await create('db.example.com', 5432, 'Replica check')).status).toBe(201);
    expect((await create('other.example.com', 3306)).status).toBe(201);
  });

  it('refuses an edit that would add a fourth port on a host', async () => {
    const { agent, create } = await owner();
    for (const port of [22, 5432]) await create('db.example.com', port);
    const third = (await create('db.example.com', 6379)).body as TcpMonitorDto;
    // Changing the third monitor's own port is fine: it doesn't add a port.
    expect((await agent.patch(`/api/v1/monitors/${third.id}`).set('origin', APP_URL).send({ port: 6380 })).status).toBe(
      200,
    );
    const other = (await create('other.example.com', 22)).body as TcpMonitorDto;
    const moved = await agent
      .patch(`/api/v1/monitors/${other.id}`)
      .set('origin', APP_URL)
      .send({ host: 'db.example.com', port: 3306 });
    expect(moved.status).toBe(422);
  });

  it('allows ten TCP monitors per user and refuses the eleventh', async () => {
    const { create } = await owner();
    for (let i = 0; i < 10; i++) expect((await create(`host${i}.example.com`, 22)).status).toBe(201);
    const eleventh = await create('host10.example.com', 22);
    expect(eleventh.status).toBe(422);
    expect(eleventh.body.error.message).toContain('10 TCP monitors');
  });

  it('refuses HTTP-only fields on a TCP monitor', async () => {
    const { agent, create } = await owner();
    const m = (await create('db.example.com', 22)).body as TcpMonitorDto;
    const res = await agent
      .patch(`/api/v1/monitors/${m.id}`)
      .set('origin', APP_URL)
      .send({ url: 'https://x.example/' });
    expect(res.status).toBe(400);
  });
});
