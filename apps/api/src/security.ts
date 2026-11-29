import {
  assertKeyRingAllowedIn,
  assertPolicyAllowedIn,
  hostOf,
  parseKeyRing,
  type KeyRing,
  type TargetPolicy,
} from '@watchdog/core';
import type { Env } from './env';

/**
 * The key ring and target policy, built once at startup. Refuses the development key and relaxed policies
 * outside development and test. Watchdog's own domain (and its subdomains) is never a valid target.
 */
export function buildSecurity(
  env: Env,
  extraBlockedHosts: readonly string[] = [],
): { keys: KeyRing; targetPolicy: TargetPolicy } {
  const keys = parseKeyRing(env.ENCRYPTION_KEYS, env.ENCRYPTION_KEY_CURRENT);
  assertKeyRingAllowedIn(env.NODE_ENV, keys);
  const targetPolicy: TargetPolicy = {
    allowPrivateTargets: env.ALLOW_PRIVATE_TARGETS,
    allowAnyPort: env.ALLOW_PRIVATE_TARGETS,
    blockedHosts: new Set([hostOf(new URL(env.APP_URL)), ...extraBlockedHosts]),
  };
  assertPolicyAllowedIn(env.NODE_ENV, targetPolicy, { extraCa: false });
  return { keys, targetPolicy };
}
