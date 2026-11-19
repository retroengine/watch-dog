import net from 'node:net';
import { isPublicAddress } from './address';

const ALLOWED_PORTS = new Set([80, 443, 8080, 8443]);
const BLOCKED_SUFFIXES = ['.localhost', '.local', '.internal', '.home.arpa'];

export class TargetNotAllowedError extends Error {
  override name = 'TargetNotAllowedError';
}

export type TargetPolicy = {
  /** Development and tests only; refused in production by env validation. */
  allowPrivateTargets: boolean;
  /** Tests only: allows ports outside 80, 443, 8080, 8443. */
  allowAnyPort: boolean;
  /** Hostnames refused for everyone (admin abuse list, M11). Lower-case, no trailing dot. */
  blockedHosts: ReadonlySet<string>;
  /**
   * Tests only: exact private addresses treated as public. Lets the SSRF suite reach one
   * loopback address while proving every other private address is still refused.
   */
  allowAddresses?: ReadonlySet<string>;
};

export const SAFE_TARGET_POLICY: TargetPolicy = {
  allowPrivateTargets: false,
  allowAnyPort: false,
  blockedHosts: new Set(),
};

/** True if the policy lets the probe connect to this resolved address. */
export function isAllowedAddress(address: string, policy: TargetPolicy): boolean {
  return policy.allowPrivateTargets || isPublicAddress(address) || (policy.allowAddresses?.has(address) ?? false);
}

/**
 * Parses and validates a URL before any network activity (section M1 step 3).
 * Checks the WHATWG-parsed hostname, never the raw string: `http://0x7f.1/` is already `127.0.0.1` here.
 * IP literals are checked explicitly because Node never calls `lookup` for them.
 */
export function parseTarget(raw: string, policy: TargetPolicy): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new TargetNotAllowedError('Not a valid URL');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new TargetNotAllowedError('Only http and https URLs are allowed');
  }
  if (url.username || url.password) {
    throw new TargetNotAllowedError('Put credentials in headers, not in the URL');
  }
  const port = url.port ? Number(url.port) : url.protocol === 'https:' ? 443 : 80;
  if (!policy.allowAnyPort && !ALLOWED_PORTS.has(port)) {
    throw new TargetNotAllowedError(`Port ${port} is not allowed`);
  }
  const host = hostOf(url);
  if (
    host === '' ||
    host === 'localhost' ||
    policy.blockedHosts.has(host) ||
    BLOCKED_SUFFIXES.some((s) => host.endsWith(s))
  ) {
    throw new TargetNotAllowedError('This host is not allowed');
  }
  if (net.isIP(host) && !isAllowedAddress(host, policy)) {
    throw new TargetNotAllowedError('Private, local and reserved addresses are not allowed');
  }
  return url;
}

/** The host to check: lower-case, without IPv6 brackets or a trailing dot (`localhost.` is `localhost`). */
export function hostOf(url: URL): string {
  let h = url.hostname.toLowerCase();
  if (h.startsWith('[')) h = h.slice(1, -1);
  while (h.endsWith('.')) h = h.slice(0, -1);
  return h;
}
