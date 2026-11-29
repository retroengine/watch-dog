import { describe, expect, it } from 'vitest';
import { redactSecrets } from './redact';

describe('redactSecrets', () => {
  const secret = 'Bearer sk_live_abcdef123456';

  it('masks a secret echoed as sent, URL-encoded, base64, or as its bare token', () => {
    const echoes = [
      `{"authorization":"${secret}"}`,
      `?auth=${encodeURIComponent(secret)}`,
      Buffer.from(secret).toString('base64'),
      'invalid token: sk_live_abcdef123456',
    ];
    for (const text of echoes) {
      const out = redactSecrets(text, [secret]);
      expect(out).toContain('••••');
      expect(out).not.toContain('sk_live_abcdef123456');
    }
  });

  it('leaves text alone when no secret appears, and skips very short values', () => {
    expect(redactSecrets('all good', [secret])).toBe('all good');
    expect(redactSecrets('a1b', ['a1'])).toBe('a1b');
  });
});
