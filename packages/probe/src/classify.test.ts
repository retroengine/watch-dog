import { TargetNotAllowedError } from '@watchdog/core';
import { describe, expect, it } from 'vitest';
import { classify } from './classify';
import { ProbeError } from './errors';

const withCode = (code: string) => Object.assign(new Error(`failed with ${code}`), { code });

describe('classify', () => {
  it.each([
    ['ECONNREFUSED', 'refused'],
    ['ECONNRESET', 'reset'],
    ['EPIPE', 'reset'],
    ['EHOSTUNREACH', 'unreachable'],
    ['ETIMEDOUT', 'connect_timeout'],
    ['ETIMEOUT', 'dns'],
    ['CERT_HAS_EXPIRED', 'tls'],
    ['ERR_TLS_CERT_ALTNAME_INVALID', 'tls'],
    ['DEPTH_ZERO_SELF_SIGNED_CERT', 'tls'],
    ['ERR_SSL_WRONG_VERSION_NUMBER', 'tls'],
    ['HPE_INVALID_CONSTANT', 'protocol'],
    ['Z_DATA_ERROR', 'protocol'],
    ['ESOMETHINGNEW', 'unknown'],
  ])('maps %s to %s and keeps the code', (code, reason) => {
    const result = classify(withCode(code));
    expect(result.reason).toBe(reason);
    expect(result.code).toBe(code);
  });

  it('turns a refused target into blocked_target', () => {
    expect(classify(new TargetNotAllowedError('no')).reason).toBe('blocked_target');
  });

  it('passes an existing ProbeError through unchanged', () => {
    const error = new ProbeError('timeout', 'late');
    expect(classify(error)).toBe(error);
  });

  it('handles values that are not errors', () => {
    expect(classify('boom').reason).toBe('unknown');
    expect(classify(undefined).message).toBe('undefined');
  });
});
