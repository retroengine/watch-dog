import {
  dueDomains,
  parseRdapBootstrap,
  parseRdapDomain,
  rdapDomainUrl,
  rdapServerFor,
  saveDomainLookup,
  type DomainLookup,
  type RdapServers,
} from '@watchdog/core';
import type { Db } from '@watchdog/db';
import { getJson, type ProbeDeps, type ProbeResult } from '@watchdog/probe';
import { retryAfterMs } from '../notifier/retry';
import type { JobDeps } from './cron';

const RDAP_TIMEOUT_MS = 15_000;
const BOOTSTRAP_TTL_MS = 24 * 3600_000;
/** At most one request per second per RDAP server (section M13 E step 3). */
const SERVER_GAP_MS = 1000;
/** A 429 without Retry-After: leave the server alone this long. */
const DEFAULT_BACKOFF_MS = 10 * 60_000;

export type DomainJobDeps = JobDeps & {
  probe: ProbeDeps;
  bootstrapUrl: string;
  now?: () => Date;
  /** Tests pass a fake: no real sleeps. */
  sleep?: (ms: number) => Promise<void>;
  /** Monotonic clock for the per-server gap. */
  clock?: () => number;
};

export type DomainJobResult = { ok: number; unsupported: number; errors: number; rateLimited: number };

const realSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function jsonOf(result: Extract<ProbeResult, { ok: true }>): unknown {
  if (result.body.truncated) return undefined;
  try {
    return JSON.parse(result.body.bytes.toString('utf8')) as unknown;
  } catch {
    return undefined;
  }
}

/**
 * Domain expiry through RDAP (section M13 E). Built once per process: it keeps IANA's bootstrap file for a
 * day, and per RDAP server the time of the last request and any 429 backoff, across runs. Each run looks
 * up the registrable domains not checked in the last day, one at a time, every request through the
 * probe. A 429 puts that server's domains off until a later run (they stay due); other answers are
 * stored with their alerts by saveDomainLookup. Runs without a transaction: network first, then a short
 * transaction per domain.
 */
export function createDomainJob(deps: DomainJobDeps): (conn: Db) => Promise<DomainJobResult> {
  const sleep = deps.sleep ?? realSleep;
  const clock = deps.clock ?? (() => performance.now());
  let bootstrap: { servers: RdapServers; at: number } | null = null;
  const lastRequest = new Map<string, number>();
  const backoffUntil = new Map<string, number>();

  async function servers(): Promise<RdapServers | null> {
    if (bootstrap && clock() - bootstrap.at < BOOTSTRAP_TTL_MS) return bootstrap.servers;
    const result = await getJson(deps.bootstrapUrl, { timeoutMs: RDAP_TIMEOUT_MS }, deps.probe);
    const parsed = result.ok && result.statusCode === 200 ? parseRdapBootstrap(jsonOf(result)) : null;
    if (!parsed) {
      deps.logger.warn({ status: result.ok ? result.statusCode : result.reason }, 'RDAP bootstrap file unavailable');
      return bootstrap?.servers ?? null; // a stale copy beats none
    }
    bootstrap = { servers: parsed, at: clock() };
    return parsed;
  }

  async function lookup(server: string, domain: string): Promise<DomainLookup | 'rate_limited'> {
    const wait = (lastRequest.get(server) ?? -Infinity) + SERVER_GAP_MS - clock();
    if (wait > 0) await sleep(wait);
    lastRequest.set(server, clock());
    const result = await getJson(
      rdapDomainUrl(server, domain),
      { timeoutMs: RDAP_TIMEOUT_MS, accept: 'application/rdap+json' },
      deps.probe,
    );
    if (!result.ok) return { status: 'error', rdapServer: server };
    if (result.statusCode === 429) {
      backoffUntil.set(server, clock() + (retryAfterMs(result.headers['retry-after']) ?? DEFAULT_BACKOFF_MS));
      return 'rate_limited';
    }
    const parsed = result.statusCode === 200 ? parseRdapDomain(jsonOf(result)) : null;
    if (!parsed) return { status: 'error', rdapServer: server };
    return { status: 'ok', ...parsed, rdapServer: server };
  }

  return async (conn) => {
    const result: DomainJobResult = { ok: 0, unsupported: 0, errors: 0, rateLimited: 0 };
    const due = await dueDomains(conn, deps.now?.() ?? new Date());
    if (due.length === 0) return result;
    const map = await servers();
    if (!map) return result;
    for (const domain of due) {
      try {
        const server = rdapServerFor(map, domain);
        if (server && (backoffUntil.get(server) ?? -Infinity) > clock()) {
          result.rateLimited++;
          continue;
        }
        const found = server ? await lookup(server, domain) : ({ status: 'unsupported' } as const);
        if (found === 'rate_limited') {
          result.rateLimited++;
          continue;
        }
        await saveDomainLookup(conn, domain, found, deps.now?.() ?? new Date());
        if (found.status === 'ok') result.ok++;
        else if (found.status === 'unsupported') result.unsupported++;
        else result.errors++;
      } catch (err) {
        result.errors++;
        deps.logger.warn({ err, domain }, 'domain lookup failed');
      }
    }
    deps.logger.info(result, 'domain lookups done');
    return result;
  };
}
