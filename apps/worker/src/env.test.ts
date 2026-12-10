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
