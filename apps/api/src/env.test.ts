import { DEV_ONLY_SIGNING_SECRET } from '@watchdog/core';
import { describe, expect, it } from 'vitest';
import { DEV_ONLY_AUTH_SECRET, loadEnv } from './env';

const valid = {
  NODE_ENV: 'development',
  APP_URL: 'http://localhost:5173',
  DATABASE_URL: 'postgres://u:p@localhost:5432/db',
  BETTER_AUTH_SECRET: 'x'.repeat(32),
  ENCRYPTION_KEYS: `v1:${Buffer.alloc(32).toString('base64')}`,
  ENCRYPTION_KEY_CURRENT: 'v1',
  BETTER_AUTH_URL: 'http://localhost:5173',
  SMTP_URL: 'smtp://localhost:1025',
  EMAIL_FROM_ACCOUNT: 'Watchdog <account@test.example>',
  SIGNING_SECRET: 's'.repeat(32),
};
const production = {
  ...valid,
  NODE_ENV: 'production',
  APP_URL: 'https://watchdog.example',
  BETTER_AUTH_URL: 'https://watchdog.example',
  SMTP_URL: 'smtps://user:pass@smtp.example.in:465',
};

describe('loadEnv', () => {
  it('fills defaults for optional variables', () => {
    expect(loadEnv(valid)).toMatchObject({ PORT: 3000, LOG_LEVEL: 'info', BLOCKED_TARGET_HOSTS: [] });
  });

  it('refuses to start without NODE_ENV, so a missing value never means development', () => {
    const { NODE_ENV: _omitted, ...rest } = valid;
    expect(() => loadEnv(rest)).toThrow(/NODE_ENV/);
  });

  it('splits BLOCKED_TARGET_HOSTS on commas', () => {
    expect(loadEnv({ ...valid, BLOCKED_TARGET_HOSTS: 'watchdog.io, status.watchdog.io' }).BLOCKED_TARGET_HOSTS).toEqual(
      ['watchdog.io', 'status.watchdog.io'],
    );
  });

  it('refuses to start without DATABASE_URL and names the variable', () => {
    expect(() => loadEnv({ APP_URL: valid.APP_URL })).toThrow(/DATABASE_URL/);
  });

  it('refuses a short BETTER_AUTH_SECRET and says how to make one', () => {
    expect(() => loadEnv({ ...valid, BETTER_AUTH_SECRET: 'short' })).toThrow(/openssl rand/);
  });

  it('accepts the .env.example placeholder secret in development', () => {
    expect(
      loadEnv({ ...valid, NODE_ENV: 'development', BETTER_AUTH_SECRET: DEV_ONLY_AUTH_SECRET }).BETTER_AUTH_SECRET,
    ).toBe(DEV_ONLY_AUTH_SECRET);
  });

  it('refuses the .env.example placeholder secret in production', () => {
    expect(() => loadEnv({ ...valid, NODE_ENV: 'production', BETTER_AUTH_SECRET: DEV_ONLY_AUTH_SECRET })).toThrow(
      /BETTER_AUTH_SECRET: The development placeholder is not allowed in production/,
    );
  });

  it('refuses the .env.example signing secret in production, and a missing one anywhere', () => {
    const prod = {
      ...valid,
      NODE_ENV: 'production',
      APP_URL: 'https://watchdog.example',
      BETTER_AUTH_URL: 'https://watchdog.example',
    };
    expect(() => loadEnv({ ...prod, SIGNING_SECRET: DEV_ONLY_SIGNING_SECRET })).toThrow(
      /SIGNING_SECRET: The development placeholder is not allowed in production/,
    );
    const { SIGNING_SECRET: _omitted, ...rest } = valid;
    expect(() => loadEnv(rest)).toThrow(/SIGNING_SECRET/);
  });

  it('refuses http:// URLs in production, because session cookies would lose Secure', () => {
    const prod = { ...valid, NODE_ENV: 'production' };
    expect(() => loadEnv(prod)).toThrow(/APP_URL: Must be https/);
    expect(() => loadEnv(prod)).toThrow(/BETTER_AUTH_URL: Must be https/);
  });

  it('refuses a BETTER_AUTH_URL on another origin than APP_URL in production', () => {
    const prod = {
      ...valid,
      NODE_ENV: 'production',
      APP_URL: 'https://watchdog.example',
      BETTER_AUTH_URL: 'https://auth.other.example',
    };
    expect(() => loadEnv(prod)).toThrow(/BETTER_AUTH_URL: Must have the same origin as APP_URL/);
  });

  it('accepts matching https URLs, a real secret and SMTP over TLS in production', () => {
    expect(loadEnv(production).NODE_ENV).toBe('production');
  });

  it('refuses plain smtp:// in production, where STARTTLS can be stripped and reset links read', () => {
    expect(() => loadEnv({ ...production, SMTP_URL: 'smtp://smtp.example.in:587' })).toThrow(
      /SMTP_URL: Must be smtps:\/\/, or smtp:\/\/ with \?requireTLS=true/,
    );
  });

  it('names a malformed SMTP_URL without printing it, so the password stays out of startup logs', () => {
    const attempt = () => loadEnv({ ...production, SMTP_URL: 'smtps://user:hunter2-secret@[bad:465' });
    expect(attempt).toThrow(/SMTP_URL: /);
    expect(attempt).not.toThrow(TypeError);
    expect(attempt).not.toThrow(/hunter2-secret/);
  });

  it('refuses development or test inside a Docker image, where they would relax the SSRF guard', () => {
    for (const NODE_ENV of ['development', 'test']) {
      expect(() => loadEnv({ ...valid, NODE_ENV, WATCHDOG_IMAGE: '1' })).toThrow(
        /NODE_ENV: Must be production in a Docker image/,
      );
    }
    expect(loadEnv({ ...production, WATCHDOG_IMAGE: '1' }).WATCHDOG_IMAGE).toBe(true);
  });

  it('refuses ALLOW_PRIVATE_TARGETS=true in production', () => {
    const prod = {
      ...valid,
      NODE_ENV: 'production',
      APP_URL: 'https://watchdog.example',
      BETTER_AUTH_URL: 'https://watchdog.example',
      ALLOW_PRIVATE_TARGETS: 'true',
    };
    expect(() => loadEnv(prod)).toThrow(/ALLOW_PRIVATE_TARGETS: Must never be true in production/);
  });

  it('treats empty optional OAuth variables as unset', () => {
    expect(loadEnv({ ...valid, GOOGLE_CLIENT_ID: '' }).GOOGLE_CLIENT_ID).toBeUndefined();
  });

  it('refuses an unknown log level', () => {
    expect(() => loadEnv({ ...valid, LOG_LEVEL: 'loud' })).toThrow(/LOG_LEVEL/);
  });
});
