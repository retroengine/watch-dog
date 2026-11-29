import { describe, expect, it } from 'vitest';
import { HostLimiter, Limiter } from './limiter';

function gate() {
  let open: () => void = () => {};
  const promise = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { promise, open };
}

describe('Limiter', () => {
  it('never runs more than max tasks at once, and runs the rest in order', async () => {
    const limiter = new Limiter(2);
    const gates = [gate(), gate(), gate(), gate()];
    let active = 0;
    let peak = 0;
    const order: number[] = [];
    const tasks = gates.map((g, i) =>
      limiter.run(async () => {
        active++;
        peak = Math.max(peak, active);
        order.push(i);
        await g.promise;
        active--;
      }),
    );
    expect(limiter.available).toBe(0);
    for (const g of gates) g.open();
    await Promise.all(tasks);
    expect(peak).toBe(2);
    expect(order).toEqual([0, 1, 2, 3]);
    expect(limiter.available).toBe(2);
  });

  it('frees the slot when a task throws', async () => {
    const limiter = new Limiter(1);
    await expect(limiter.run(() => Promise.reject(new Error('boom')))).rejects.toThrow('boom');
    expect(await limiter.run(async () => 'next')).toBe('next');
  });
});

describe('Limiter.whenSlotFreed', () => {
  it('resolves when a running task finishes', async () => {
    const limiter = new Limiter(1);
    const g = gate();
    const running = limiter.run(() => g.promise);
    let freed = false;
    const waiting = limiter.whenSlotFreed().then(() => {
      freed = true;
    });
    await Promise.resolve();
    expect(freed).toBe(false);
    g.open();
    await running;
    await waiting;
    expect(freed).toBe(true);
  });
});

describe('HostLimiter', () => {
  it('tryRun refuses at once when the host is full, instead of queuing', async () => {
    const hosts = new HostLimiter(1);
    const g = gate();
    const first = hosts.tryRun('a.example', () => g.promise);
    expect(first).toBeDefined();
    expect(hosts.tryRun('a.example', async () => 'queued?')).toBeUndefined();
    expect(await hosts.tryRun('b.example', async () => 'other host')).toBe('other host');
    g.open();
    await first;
    expect(await hosts.tryRun('a.example', async () => 'free again')).toBe('free again');
  });

  it('limits each host separately and forgets idle hosts', async () => {
    const hosts = new HostLimiter(1);
    const a = gate();
    let bRan = false;
    const first = hosts.run('a.example', () => a.promise);
    await hosts.run('b.example', async () => {
      bRan = true;
    });
    expect(bRan).toBe(true); // b isn't blocked by a
    expect(hosts.size).toBe(1);
    a.open();
    await first;
    expect(hosts.size).toBe(0);
  });
});
