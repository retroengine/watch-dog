import { startMockTarget, type MockTarget } from '@watchdog/mock-target';
import https from 'node:https';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createGuardedAgent, getJson } from './get-json';
import { postJson } from './post-json';
import { probeTcp } from './tcp-probe';
import { expectFailure, expectOk, probe, tableResolver, testDeps } from './test-helpers';

// `internal` stands for a private service on 127.0.0.1 that must never receive a connection.
// `entry` listens on 127.0.0.2, the one address the policy treats as public, so redirect and
// rebinding attacks have an allowed starting point. Both share a port, as a rebinding attacker would.
let entry: MockTarget;
let internal: MockTarget;
let port: number;

beforeAll(async () => {
  entry = await startMockTarget({ host: '127.0.0.2', httpsPorts: false });
  port = entry.httpPort;
  internal = await startMockTarget({ host: '127.0.0.1', httpPort: port, httpsPorts: false });
});
afterAll(async () => {
  await entry.close();
  await internal.close();
});

const strict = { allowPrivateTargets: false, allowAnyPort: true, allowAddresses: new Set(['127.0.0.2']) };

describe('SSRF guard', () => {
  it('blocks every form of an internal address before any connection is made', async () => {
    const { resolver } = tableResolver({
      'evil.test': ['127.0.0.1'],
      'mixed.test': ['93.184.215.14', '127.0.0.1'],
      'v6.test': ['::1'],
      'mapped.test': ['::ffff:127.0.0.1'],
      'metadata.test': ['169.254.169.254'],
      'both-families.test': ['127.0.0.2', '::1'],
    });
    const deps = testDeps(strict, { resolver });
    const urls = [
      `http://127.0.0.1:${port}/ok`,
      `http://2130706433:${port}/ok`,
      `http://0x7f.1:${port}/ok`,
      `http://127.1:${port}/ok`,
      `http://0177.0.0.1:${port}/ok`,
      `http://0.0.0.0:${port}/ok`,
      `http://[::1]:${port}/ok`,
      `http://[::ffff:127.0.0.1]:${port}/ok`,
      `http://[::ffff:7f00:1]:${port}/ok`,
      `http://localhost:${port}/ok`,
      `http://localhost.:${port}/ok`,
      `http://evil.test:${port}/ok`,
      `http://evil.test.:${port}/ok`,
      `http://mixed.test:${port}/ok`,
      `http://v6.test:${port}/ok`,
      `http://mapped.test:${port}/ok`,
      `http://metadata.test:${port}/latest/meta-data/`,
      `http://169.254.169.254/latest/meta-data/`,
      `http://0:${port}/ok`,
      `http://[::]:${port}/ok`,
      `http://[::127.0.0.1]:${port}/ok`,
      `http://%31%32%37.0.0.1:${port}/ok`,
      `http://１２７.０.０.１:${port}/ok`,
      `http://127。0。0。1:${port}/ok`,
      `http://ｌｏｃａｌｈｏｓｔ:${port}/ok`,
      `http://loc%61lhost:${port}/ok`,
      `http://127.0.0.1..:${port}/ok`,
      `http://[64:ff9b::7f00:1]:${port}/ok`,
      `http://[2002:7f00:1::]:${port}/ok`,
      `http://both-families.test:${port}/ok`, // the allowed 127.0.0.2 plus ::1: one bad answer refuses all
    ];
    const before = internal.connectionCount();
    for (const url of urls) {
      const r = expectFailure(await probe(deps, url));
      expect(r.reason, url).toBe('blocked_target');
    }
    expect(internal.connectionCount() - before).toBe(0);
  });

  it('blocks a redirect from an allowed site to an internal address at the second hop', async () => {
    const deps = testDeps(strict);
    const before = internal.connectionCount();
    const entryBefore = entry.connectionCount();
    const r = expectFailure(
      await probe(deps, entry.url(`/redirect-to?url=${encodeURIComponent(`http://127.0.0.1:${port}/ok`)}`)),
    );
    expect(r.reason).toBe('blocked_target');
    expect(r.redirects).toHaveLength(1);
    expect(entry.connectionCount() - entryBefore).toBe(1);
    expect(internal.connectionCount() - before).toBe(0);
  });

  it('blocks a redirect to IPv4-mapped cloud metadata', async () => {
    const deps = testDeps(strict);
    const r = expectFailure(
      await probe(
        deps,
        entry.url(`/redirect-to?url=${encodeURIComponent('http://[::ffff:a9fe:a9fe]/latest/meta-data/')}`),
      ),
    );
    expect(r.reason).toBe('blocked_target');
    expect(r.redirects).toHaveLength(1);
  });

  it('blocks a redirect to a hostname that resolves to an internal address', async () => {
    const { resolver } = tableResolver({ 'evil.test': ['127.0.0.1'] });
    const deps = testDeps(strict, { resolver });
    const before = internal.connectionCount();
    const r = expectFailure(
      await probe(deps, entry.url(`/redirect-to?url=${encodeURIComponent(`http://evil.test:${port}/ok`)}`)),
    );
    expect(r.reason).toBe('blocked_target');
    expect(internal.connectionCount() - before).toBe(0);
  });

  it('never connects to the private address when DNS answers allowed first and private second', async () => {
    let call = 0;
    // resolve4 and resolve6 are both asked per lookup; switch answers per lookup, not per call.
    const { resolver, calls } = tableResolver({
      'rebind.test': () => (Math.floor(call++ / 2) === 0 ? ['127.0.0.2'] : ['127.0.0.1']),
    });
    const deps = testDeps(strict, { resolver });
    const before = internal.connectionCount();

    const first = expectOk(await probe(deps, `http://rebind.test:${port}/ok`));
    expect(first.remoteAddress).toBe('127.0.0.2');
    expect(first.timings.dnsMs).toBeGreaterThan(0);

    const second = expectFailure(await probe(deps, `http://rebind.test:${port}/ok`));
    expect(second.reason).toBe('blocked_target');
    expect(calls.length).toBeGreaterThanOrEqual(4);
    expect(internal.connectionCount() - before).toBe(0);
  });

  it('re-resolves on every redirect hop, so rebinding between hops is blocked too', async () => {
    let call = 0;
    const { resolver } = tableResolver({
      'rebind.test': () => (Math.floor(call++ / 2) === 0 ? ['127.0.0.2'] : ['127.0.0.1']),
    });
    const deps = testDeps(strict, { resolver });
    const before = internal.connectionCount();
    const r = expectFailure(await probe(deps, `http://rebind.test:${port}/redirect/1`));
    expect(r.reason).toBe('blocked_target');
    expect(r.redirects).toHaveLength(1);
    expect(internal.connectionCount() - before).toBe(0);
  });

  it('refuses ports outside 80, 443, 8080 and 8443 by default', async () => {
    const deps = testDeps({ allowPrivateTargets: false, allowAnyPort: false });
    const before = entry.connectionCount();
    const r = expectFailure(await probe(deps, entry.url('/ok')));
    expect(r.reason).toBe('blocked_target');
    expect(entry.connectionCount() - before).toBe(0);
  });
});

// The notifier's path to providers and users' webhooks (section M7): the same guard, and no redirects.
describe('SSRF guard for postJson', () => {
  const send = (deps: ReturnType<typeof testDeps>, url: string) =>
    postJson(url, { text: 'hello' }, { timeoutMs: 5000 }, deps);

  it('blocks webhooks pointing at internal addresses before any connection is made', async () => {
    const { resolver } = tableResolver({ 'evil.test': ['127.0.0.1'], 'mixed.test': ['127.0.0.2', '::1'] });
    const deps = testDeps(strict, { resolver });
    const before = internal.connectionCount();
    for (const url of [
      `http://127.0.0.1:${port}/headers`,
      `http://[::ffff:127.0.0.1]:${port}/headers`,
      `http://2130706433:${port}/headers`,
      `http://localhost:${port}/headers`,
      `http://evil.test:${port}/headers`,
      `http://mixed.test:${port}/headers`,
      'http://169.254.169.254/latest/meta-data/',
    ]) {
      const r = expectFailure(await send(deps, url));
      expect(r.reason, url).toBe('blocked_target');
    }
    expect(internal.connectionCount() - before).toBe(0);
  });

  it('never follows a redirect, so an allowed webhook can’t bounce the request inward', async () => {
    const deps = testDeps(strict);
    const before = internal.connectionCount();
    for (const status of [301, 302, 303, 307, 308]) {
      const target = encodeURIComponent(`http://127.0.0.1:${port}/headers`);
      const r = expectOk(await send(deps, entry.url(`/redirect-to?status=${status}&url=${target}`)));
      expect(r.statusCode).toBe(status);
      expect(r.redirects).toEqual([]);
    }
    expect(internal.connectionCount() - before).toBe(0);
  });

  it('sends JSON with the headers computed from the exact body', async () => {
    const deps = testDeps(strict);
    let signed = '';
    const r = expectOk(
      await postJson(
        entry.url('/headers'),
        { b: 1, a: 'x' },
        {
          timeoutMs: 5000,
          headers: (raw) => {
            signed = raw;
            return { 'x-signature': `len=${raw.length}`, 'content-type': 'text/plain' };
          },
        },
        deps,
      ),
    );
    const echoed = JSON.parse(r.body.bytes.toString('utf8')) as { method: string; headers: Record<string, string> };
    expect(signed).toBe('{"b":1,"a":"x"}');
    expect(echoed.method).toBe('POST');
    expect(echoed.headers['content-type']).toBe('application/json'); // callers can't change the type
    expect(echoed.headers['content-length']).toBe(String(signed.length));
    expect(echoed.headers['x-signature']).toBe(`len=${signed.length}`);
  });

  describe('beforeNewHost (per-host budgets for redirect hops, M11)', () => {
    const allow = (asked: string[]) => (host: string) => {
      asked.push(host);
      return { ok: true as const };
    };
    const redirectTo = (target: string) => entry.url(`/redirect-to?url=${encodeURIComponent(target)}`);

    it('asks before following a redirect to a new host, and sends nothing there when refused', async () => {
      const { resolver } = tableResolver({ 'other.test': ['127.0.0.2'] });
      const deps = testDeps(strict, { resolver });
      const asked: string[] = [];
      const before = entry.requests().length;
      const r = expectFailure(
        await probe(deps, redirectTo(`http://other.test:${port}/ok`), {
          beforeNewHost: (host) => {
            asked.push(host);
            return { ok: false, reason: 'redirect_not_followed', message: 'other.test has no budget left' };
          },
        }),
      );
      expect(asked).toEqual(['other.test']);
      expect(r.reason).toBe('redirect_not_followed'); // the caller's reason and message reach the result
      expect(r.message).toBe('other.test has no budget left');
      expect(r.redirects).toHaveLength(1);
      expect(entry.requests().slice(before)).toHaveLength(1); // only the first request, never /ok
    });

    it('follows the redirect when the new host is allowed', async () => {
      const { resolver } = tableResolver({ 'other.test': ['127.0.0.2'] });
      const deps = testDeps(strict, { resolver });
      const asked: string[] = [];
      const r = expectOk(
        await probe(deps, redirectTo(`http://other.test:${port}/ok`), { beforeNewHost: allow(asked) }),
      );
      expect(asked).toEqual(['other.test']);
      expect(r.statusCode).toBe(200);
    });

    it('asks with the host as monitors store it: lower case, without the trailing dot', async () => {
      const { resolver } = tableResolver({ 'other.test': ['127.0.0.2'], 'other.test.': ['127.0.0.2'] });
      const deps = testDeps(strict, { resolver });
      const asked: string[] = [];
      expectOk(await probe(deps, redirectTo(`http://OTHER.test.:${port}/ok`), { beforeNewHost: allow(asked) }));
      expect(asked).toEqual(['other.test']); // the same key as target_host, so the dot can't dodge a budget
    });

    it('counts a host and the same host with a trailing dot as one host', async () => {
      const { resolver } = tableResolver({ 'a.test': ['127.0.0.2'], 'a.test.': ['127.0.0.2'] });
      const deps = testDeps(strict, { resolver });
      const asked: string[] = [];
      const start = `http://a.test:${port}/redirect-to?url=${encodeURIComponent(`http://a.test.:${port}/ok`)}`;
      expectOk(await probe(deps, start, { beforeNewHost: allow(asked) }));
      expect(asked).toEqual([]); // already contacted: charging it again would bill one host twice
    });

    it('can only refuse: a hop it allows to a name that resolves to an internal address is still blocked', async () => {
      const { resolver } = tableResolver({ 'sneaky.test': ['127.0.0.1'] });
      const deps = testDeps(strict, { resolver });
      const asked: string[] = [];
      const before = internal.connectionCount();
      const r = expectFailure(
        await probe(deps, redirectTo(`http://sneaky.test:${port}/ok`), { beforeNewHost: allow(asked) }),
      );
      expect(asked).toEqual(['sneaky.test']); // asked, and allowed...
      expect(r.reason).toBe('blocked_target'); // ...but the lookup still refuses the internal address
      expect(internal.connectionCount() - before).toBe(0);
    });

    it('never asks about a redirect that fails the target rules, and never connects there', async () => {
      const deps = testDeps(strict);
      const asked: string[] = [];
      const before = internal.connectionCount();
      const r = expectFailure(
        await probe(deps, redirectTo(`http://127.0.0.1:${port}/ok`), { beforeNewHost: allow(asked) }),
      );
      expect(r.reason).toBe('blocked_target');
      expect(asked).toEqual([]);
      expect(internal.connectionCount() - before).toBe(0);
    });

    it('does not ask again for redirects within hosts it already contacted', async () => {
      const deps = testDeps(strict);
      const asked: string[] = [];
      expectOk(await probe(deps, entry.url('/redirect/3'), { beforeNewHost: allow(asked) }));
      expect(asked).toEqual([]);
    });
  });
});

// TCP port checks (section M13 B): the same rules, without a URL. Any port is allowed, so the address
// rules are the whole guard.
describe('SSRF guard for TCP checks', () => {
  const tcp = (deps: ReturnType<typeof testDeps>, host: string) => probeTcp(host, port, 2000, deps);

  it('blocks every form of an internal address before any connection is made', async () => {
    const { resolver } = tableResolver({
      'evil.test': ['127.0.0.1'],
      'mixed.test': ['93.184.215.14', '127.0.0.1'],
      'v6.test': ['::1'],
      'mapped.test': ['::ffff:127.0.0.1'],
      'metadata.test': ['169.254.169.254'],
      'both-families.test': ['127.0.0.2', '::1'],
    });
    const deps = testDeps({ ...strict, allowAnyPort: false }, { resolver });
    const hosts = [
      '127.0.0.1',
      '2130706433',
      '0x7f.1',
      '127.1',
      '0177.0.0.1',
      '0.0.0.0',
      '0',
      '::1',
      '::',
      '::ffff:127.0.0.1',
      '::ffff:7f00:1',
      '::127.0.0.1',
      '64:ff9b::7f00:1',
      '2002:7f00:1::',
      'localhost',
      'localhost.',
      'ｌｏｃａｌｈｏｓｔ',
      '１２７.０.０.１',
      '127。0。0。1',
      '%31%32%37.0.0.1',
      'evil.test',
      'evil.test.',
      'mixed.test',
      'v6.test',
      'mapped.test',
      'metadata.test',
      '169.254.169.254',
      'both-families.test',
    ];
    const before = internal.connectionCount();
    for (const host of hosts) {
      const r = await tcp(deps, host);
      expect(r.ok, host).toBe(false);
      if (!r.ok) expect(r.reason, host).toBe('blocked_target');
    }
    expect(internal.connectionCount() - before).toBe(0);
  });

  it('refuses hosts that smuggle a port, a path or credentials', async () => {
    const deps = testDeps(strict);
    for (const host of ['127.0.0.2:22', '127.0.0.2/x', 'user@127.0.0.2', '[::1]', 'a b', '']) {
      const r = await tcp(deps, host);
      expect(r.ok, host).toBe(false);
    }
  });

  it('connects to an allowed address on any port, and sends nothing', async () => {
    const deps = testDeps(strict);
    const before = entry.connectionCount();
    const r = await tcp(deps, '127.0.0.2');
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.remoteAddress).toBe('127.0.0.2');
      expect(r.timings.connectMs).toBeGreaterThanOrEqual(0);
    }
    expect(entry.connectionCount() - before).toBe(1);
  });
});

// The daily jobs (RDAP, section M13 E) and web push (section M13 F) make requests too.
describe('SSRF guard for getJson and the guarded agent', () => {
  it('blocks getJson to a name that resolves to an internal address', async () => {
    const { resolver } = tableResolver({ 'rdap.evil.test': ['127.0.0.1'] });
    const before = internal.connectionCount();
    const r = expectFailure(
      await getJson(`http://rdap.evil.test:${port}/ok`, { timeoutMs: 2000 }, testDeps(strict, { resolver })),
    );
    expect(r.reason).toBe('blocked_target');
    expect(internal.connectionCount() - before).toBe(0);
  });

  it('refuses, in the push agent, a name that resolves to an internal address', async () => {
    const { resolver } = tableResolver({ 'push.evil.test': ['127.0.0.1'] });
    const agent = createGuardedAgent(testDeps(strict, { resolver }), 2000);
    const before = internal.connectionCount();
    const error = await new Promise<Error>((resolve) => {
      https
        .get(`https://push.evil.test:${port}/`, { agent }, () => resolve(new Error('connected')))
        .on('error', resolve);
    });
    expect(error.message).toMatch(/not allowed|private|blocked/i);
    expect(internal.connectionCount() - before).toBe(0);
  });
});
