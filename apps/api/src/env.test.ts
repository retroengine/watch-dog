import { describe, expect, it } from 'vitest';
import { loadEnv } from './env';

const valid = { APP_URL: 'http://localhost:5173', DATABASE_URL: 'postgres://u:p@localhost:5432/db' };

describe('loadEnv', () => {
  it('fills defaults for optional variables', () => {
    expect(loadEnv(valid)).toMatchObject({ NODE_ENV: 'development', PORT: 3000, LOG_LEVEL: 'info' });
  });

  it('refuses to start without DATABASE_URL and names the variable', () => {
    expect(() => loadEnv({ APP_URL: valid.APP_URL })).toThrow(/DATABASE_URL/);
  });

  it('refuses an unknown log level', () => {
    expect(() => loadEnv({ ...valid, LOG_LEVEL: 'loud' })).toThrow(/LOG_LEVEL/);
  });
});
