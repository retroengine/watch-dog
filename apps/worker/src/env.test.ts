import { describe, expect, it } from 'vitest';
import { loadEnv } from './env';

const production = {
  NODE_ENV: 'production',
  APP_URL: 'https://watchdog.example',
  DATABASE_URL: 'postgres://u:p@postgres:5432/db',
  ENCRYPTION_KEYS: `v1:${Buffer.alloc(32, 7).toString('base64')}`,
  ENCRYPTION_KEY_CURRENT: 'v1',
  SIGNING_SECRET: 's'.repeat(32),
  SMTP_URL: 'smtp://user:pass@smtp.example.in:587?requireTLS=true',
  EMAIL_FROM_ALERTS: 'Watchdog Alerts <alerts@notify.example.in>',
};

describe('worker loadEnv', () => {
  it('accepts a production environment with SMTP over TLS', () => {
    expect(loadEnv(production)).toMatchObject({ NODE_ENV: 'production', WORKER_ROLES: ['engine', 'notifier', 'jobs'] });
  });

  it('takes the VAPID keys as a pair, with a contact subject, and allows a subject alone', () => {
    const publicKey = 'B'.repeat(87);
    const privateKey = 'p'.repeat(43);
    expect(loadEnv({ ...production, VAPID_SUBJECT: 'mailto:ops@example.in' }).VAPID_PUBLIC_KEY).toBeUndefined();
    expect(() => loadEnv({ ...production, VAPID_PUBLIC_KEY: publicKey })).toThrow(/VAPID_PRIVATE_KEY: Set/);
    expect(() => loadEnv({ ...production, VAPID_PUBLIC_KEY: publicKey, VAPID_PRIVATE_KEY: privateKey })).toThrow(
      /VAPID_SUBJECT: Required/,
    );
    const env = loadEnv({
      ...production,
      VAPID_PUBLIC_KEY: publicKey,
      VAPID_PRIVATE_KEY: privateKey,
      VAPID_SUBJECT: 'https://watchdog.example/contact',
    });
    expect(env.VAPID_SUBJECT).toBe('https://watchdog.example/contact');
  });

  it('refuses a plain-HTTP RDAP bootstrap URL in production', () => {
    expect(loadEnv(production).RDAP_BOOTSTRAP_URL).toBe('https://data.iana.org/rdap/dns.json');
    expect(() => loadEnv({ ...production, RDAP_BOOTSTRAP_URL: 'http://data.iana.org/rdap/dns.json' })).toThrow(
      /RDAP_BOOTSTRAP_URL: Must be https/,
    );
  });

  it('refuses plain smtp:// in production, where STARTTLS can be stripped', () => {
    expect(() => loadEnv({ ...production, SMTP_URL: 'smtp://smtp.example.in:587' })).toThrow(/SMTP_URL: Must be smtps/);
  });

  it.each([
    ['SMTP_URL', 'smtps://user:hunter2-secret@[bad:465'],
    ['EXTERNAL_HEARTBEAT_URL', 'https://hc.example:99999/ping/hunter2-secret'],
    ['APP_URL', 'https://[hunter2-secret'],
  ])('names a malformed %s without printing it, so secrets stay out of startup logs', (key, value) => {
    const attempt = () => loadEnv({ ...production, [key]: value });
    expect(attempt).toThrow(new RegExp(`${key}: `));
    expect(attempt).not.toThrow(TypeError);
    expect(attempt).not.toThrow(/hunter2-secret/);
  });

  it('refuses development or test inside a Docker image, where they would relax the SSRF guard', () => {
    for (const NODE_ENV of ['development', 'test']) {
      expect(() => loadEnv({ ...production, APP_URL: 'http://localhost:5173', NODE_ENV, WATCHDOG_IMAGE: '1' })).toThrow(
        /NODE_ENV: Must be production in a Docker image/,
      );
    }
    expect(loadEnv({ ...production, WATCHDOG_IMAGE: '1' }).WATCHDOG_IMAGE).toBe(true);
  });
});
