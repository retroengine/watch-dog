import { describe, expect, it } from 'vitest';
import {
  assertPolicyAllowedIn,
  hostOf,
  isAllowedAddress,
  parseTarget,
  SAFE_TARGET_POLICY,
  TargetNotAllowedError,
} from './target';

const policy = SAFE_TARGET_POLICY;

describe('parseTarget', () => {
  it.each([
    ['ftp://example.com/', 'ftp scheme'],
    ['file:///etc/passwd', 'file scheme'],
    ['javascript:alert(1)', 'javascript scheme'],
    ['not a url', 'garbage'],
    ['http://user:pass@example.com/', 'credentials in the URL'],
    ['http://example.com:22/', 'port 22'],
    ['http://2130706433/', 'decimal IPv4 for 127.0.0.1'],
    ['http://0x7f.1/', 'hex short IPv4 for 127.0.0.1'],
    ['http://127.1/', 'short IPv4 for 127.0.0.1'],
    ['http://0177.0.0.1/', 'octal IPv4 for 127.0.0.1'],
    ['http://[::1]/', 'IPv6 loopback'],
    ['http://[::ffff:127.0.0.1]/', 'IPv4-mapped loopback'],
    ['http://169.254.169.254/latest/meta-data/', 'cloud metadata'],
    ['http://localhost/', 'localhost'],
    ['http://localhost./', 'localhost with a trailing dot'],
    ['http://LOCALHOST/', 'upper-case localhost'],
    ['http://app.localhost/', '.localhost suffix'],
    ['http://printer.local/', '.local suffix'],
    ['http://db.internal/', '.internal suffix'],
    ['http://router.home.arpa/', '.home.arpa suffix'],
  ])('rejects %s (%s)', (raw) => {
    expect(() => parseTarget(raw, policy)).toThrow(TargetNotAllowedError);
  });

  it.each([
    'https://example.com:443/',
    'http://example.com/',
    'https://example.com:8443/health',
    'http://8.8.8.8:8080/',
  ])('accepts %s', (raw) => {
    expect(parseTarget(raw, policy)).toBeInstanceOf(URL);
  });

  it('rejects subdomains of a blocked host but not look-alike names', () => {
    const blocked = { ...policy, blockedHosts: new Set(['watchdog.example']) };
    expect(() => parseTarget('https://api.watchdog.example/', blocked)).toThrow(TargetNotAllowedError);
    expect(() => parseTarget('https://a.b.watchdog.example/', blocked)).toThrow(TargetNotAllowedError);
    expect(parseTarget('https://notwatchdog.example/', blocked)).toBeInstanceOf(URL);
  });

  it('rejects hosts on the blocked list, ignoring case and a trailing dot', () => {
    const blocked = { ...policy, blockedHosts: new Set(['evil.example']) };
    expect(() => parseTarget('https://EVIL.example./', blocked)).toThrow(TargetNotAllowedError);
  });

  it('allows private IP literals and any port only when the policy says so', () => {
    const relaxed = { ...policy, allowPrivateTargets: true, allowAnyPort: true };
    expect(parseTarget('http://127.0.0.1:4000/ok', relaxed).port).toBe('4000');
    expect(() => parseTarget('http://localhost:4000/', relaxed)).toThrow(TargetNotAllowedError);
  });
});

describe('isAllowedAddress', () => {
  it('allows a listed test address but still refuses every other private address', () => {
    const p = { ...policy, allowAddresses: new Set(['127.0.0.2']) };
    expect(isAllowedAddress('127.0.0.2', p)).toBe(true);
    expect(isAllowedAddress('127.0.0.1', p)).toBe(false);
    expect(isAllowedAddress('8.8.8.8', p)).toBe(true);
  });

  it('ignores listed test addresses outside 127.0.0.0/8, so metadata and private networks stay closed', () => {
    const p = { ...policy, allowAddresses: new Set(['169.254.169.254', '10.0.0.5', '::1', '::ffff:127.0.0.2']) };
    for (const address of p.allowAddresses) expect(isAllowedAddress(address, p)).toBe(false);
  });
});

describe('assertPolicyAllowedIn', () => {
  it.each([
    [{ ...policy, allowPrivateTargets: true }, false, 'allowPrivateTargets'],
    [{ ...policy, allowAnyPort: true }, false, 'allowAnyPort'],
    [{ ...policy, allowAddresses: new Set(['127.0.0.2']) }, false, 'allowAddresses'],
    [policy, true, 'extraCa'],
  ])('refuses %# in production, naming %s', (p, extraCa, name) => {
    expect(() => assertPolicyAllowedIn('production', p, { extraCa })).toThrow(name);
  });

  it('allows the safe policy anywhere and relaxations only in development and test', () => {
    expect(() => assertPolicyAllowedIn('production', policy, { extraCa: false })).not.toThrow();
    expect(() => assertPolicyAllowedIn(undefined, policy, { extraCa: false })).not.toThrow();
    const relaxed = { ...policy, allowPrivateTargets: true, allowAnyPort: true };
    expect(() => assertPolicyAllowedIn('test', relaxed, { extraCa: true })).not.toThrow();
    expect(() => assertPolicyAllowedIn('development', relaxed, { extraCa: true })).not.toThrow();
  });

  it.each([undefined, '', 'prod', 'staging'])('treats NODE_ENV %j as production and refuses relaxations', (env) => {
    expect(() => assertPolicyAllowedIn(env, { ...policy, allowPrivateTargets: true }, { extraCa: false })).toThrow();
  });
});

describe('hostOf', () => {
  it('strips IPv6 brackets and trailing dots', () => {
    expect(hostOf(new URL('http://[2606:4700::1]/'))).toBe('2606:4700::1');
    expect(hostOf(new URL('http://Example.COM../'))).toBe('example.com');
  });
});
