import { describe, expect, it } from 'vitest';
import { CreateMonitor, UpdateMonitor } from './monitor';

describe('CreateMonitor', () => {
  it('fills every default from just name, type and url', () => {
    const m = CreateMonitor.parse({ name: 'Shop', type: 'http', url: 'https://shop.example' });
    expect(m).toMatchObject({
      intervalSeconds: 300,
      timeoutMs: 10_000,
      failureThreshold: 3,
      recoveryThreshold: 2,
      retryDelaySeconds: 30,
      secretHeaders: [],
      config: { method: 'GET', expectedStatus: ['2xx'], followRedirects: true, maxRedirects: 5, keyword: null },
    });
  });

  it.each(['Host', 'content-length', 'Transfer-Encoding', 'Proxy-Authorization', 'Upgrade'])(
    'refuses the reserved header %s',
    (name) => {
      const r = CreateMonitor.safeParse({
        name: 'x',
        type: 'http',
        url: 'https://x.example',
        config: { headers: [{ name, value: 'v' }] },
      });
      expect(r.success).toBe(false);
    },
  );

  it('refuses header values with line breaks', () => {
    const r = CreateMonitor.safeParse({
      name: 'x',
      type: 'http',
      url: 'https://x.example',
      secretHeaders: [{ name: 'X-Api-Key', value: 'a\r\nInjected: 1' }],
    });
    expect(r.success).toBe(false);
  });

  it('refuses the same header as plain and secret', () => {
    const r = CreateMonitor.safeParse({
      name: 'x',
      type: 'http',
      url: 'https://x.example',
      config: { headers: [{ name: 'Authorization', value: 'a' }] },
      secretHeaders: [{ name: 'authorization', value: 'b' }],
    });
    expect(r.success).toBe(false);
  });

  it.each([['200'], ['2xx'], ['200-299']])('accepts the status matcher %s', (matcher) => {
    const r = CreateMonitor.safeParse({
      name: 'x',
      type: 'http',
      url: 'https://x',
      config: { expectedStatus: [matcher] },
    });
    expect(r.success).toBe(true);
  });
});

describe('UpdateMonitor', () => {
  it('accepts null secret values (keep) and refuses unknown fields', () => {
    expect(UpdateMonitor.safeParse({ secretHeaders: [{ name: 'Authorization', value: null }] }).success).toBe(true);
    expect(UpdateMonitor.safeParse({ status: 'up' }).success).toBe(false);
  });
});
