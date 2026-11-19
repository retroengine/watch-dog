import { TargetNotAllowedError } from '@watchdog/core';
import type { FailureReason } from '@watchdog/shared';
import { ProbeError } from './errors';
import type { Marks } from './types';

// Socket and TLS error codes (sections 8.8 and 8.11). DNS codes are classified inside lookup(),
// because c-ares reuses names like ECONNREFUSED for "the DNS server refused".
const BY_CODE: Record<string, FailureReason> = {
  ENOTFOUND: 'dns',
  ENODATA: 'dns',
  ESERVFAIL: 'dns',
  ETIMEOUT: 'dns', // from the DNS resolver
  EAI_AGAIN: 'dns',
  ECONNREFUSED: 'refused',
  ECONNRESET: 'reset',
  EPIPE: 'reset',
  EHOSTUNREACH: 'unreachable',
  ENETUNREACH: 'unreachable',
  ETIMEDOUT: 'connect_timeout', // from a socket
  CERT_HAS_EXPIRED: 'tls',
  CERT_NOT_YET_VALID: 'tls',
  DEPTH_ZERO_SELF_SIGNED_CERT: 'tls',
  SELF_SIGNED_CERT_IN_CHAIN: 'tls',
  UNABLE_TO_VERIFY_LEAF_SIGNATURE: 'tls',
  UNABLE_TO_GET_ISSUER_CERT_LOCALLY: 'tls',
  ERR_TLS_CERT_ALTNAME_INVALID: 'tls',
};

export function classify(error: unknown, marks?: Marks): ProbeError {
  if (error instanceof ProbeError) return error;
  if (error instanceof TargetNotAllowedError) return new ProbeError('blocked_target', error.message, marks);
  const code = errorCode(error);
  const reason: FailureReason =
    BY_CODE[code] ??
    (code.startsWith('ERR_SSL_') || code.startsWith('ERR_TLS_')
      ? 'tls'
      : code.startsWith('HPE_') || code.startsWith('Z_') || code === 'ERR_HTTP_HEADERS_TOO_LARGE'
        ? 'protocol'
        : 'unknown');
  return new ProbeError(reason, shortMessage(error), marks, code || undefined);
}

export function errorCode(error: unknown): string {
  if (typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string') {
    return error.code;
  }
  return '';
}

function shortMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  const firstLine = message.split('\n', 1)[0] ?? '';
  return firstLine.length > 200 ? `${firstLine.slice(0, 197)}...` : firstLine;
}
