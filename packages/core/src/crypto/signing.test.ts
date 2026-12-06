import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { signLink, signToken, verifyLink, verifyToken } from './signing';

const SECRET = 'a-test-signing-secret-of-enough-length';
const now = new Date('2026-10-22T04:35:00Z');
const inAnHour = new Date(now.getTime() + 3600_000);

describe('signToken and verifyToken', () => {
  it('returns the payload of a valid token', () => {
    const token = signToken(SECRET, { id: 'abc' }, inAnHour);
    expect(verifyToken(SECRET, token, now)).toMatchObject({ id: 'abc' });
  });

  it('rejects an expired token', () => {
    const token = signToken(SECRET, { id: 'abc' }, inAnHour);
    expect(verifyToken(SECRET, token, new Date(inAnHour.getTime() + 1000))).toBeNull();
  });

  it('rejects a token whose payload was changed', () => {
    const token = signToken(SECRET, { id: 'abc' }, inAnHour);
    const [, mac] = token.split('.');
    const forged = Buffer.from(JSON.stringify({ id: 'xyz', exp: inAnHour.getTime() / 1000 })).toString('base64url');
    expect(verifyToken(SECRET, `${forged}.${mac}`, now)).toBeNull();
  });

  it('rejects a token signed with another secret', () => {
    const token = signToken('some-other-secret-entirely-different', { id: 'abc' }, inAnHour);
    expect(verifyToken(SECRET, token, now)).toBeNull();
  });

  it('rejects malformed tokens without throwing', () => {
    for (const token of ['', '.', 'abc', 'a.b.c', 'not base64.!!!', `${'x'.repeat(10)}.`]) {
      expect(verifyToken(SECRET, token, now)).toBeNull();
    }
  });

  it('rejects a correctly signed payload that is not an object with a numeric expiry', () => {
    const sign = (value: unknown) => {
      const body = Buffer.from(JSON.stringify(value)).toString('base64url');
      return `${body}.${createHmac('sha256', SECRET).update(body).digest('base64url')}`;
    };
    expect(verifyToken(SECRET, sign([1, 2]), now)).toBeNull();
    expect(verifyToken(SECRET, sign({ id: 'abc' }), now)).toBeNull();
    expect(verifyToken(SECRET, sign({ id: 'abc', exp: '9999999999' }), now)).toBeNull();
  });
});

describe('signLink and verifyLink', () => {
  it('returns the id for the purpose it was signed for, and null for any other', () => {
    const token = signLink(SECRET, 'feedback', 'delivery-1', now);
    expect(verifyLink(SECRET, 'feedback', token, now)).toBe('delivery-1');
    expect(verifyLink(SECRET, 'verify_channel', token, now)).toBeNull();
  });

  it('expires verification links after a day and feedback links after 30 days', () => {
    const verify = signLink(SECRET, 'verify_channel', 'channel-1', now);
    const feedback = signLink(SECRET, 'feedback', 'delivery-1', now);
    const later = (hours: number) => new Date(now.getTime() + hours * 3600_000);
    expect(verifyLink(SECRET, 'verify_channel', verify, later(23))).toBe('channel-1');
    expect(verifyLink(SECRET, 'verify_channel', verify, later(25))).toBeNull();
    expect(verifyLink(SECRET, 'feedback', feedback, later(29 * 24))).toBe('delivery-1');
    expect(verifyLink(SECRET, 'feedback', feedback, later(31 * 24))).toBeNull();
  });
});
