/** Why a check failed (section 8.11). The same list feeds the Zod schemas and the metrics' reason label. */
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
  'redirect_not_followed',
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

/** One plain-language sentence per reason, for alerts and the UI when no more specific message exists. */
export const FAILURE_REASON_TEXT: Record<FailureReason, string> = {
  blocked_target: 'The address is not allowed (it points to a private or reserved network).',
  dns: "The domain name couldn't be found.",
  refused: 'The server refused the connection.',
  unreachable: "The server's network couldn't be reached.",
  connect_timeout: "The server didn't accept a connection in time.",
  timeout: "The server didn't respond in time.",
  reset: 'The connection was cut off.',
  tls: 'The secure connection (certificate) failed.',
  protocol: 'The server sent an invalid response.',
  too_many_redirects: 'The page redirected too many times.',
  redirect_loop: 'The page redirects in a loop.',
  redirect_not_followed:
    "The site answered with a redirect to a site Watchdog already checks as often as it allows, so it wasn't followed. This check doesn't count as down.",
  status: 'The server answered with an unexpected status code.',
  keyword: 'The expected text was not on the page.',
  json: 'The JSON response did not match the rules.',
  assertion: 'A response check failed.',
  heartbeat_missed: 'The expected heartbeat did not arrive.',
  heartbeat_failed: 'The job reported a failure.',
  engine_network: "Watchdog's own network had a problem.",
  unknown: 'The check failed for an unknown reason.',
};
