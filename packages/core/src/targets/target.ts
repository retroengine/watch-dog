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
   * Tests only: exact loopback addresses (127.0.0.0/8) treated as public. Lets the SSRF suite reach
   * one loopback address while proving every other private address is still refused. Anything outside
   * 127.0.0.0/8 is ignored, so this can never open cloud metadata or a private network.
   */
  allowAddresses?: ReadonlySet<string>;
};

/**
 * The one way the API and the worker build their policy, so the two can't drift apart. Watchdog's own
 * domain is always blocked (with its subdomains), plus any hosts in BLOCKED_TARGET_HOSTS.
 */
export function buildTargetPolicy(options: {
  appUrl: string;
  allowPrivateTargets: boolean;
  extraBlockedHosts?: readonly string[];
}): TargetPolicy {
  const blocked = [hostOf(new URL(options.appUrl)), ...(options.extraBlockedHosts ?? [])]
    .map((h) => h.trim().toLowerCase().replace(/\.+$/, ''))
    .filter(Boolean);
  return {
    allowPrivateTargets: options.allowPrivateTargets,
    // Development: the mock target listens on ports outside 80/443/8080/8443.
    allowAnyPort: options.allowPrivateTargets,
    blockedHosts: new Set(blocked),
  };
}

export const SAFE_TARGET_POLICY: TargetPolicy = {
  allowPrivateTargets: false,
  allowAnyPort: false,
  blockedHosts: new Set(),
};

/** True if the policy lets the probe connect to this resolved address. */
export function isAllowedAddress(address: string, policy: TargetPolicy): boolean {
  if (policy.allowPrivateTargets || isPublicAddress(address)) return true;
  return (policy.allowAddresses?.has(address) ?? false) && isIpv4Loopback(address);
}

function isIpv4Loopback(address: string): boolean {
  return net.isIPv4(address) && address.startsWith('127.');
}

/**
 * Refuses every policy relaxation outside development and tests (section 12.6): private targets, any port,
 * test addresses and extra CAs. Fails closed: a missing or misspelt NODE_ENV counts as production.
 */
export function assertPolicyAllowedIn(nodeEnv: string | undefined, policy: TargetPolicy, extra: { extraCa: boolean }) {
  if (nodeEnv === 'development' || nodeEnv === 'test') return;
  const relaxed = [
    policy.allowPrivateTargets && 'allowPrivateTargets',
    policy.allowAnyPort && 'allowAnyPort',
    (policy.allowAddresses?.size ?? 0) > 0 && 'allowAddresses',
    extra.extraCa && 'extraCa',
  ].filter(Boolean);
  if (relaxed.length > 0) {
    throw new Error(`Refusing to start: ${relaxed.join(', ')} allowed only when NODE_ENV is development or test`);
  }
}

function isBlockedHost(host: string, blockedHosts: ReadonlySet<string>): boolean {
  if (blockedHosts.has(host)) return true;
  // Subdomains of a blocked host are blocked too: blocking watchdog.example also blocks api.watchdog.example.
  for (let dot = host.indexOf('.'); dot !== -1; dot = host.indexOf('.', dot + 1)) {
    if (blockedHosts.has(host.slice(dot + 1))) return true;
  }
  return false;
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
    isBlockedHost(host, policy.blockedHosts) ||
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
