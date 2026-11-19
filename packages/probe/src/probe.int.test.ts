import net from 'node:net';
import { startMockTarget, type MockTarget } from '@watchdog/mock-target';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MAX_BODY_BYTES } from './http-probe';
import { expectFailure, expectOk, probe, testDeps } from './test-helpers';
import type { ProbeDeps } from './types';

let target: MockTarget;
let deps: ProbeDeps;

beforeAll(async () => {
  target = await startMockTarget();
  deps = testDeps({ allowPrivateTargets: true, allowAnyPort: true }, { extraCa: target.caPem ?? undefined });
});
afterAll(() => target.close());

describe('probeHttp against the mock target', () => {
  it('returns 200 from /ok with every phase timed, adding up to roughly the total', async () => {
    const r = expectOk(await probe(deps, target.url('/ok')));
    expect(r.statusCode).toBe(200);
    expect(r.body.bytes.toString()).toBe('ok');
    expect(r.remoteAddress).toBe('127.0.0.1');
    const t = r.timings;
    expect(t.dnsMs).toBe(0); // IP literal: no lookup
    expect(t.connectMs).toBeGreaterThan(0);
    expect(t.tlsMs).toBeNull();
    expect(t.serverMs).toBeGreaterThanOrEqual(0);
    expect(t.ttfbMs).toBeGreaterThan(0);
    const phases = t.dnsMs + t.connectMs + t.serverMs + t.downloadMs;
    expect(phases).toBeLessThanOrEqual(t.totalMs + 0.5);
    expect(t.totalMs - phases).toBeLessThan(10);
  });

  it('opens a new connection for every check, so connect time is never zero', async () => {
    const before = target.connectionCount();
    const first = expectOk(await probe(deps, target.url('/ok')));
    const second = expectOk(await probe(deps, target.url('/ok')));
    expect(first.timings.connectMs).toBeGreaterThan(0);
    expect(second.timings.connectMs).toBeGreaterThan(0);
    expect(target.connectionCount() - before).toBe(2);
  });

  it('follows /redirect/3 by hand and records three hops', async () => {
    const r = expectOk(await probe(deps, target.url('/redirect/3')));
    expect(r.redirects).toHaveLength(3);
    expect(r.redirects.map((h) => h.statusCode)).toEqual([302, 302, 302]);
    expect(r.finalUrl).toBe(target.url('/ok'));
  });

  it('reports the final redirect response itself when redirects are not followed', async () => {
    const r = expectOk(await probe(deps, target.url('/redirect/3'), { followRedirects: false }));
    expect(r.statusCode).toBe(302);
    expect(r.redirects).toHaveLength(0);
  });

  it('detects a redirect loop', async () => {
    expect(expectFailure(await probe(deps, target.url('/redirect-loop'))).reason).toBe('redirect_loop');
  });

  it('stops after the redirect limit with too_many_redirects', async () => {
    const r = expectFailure(await probe(deps, target.url('/redirect/9'), { maxRedirects: 5 }));
    expect(r.reason).toBe('too_many_redirects');
    expect(r.redirects).toHaveLength(5);
  });

  it('drops every user header except Accept when a redirect changes origin, including custom secrets', async () => {
    const headers = {
      Authorization: 'Bearer secret',
      cookie: 'session=abc',
      'X-Api-Key': 'custom-secret',
      accept: 'application/json',
    };
    const r = expectOk(await probe(deps, target.url('/redirect-cross-origin'), { headers }));
    const echoed = JSON.parse(r.body.bytes.toString()).headers;
    expect(echoed.authorization).toBeUndefined();
    expect(echoed.cookie).toBeUndefined();
    expect(echoed['x-api-key']).toBeUndefined();
    expect(echoed.accept).toBe('application/json');
    expect(r.body.bytes.toString()).not.toContain('secret');
  });

  it('keeps Authorization on a same-origin redirect', async () => {
    const r = expectOk(
      await probe(deps, target.url('/redirect-to?url=/headers'), { headers: { authorization: 'Bearer secret' } }),
    );
    expect(JSON.parse(r.body.bytes.toString()).headers.authorization).toBe('Bearer secret');
  });

  it('follows a 303 after a POST with a GET and no body', async () => {
    const r = expectOk(
      await probe(deps, target.url('/redirect-to?url=/headers&status=303'), { method: 'POST', body: '{"a":1}' }),
    );
    expect(JSON.parse(r.body.bytes.toString()).method).toBe('GET');
  });

  it('keeps the method on a 307', async () => {
    const r = expectOk(
      await probe(deps, target.url('/redirect-to?url=/headers&status=307'), { method: 'POST', body: '{"a":1}' }),
    );
    expect(JSON.parse(r.body.bytes.toString()).method).toBe('POST');
  });

  it('stops /big/5 at 1 MB and marks the body truncated', async () => {
    const r = expectOk(await probe(deps, target.url('/big/5')));
    expect(r.body.bytes.length).toBe(MAX_BODY_BYTES);
    expect(r.body.truncated).toBe(true);
  });

  it('stops a gzip bomb at 1 MB after decompression and memory stays flat', async () => {
    const before = process.memoryUsage().rss;
    const r = expectOk(await probe(deps, target.url('/gzip-bomb')));
    const grownMb = (process.memoryUsage().rss - before) / 1024 / 1024;
    expect(r.body.bytes.length).toBe(MAX_BODY_BYTES);
    expect(r.body.truncated).toBe(true);
    expect(r.body.bytes.every((b) => b === 0)).toBe(true);
    expect(grownMb).toBeLessThan(100); // the full body would be about 1024 MB
  });

  it('fails /hang with timeout within the deadline plus 300 ms', async () => {
    const started = performance.now();
    const r = expectFailure(await probe(deps, target.url('/hang'), { timeoutMs: 1000 }));
    expect(r.reason).toBe('timeout');
    expect(performance.now() - started).toBeLessThan(1300);
  });

  it('fails /trickle with timeout even though bytes keep arriving', async () => {
    const started = performance.now();
    const r = expectFailure(await probe(deps, target.url('/trickle'), { timeoutMs: 1000 }));
    expect(r.reason).toBe('timeout');
    expect(performance.now() - started).toBeLessThan(1300);
  });

  it('applies one deadline across all redirect hops', async () => {
    const r = expectFailure(await probe(deps, target.url('/redirect-to?url=/slow/800'), { timeoutMs: 500 }));
    expect(r.reason).toBe('timeout');
  });

  it('reports refused for a closed port', async () => {
    const port = await closedPort();
    const r = expectFailure(await probe(deps, `http://127.0.0.1:${port}/`));
    expect(r.reason).toBe('refused');
    expect(r.code).toBe('ECONNREFUSED');
  });

  it('reports protocol for a server that sends garbage instead of HTTP', async () => {
    const sockets = new Set<net.Socket>();
    const server = net.createServer((socket) => {
      sockets.add(socket);
      socket.end('this is not http\r\n\r\n');
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as net.AddressInfo;
    try {
      const r = expectFailure(await probe(deps, `http://127.0.0.1:${port}/`));
      expect(r.reason).toBe('protocol');
      expect(r.code).toMatch(/^HPE_/);
    } finally {
      for (const socket of sockets) socket.destroy();
      server.close();
    }
  });

  it('settles a 101 Switching Protocols answer as protocol within the deadline', async () => {
    const { port, close } = await rawServer((socket) => {
      socket.once('data', () =>
        socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: x\r\nConnection: Upgrade\r\n\r\n'),
      );
    });
    try {
      const started = performance.now();
      const r = expectFailure(await probe(deps, `http://127.0.0.1:${port}/`, { timeoutMs: 1000 }));
      expect(r.reason).toBe('protocol');
      expect(performance.now() - started).toBeLessThan(1300);
    } finally {
      close();
    }
  });

  it('never sends user-supplied Host, Content-Length, Transfer-Encoding or proxy headers', async () => {
    let received = '';
    const { port, close } = await rawServer((socket) => {
      socket.on('data', (chunk) => {
        received += chunk.toString('latin1');
        if (received.includes('\r\n\r\n')) socket.end('HTTP/1.1 200 OK\r\nContent-Length: 0\r\n\r\n');
      });
    });
    try {
      const headers = {
        Host: 'internal.example',
        'Content-Length': '0',
        'Transfer-Encoding': 'identity',
        'Proxy-Authorization': 'Basic eA==',
        Upgrade: 'websocket',
        'x-kept': 'yes',
      };
      const body = 'GET /smuggled HTTP/1.1\r\nHost: internal\r\n\r\n';
      await probe(deps, `http://127.0.0.1:${port}/`, { method: 'POST', headers, body });
      const head = received.slice(0, received.indexOf('\r\n\r\n')).toLowerCase();
      expect(head).toContain(`host: 127.0.0.1:${port}`);
      expect(head).not.toContain('internal.example');
      expect(head).not.toContain('content-length: 0');
      expect(head).not.toContain('transfer-encoding: identity');
      expect(head).not.toContain('proxy-authorization');
      expect(head).not.toContain('upgrade');
      expect(head).toContain('x-kept: yes');
    } finally {
      close();
    }
  });

  it('gives connect_timeout within the deadline when DNS never answers', async () => {
    const never = { resolve4: () => new Promise<string[]>(() => {}), resolve6: () => new Promise<string[]>(() => {}) };
    const slowDns = { ...deps, resolver: never };
    const started = performance.now();
    const r = expectFailure(await probe(slowDns, `http://slow-dns.test:${target.httpPort}/ok`, { timeoutMs: 800 }));
    expect(r.reason).toBe('connect_timeout');
    expect(performance.now() - started).toBeLessThan(1100);
  });

  it('succeeds over HTTPS with the test CA and reads the certificate details', async () => {
    const r = expectOk(await probe(deps, `https://127.0.0.1:${target.httpsPorts!.good}/ok`));
    expect(r.timings.tlsMs).toBeGreaterThan(0);
    expect(r.tls?.protocol).toMatch(/^TLSv1\.[23]$/);
    expect(r.tls?.issuer).toContain('Watchdog Test CA');
    expect(r.tls?.subjectAltName).toContain('127.0.0.1');
    expect(r.tls?.fingerprint256).toMatch(/^([0-9A-F]{2}:){31}[0-9A-F]{2}$/);
    expect(new Date(r.tls!.validTo).getTime()).toBeGreaterThan(Date.now());
  });

  it.each([
    ['expired', 'CERT_HAS_EXPIRED'],
    ['wrongHost', 'ERR_TLS_CERT_ALTNAME_INVALID'],
    ['selfSigned', 'DEPTH_ZERO_SELF_SIGNED_CERT'],
  ] as const)('fails the %s certificate with tls and code %s', async (which, code) => {
    const r = expectFailure(await probe(deps, `https://127.0.0.1:${target.httpsPorts![which]}/ok`));
    expect(r.reason).toBe('tls');
    expect(r.code).toBe(code);
  });

  it('rejects the test CA certificate when the CA is not passed in', async () => {
    const strict = { ...deps, extraCa: undefined };
    const r = expectFailure(await probe(strict, `https://127.0.0.1:${target.httpsPorts!.good}/ok`));
    expect(r.reason).toBe('tls');
  });
});

async function rawServer(onConnection: (socket: net.Socket) => void) {
  const sockets = new Set<net.Socket>();
  const server = net.createServer((socket) => {
    sockets.add(socket);
    socket.on('error', () => {});
    onConnection(socket);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as net.AddressInfo;
  return {
    port,
    close: () => {
      for (const socket of sockets) socket.destroy();
      server.close();
    },
  };
}

async function closedPort(): Promise<number> {
  const server = net.createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as net.AddressInfo;
  await new Promise((resolve) => server.close(resolve));
  return port;
}
