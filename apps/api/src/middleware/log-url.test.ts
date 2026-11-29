import { describe, expect, it } from 'vitest';
import { safeLogReq, safeLogUrl } from './log-url';

describe('safeLogUrl', () => {
  it('drops the query from auth URLs, where verification tokens live', () => {
    expect(safeLogUrl('/api/auth/verify-email?token=abc.def&callbackURL=/')).toBe('/api/auth/verify-email');
  });

  it('redacts the token segment of reset-password links', () => {
    expect(safeLogUrl('/api/auth/reset-password/tok123?callbackURL=/reset')).toBe(
      '/api/auth/reset-password/[redacted]',
    );
  });

  it('drops the parsed query and params from serialized auth requests', () => {
    const req = { id: '1', url: '/api/auth/verify-email?token=t', query: { token: 't' }, params: { splat: ['x'] } };
    expect(safeLogReq(req)).toEqual({ id: '1', url: '/api/auth/verify-email' });
    const other = { url: '/api/v1/me?a=1', query: { a: '1' } };
    expect(safeLogReq(other)).toBe(other);
  });

  it('leaves other URLs alone', () => {
    expect(safeLogUrl('/api/v1/me?x=1')).toBe('/api/v1/me?x=1');
    expect(safeLogUrl('/api/auth/sign-in/email')).toBe('/api/auth/sign-in/email');
  });
});
