import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { createEventsHub, type LiveStream } from './events-hub';

function recorder() {
  const sent: { event: string; data: string }[] = [];
  let ended = false;
  const stream: LiveStream = {
    send: (event, data) => sent.push({ event, data }),
    end: () => {
      ended = true;
    },
  };
  return { stream, sent, ended: () => ended };
}

const notification = (userId: string, overrides: Record<string, unknown> = {}) => ({
  userId,
  monitorId: randomUUID(),
  status: 'down',
  degraded: false,
  incidentId: randomUUID(),
  at: '2026-12-09T10:00:00.000Z',
  ...overrides,
});

describe('events hub', () => {
  it("ends a user's open streams when their account is disabled, and only theirs", () => {
    const hub = createEventsHub();
    const a1 = recorder();
    const a2 = recorder();
    const b = recorder();
    hub.subscribe('user-a', a1.stream);
    hub.subscribe('user-a', a2.stream);
    hub.subscribe('user-b', b.stream);
    hub.publish(JSON.stringify({ userId: 'user-a', signedOut: true }));
    expect([a1.ended(), a2.ended(), b.ended()]).toEqual([true, true, false]);
    expect(hub.streamCount('user-a')).toBe(0);
    hub.publish(JSON.stringify(notification('user-a')));
    expect(a1.sent).toEqual([]);
  });

  it("sends a user's event to every one of their streams and nobody else's", () => {
    const hub = createEventsHub();
    const a1 = recorder();
    const a2 = recorder();
    const b = recorder();
    hub.subscribe('user-a', a1.stream);
    hub.subscribe('user-a', a2.stream);
    hub.subscribe('user-b', b.stream);

    hub.publish(JSON.stringify(notification('user-a')));

    expect(a1.sent).toHaveLength(1);
    expect(a2.sent).toHaveLength(1);
    expect(b.sent).toHaveLength(0);
  });

  it('forwards IDs and states but never the userId it routed by', () => {
    const hub = createEventsHub();
    const a = recorder();
    hub.subscribe('user-a', a.stream);
    const n = notification('user-a', { status: 'up', incidentId: null, degraded: true });

    hub.publish(JSON.stringify(n));

    expect(a.sent[0]?.event).toBe('monitor');
    const { userId: _userId, ...expected } = n;
    expect(JSON.parse(a.sent[0]?.data ?? '')).toEqual(expected);
    expect(a.sent[0]?.data).not.toContain('user-a');
  });

  it('drops payloads that are not JSON or not a monitor event', () => {
    const hub = createEventsHub();
    const a = recorder();
    hub.subscribe('user-a', a.stream);

    hub.publish('not json');
    hub.publish(JSON.stringify({ userId: 'user-a' }));
    hub.publish(JSON.stringify(notification('user-a', { status: 'exploded' })));
    hub.publish(JSON.stringify(notification('user-a', { monitorId: 'abc' })));

    expect(a.sent).toEqual([]);
  });

  it('refuses a sixth stream for one user, and accepts one again after another closes', () => {
    const hub = createEventsHub();
    const unsubscribes = Array.from({ length: 5 }, () => hub.subscribe('user-a', recorder().stream));

    expect(() => hub.subscribe('user-a', recorder().stream)).toThrow(expect.objectContaining({ code: 'RATE_LIMITED' }));
    hub.subscribe('user-b', recorder().stream); // other users are unaffected

    unsubscribes[0]?.();
    expect(() => hub.subscribe('user-a', recorder().stream)).not.toThrow();
  });

  it('stops sending to a stream once it unsubscribes', () => {
    const hub = createEventsHub();
    const a = recorder();
    const unsubscribe = hub.subscribe('user-a', a.stream);
    unsubscribe();

    hub.publish(JSON.stringify(notification('user-a')));

    expect(a.sent).toEqual([]);
    expect(hub.streamCount('user-a')).toBe(0);
  });

  it('tells every open stream to resync', () => {
    const hub = createEventsHub();
    const a = recorder();
    const b = recorder();
    hub.subscribe('user-a', a.stream);
    hub.subscribe('user-b', b.stream);

    hub.resync();

    expect(a.sent).toEqual([{ event: 'resync', data: '{}' }]);
    expect(b.sent).toEqual([{ event: 'resync', data: '{}' }]);
  });

  it('ends every open stream on close and refuses new ones', () => {
    const hub = createEventsHub();
    const a = recorder();
    hub.subscribe('user-a', a.stream);

    hub.close();

    expect(a.ended()).toBe(true);
    expect(() => hub.subscribe('user-a', recorder().stream)).toThrow(
      expect.objectContaining({ code: 'SERVICE_UNAVAILABLE' }),
    );
  });
});
