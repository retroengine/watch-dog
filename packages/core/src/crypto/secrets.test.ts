import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { maskHeaders, openHeaders, sealHeader } from './secret-headers';
import { keyIdOf, open, parseKeyRing, seal, SecretError } from './secrets';

const key = () => randomBytes(32).toString('base64');
const ring = parseKeyRing(`v1:${key()}`, 'v1');

describe('seal and open', () => {
  it('round-trips a value', () => {
    const sealed = seal(ring, 'Bearer sk_live_123', 'monitor:a:secret:authorization');
    expect(open(ring, sealed, 'monitor:a:secret:authorization')).toBe('Bearer sk_live_123');
  });

  it('never produces the same ciphertext twice, because every seal uses a fresh IV', () => {
    const a = seal(ring, 'same', 'ctx');
    const b = seal(ring, 'same', 'ctx');
    expect(a).not.toBe(b);
    expect(a.split('.')[1]).not.toBe(b.split('.')[1]);
  });

  it('fails with the wrong context, so a ciphertext cannot be moved to another row or header', () => {
    const sealed = seal(ring, 'secret', 'monitor:a:secret:authorization');
    expect(() => open(ring, sealed, 'monitor:b:secret:authorization')).toThrow(SecretError);
    expect(() => open(ring, sealed, 'monitor:a:secret:x-api-key')).toThrow(SecretError);
  });

  it('fails when any part of the ciphertext is tampered with', () => {
    const sealed = seal(ring, 'secret value', 'ctx');
    const [id, iv, tag, data] = sealed.split('.') as [string, string, string, string];
    const flip = (s: string) => {
      const b = Buffer.from(s, 'base64url');
      b[0] = (b[0] ?? 0) ^ 1;
      return b.toString('base64url');
    };
    for (const bad of [
      `${id}.${flip(iv)}.${tag}.${data}`,
      `${id}.${iv}.${flip(tag)}.${data}`,
      `${id}.${iv}.${tag}.${flip(data)}`,
    ]) {
      expect(() => open(ring, bad, 'ctx')).toThrow(SecretError);
    }
    expect(() => open(ring, `${id}.${iv}.${tag}`, 'ctx')).toThrow(SecretError);
    expect(() => open(ring, `${sealed}.extra`, 'ctx')).toThrow(SecretError);
  });

  it('opens data sealed with an old key after a new key becomes current', () => {
    const k1 = key();
    const old = parseKeyRing(`v1:${k1}`, 'v1');
    const sealed = seal(old, 'kept', 'ctx');
    const rotated = parseKeyRing(`v1:${k1},v2:${key()}`, 'v2');
    expect(open(rotated, sealed, 'ctx')).toBe('kept');
    expect(keyIdOf(seal(rotated, 'new', 'ctx'))).toBe('v2');
  });

  it('fails for a key id no longer in the ring', () => {
    const sealed = seal(parseKeyRing(`v1:${key()}`, 'v1'), 'x', 'ctx');
    expect(() => open(parseKeyRing(`v2:${key()}`, 'v2'), sealed, 'ctx')).toThrow(SecretError);
  });
});

describe('parseKeyRing', () => {
  it.each([
    ['a short key', `v1:${randomBytes(16).toString('base64')}`, 'v1'],
    ['a missing current key', `v1:${randomBytes(32).toString('base64')}`, 'v2'],
    ['the .env.example placeholder', 'v1:REPLACE_WITH_BASE64_32_BYTES', 'v1'],
    ['a key without an id', randomBytes(32).toString('base64'), 'v1'],
    ['a duplicate id', `v1:${randomBytes(32).toString('base64')},v1:${randomBytes(32).toString('base64')}`, 'v1'],
  ])('refuses %s', (_label, spec, current) => {
    expect(() => parseKeyRing(spec, current)).toThrow(SecretError);
  });
});

it('never echoes key material in a key-ring error', () => {
  const key = randomBytes(32).toString('base64');
  expect(() => parseKeyRing(key, 'v1')).toThrow('Encryption key number 1');
  try {
    parseKeyRing(key, 'v1');
  } catch (e) {
    expect((e as Error).message).not.toContain(key.slice(0, 6));
  }
});

describe('secret headers', () => {
  it('seal per header, open with the same owner, and mask with a hint only for long values', () => {
    const stored = {
      Authorization: sealHeader(ring, 'monitor:m1', 'Authorization', 'Bearer abcdefgh4f2a'),
      'X-Pin': sealHeader(ring, 'monitor:m1', 'X-Pin', '1234'),
    };
    expect(JSON.stringify(stored)).not.toContain('Bearer abcdefgh');
    expect(openHeaders(ring, 'monitor:m1', stored)).toEqual({ Authorization: 'Bearer abcdefgh4f2a', 'X-Pin': '1234' });
    expect(maskHeaders(stored)).toEqual([
      { name: 'Authorization', value: '••••4f2a' },
      { name: 'X-Pin', value: '••••' },
    ]);
    expect(() => openHeaders(ring, 'monitor:m2', stored)).toThrow(SecretError);
  });
});

describe('assertKeyRingAllowedIn', () => {
  const devRing = parseKeyRing(`dev:${Buffer.from('dev-only-insecure-key-32-bytes!!').toString('base64')}`, 'dev');
  it('allows the development key in development and test only', async () => {
    const { assertKeyRingAllowedIn } = await import('./secrets');
    expect(() => assertKeyRingAllowedIn('development', devRing)).not.toThrow();
    expect(() => assertKeyRingAllowedIn('test', devRing)).not.toThrow();
    for (const env of ['production', undefined, 'prod'])
      expect(() => assertKeyRingAllowedIn(env, devRing)).toThrow(SecretError);
    expect(() => assertKeyRingAllowedIn('production', ring)).not.toThrow();
  });
});
