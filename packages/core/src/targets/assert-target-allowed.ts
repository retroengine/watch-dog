import { AppError } from '@watchdog/shared';
import { parseTarget, parseTcpTarget, TargetNotAllowedError, type TargetPolicy, type TcpTarget } from './target';

/**
 * The API's check before saving a monitor or queuing a test run: syntax and policy only. It never
 * resolves DNS or connects; the worker checks resolved addresses on every check (section M4).
 */
export function assertTargetAllowed(raw: string, policy: TargetPolicy): URL {
  try {
    return parseTarget(raw, policy);
  } catch (error) {
    if (error instanceof TargetNotAllowedError) {
      throw new AppError('TARGET_NOT_ALLOWED', error.message, { url: [error.message] });
    }
    throw error;
  }
}

/** assertTargetAllowed for a TCP check's host and port. */
export function assertTcpTargetAllowed(host: string, port: number, policy: TargetPolicy): TcpTarget {
  try {
    return parseTcpTarget(host, port, policy);
  } catch (error) {
    if (error instanceof TargetNotAllowedError) {
      throw new AppError('TARGET_NOT_ALLOWED', error.message, { host: [error.message] });
    }
    throw error;
  }
}
