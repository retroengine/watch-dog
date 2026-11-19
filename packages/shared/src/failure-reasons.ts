/** Why a check failed (section 8.11). The same list feeds Zod schemas and the database CHECK constraint. */
export const FAILURE_REASONS = [
  'blocked_target',
  'dns',
  'refused',
  'unreachable',
  'connect_timeout',
  'timeout',
  'reset',
  'tls',
  'protocol',
  'too_many_redirects',
  'redirect_loop',
  'status',
  'keyword',
  'json',
  'assertion',
  'heartbeat_missed',
  'heartbeat_failed',
  'engine_network',
  'unknown',
] as const;

export type FailureReason = (typeof FAILURE_REASONS)[number];
