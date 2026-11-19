import { AppError } from '@watchdog/shared';
import { describe, expect, it } from 'vitest';
import { toAppError } from './error-handler';

describe('toAppError', () => {
  it('passes an AppError through', () => {
    const e = new AppError('QUOTA_EXCEEDED', 'full');
    expect(toAppError(e)).toBe(e);
  });

  it.each(['ECONNREFUSED', 'ECONNRESET', 'EPIPE', '57P01', '57P02', '57P03', '53300', '08006'])(
    'maps database code %s to SERVICE_UNAVAILABLE',
    (code) => {
      expect(toAppError(Object.assign(new Error('x'), { code })).code).toBe('SERVICE_UNAVAILABLE');
    },
  );

  it('maps a dropped pg connection without a code to SERVICE_UNAVAILABLE', () => {
    expect(toAppError(new Error('Connection terminated unexpectedly')).code).toBe('SERVICE_UNAVAILABLE');
  });

  it('maps anything else to INTERNAL_ERROR with a generic message', () => {
    const mapped = toAppError(new Error('secret detail'));
    expect(mapped.code).toBe('INTERNAL_ERROR');
    expect(mapped.message).toBe('Something went wrong');
    expect(toAppError(null).code).toBe('INTERNAL_ERROR');
  });
});
