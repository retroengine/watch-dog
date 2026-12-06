import { describe, expect, it } from 'vitest';
import { buildSnapshot, redactedPreview, type SnapshotSource } from './snapshot';

const secret = 'sk_live_0123456789abcdef';

const source = (over: Partial<SnapshotSource> = {}): SnapshotSource => ({
  reason: 'status',
  message: 'Expected 2xx, got 500',
  statusCode: 500,
  headers: { 'content-type': 'text/plain', 'set-cookie': ['a=1', 'b=2'], via: ['1.1 a', '1.1 b'] },
  body: Buffer.from('internal error'),
  bodyTruncated: false,
  remoteAddress: '203.0.113.7',
  finalUrl: 'https://shop.example.in/',
  timings: { dnsMs: 1.4, totalMs: 120.6, tlsMs: null },
  tls: { protocol: 'TLSv1.3', validTo: 'Jan  1 00:00:00 2027 GMT', issuer: 'Test CA' },
  ...over,
});

describe('buildSnapshot', () => {
  it('keeps status, headers, body, IP, timings and TLS, and drops cookies', () => {
    const s = buildSnapshot(source(), []);
    expect(s).toMatchObject({
      statusCode: 500,
      bodyPreview: 'internal error',
      truncated: false,
      resolvedIp: '203.0.113.7',
      timings: { dnsMs: 1, totalMs: 121 },
      tls: { protocol: 'TLSv1.3', issuer: 'Test CA' },
    });
    expect(s.headers).toEqual({ 'content-type': 'text/plain', via: '1.1 a, 1.1 b' });
  });

  it('masks a secret header value echoed in the body, headers, message and final URL', () => {
    const s = buildSnapshot(
      source({
        headers: { 'x-echo': `Bearer ${secret}` },
        body: Buffer.from(`{"authorization":"Bearer ${secret}"}`),
        message: `Missing keyword near ${secret}`,
        finalUrl: `https://shop.example.in/?token=${secret}`,
      }),
      [secret],
    );
    expect(JSON.stringify(s)).not.toContain(secret);
  });

  it('keeps only the first 2 KB of the body and says it was cut', () => {
    const s = buildSnapshot(source({ body: Buffer.alloc(5000, 'a') }), []);
    expect(s.bodyPreview).toHaveLength(2048);
    expect(s.truncated).toBe(true);
  });

  it('records failures without a response', () => {
    const s = buildSnapshot(
      source({ reason: 'timeout', statusCode: null, headers: null, body: null, remoteAddress: null, tls: null }),
      [],
    );
    expect(s).toMatchObject({ reason: 'timeout', statusCode: null, headers: {}, bodyPreview: null, truncated: false });
  });
});

describe('redactedPreview', () => {
  it('masks a secret that crosses the cut', () => {
    const body = Buffer.from('x'.repeat(2040) + secret);
    expect(redactedPreview(body, [secret])).not.toContain(secret.slice(0, 8));
  });

  it('strips NUL bytes, which jsonb cannot store', () => {
    expect(redactedPreview(Buffer.from('a\u0000b'), [])).toBe('ab');
  });
});
