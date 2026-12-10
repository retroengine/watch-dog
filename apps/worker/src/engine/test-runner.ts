import {
  evaluateHttp,
  hostOf,
  redactedPreview,
  openHeaders,
  redactSecrets,
  TEST_RUNS_CHANNEL,
  type KeyRing,
  type StoredTestRunInput,
  type Verdict,
} from '@watchdog/core';
import { listen, type Db } from '@watchdog/db';
import { probeHttp, type ProbeDeps, type ProbeResult } from '@watchdog/probe';
import { CreateHttpMonitor, type TestRunResult } from '@watchdog/shared';
import { sql } from 'kysely';
import type { Logger } from 'pino';
import { blockedHopMessage } from './blocked-hosts';
import type { HostRateLimiter } from './host-rate';
import { Limiter, type HostLimiter } from './limiter';
import type { BlockedHostList } from './types';

export type TestRunnerDeps = {
  db: Db;
  keys: KeyRing;
  probe: ProbeDeps;
  logger: Logger;
  /** Test runs' own per-host bucket, smaller than the engine's, so "Test now" can't starve checks. */
  hostRate: HostRateLimiter;
  /** Shared with the engine, so test runs count toward the two-in-flight-per-host limit. */
  hostLimiter?: HostLimiter;
  /** Shared with the engine: redirects to admin-blocked hosts are refused. */
  blockedHosts?: BlockedHostList;
  /** Runs in flight at once (default 5). */
  concurrency?: number;
};

const PREVIEW_BYTES = 2048;
const STUCK_AFTER = '2 minutes';
const QUEUED_EXPIRE_AFTER = '2 minutes';
const KEEP_FOR = '24 hours';

type ClaimedRun = { id: string; input: unknown };

const round = (n: number | null | undefined) => (typeof n === 'number' ? Math.round(n * 10) / 10 : null);

// NUL can't be stored in jsonb; binary responses would otherwise fail to save.
const clean = (s: string) => s.replaceAll('\u0000', '');

function toResult(r: ProbeResult, v: Verdict, secrets: readonly string[]): TestRunResult {
  const timings = Object.fromEntries(Object.entries(r.timings).map(([k, value]) => [k, round(value)]));
  return {
    ok: v.ok,
    reason: v.ok ? null : v.reason,
    message: v.ok ? null : v.message,
    statusCode: r.ok ? r.statusCode : null,
    timings,
    tls: r.ok ? r.tls : null,
    redirects: r.redirects.map((h) => ({ url: h.url, statusCode: h.statusCode })),
    finalUrl: r.ok ? r.finalUrl : null,
    bodyPreview: r.ok ? redactedPreview(r.body.bytes, secrets, PREVIEW_BYTES) : null,
    truncated: r.ok ? r.body.truncated || r.body.bytes.length > PREVIEW_BYTES : false,
    assertions: v.assertions,
  };
}

/**
 * Masks secret header values wherever the target may have echoed them: a debug endpoint, an error page
 * printing the Authorization header. Results are stored and returned, so secrets must never reach them.
 */
function redactResult(result: TestRunResult, secrets: readonly string[]): TestRunResult {
  const r = (s: string) => clean(secrets.length > 0 ? redactSecrets(s, secrets) : s);
  return {
    ...result,
    message: result.message === null ? null : r(result.message),
    finalUrl: result.finalUrl === null ? null : r(result.finalUrl),
    redirects: result.redirects.map((h) => ({ ...h, url: r(h.url) })),
    assertions: result.assertions.map((a) => ({ ...a, message: r(a.message) })),
  };
}

const errorResult = (message: string): TestRunResult => ({
  ok: false,
  reason: 'unknown',
  message,
  statusCode: null,
  timings: {},
  tls: null,
  redirects: [],
  finalUrl: null,
  bodyPreview: null,
  truncated: false,
  assertions: [],
});

/**
 * The engine role's "Test now" runner (section M4 step 9). Claims queued runs with SKIP LOCKED, so several
 * workers never take the same run; probes outside any transaction (section 9.5); then saves the result.
 * Secret header values are decrypted only here, in memory, while building the request. A pool refills
 * as each run finishes, so one slow target never holds up other users' runs.
 */
export function createTestRunner(deps: TestRunnerDeps) {
  const pool = new Limiter(deps.concurrency ?? 5);

  async function claim(limit: number): Promise<ClaimedRun[]> {
    if (limit <= 0) return [];
    const { rows } = await sql<ClaimedRun>`
      UPDATE test_runs SET status = 'running', started_at = now()
      WHERE id IN (
        SELECT id FROM test_runs WHERE status = 'queued' AND kind = 'monitor'
        ORDER BY created_at LIMIT ${limit}
        FOR UPDATE SKIP LOCKED
      )
      RETURNING id, input
    `.execute(deps.db);
    return rows;
  }

  async function execute(run: ClaimedRun): Promise<void> {
    try {
      const stored = run.input as StoredTestRunInput;
      const monitor = CreateHttpMonitor.parse({ ...stored.monitor, secretHeaders: [] });
      // The same host key as the engine: no brackets, no trailing dot, so `host.` can't dodge the bucket.
      const host = hostOf(new URL(monitor.url));
      const take = deps.hostRate.tryTake(host);
      if (!take.ok) {
        await finish(
          run.id,
          'error',
          errorResult('Watchdog is already checking this host very often; try again in a minute.'),
        );
        return;
      }
      const secrets = openHeaders(deps.keys, `test_run:${run.id}`, stored.secretHeaders ?? {});
      const headers = { ...Object.fromEntries(monitor.config.headers.map((h) => [h.name, h.value])), ...secrets };
      const probe = () =>
        probeHttp(
          {
            url: monitor.url,
            method: monitor.config.method,
            headers,
            body: monitor.config.body ?? undefined,
            timeoutMs: monitor.timeoutMs,
            followRedirects: monitor.config.followRedirects,
            maxRedirects: monitor.config.maxRedirects,
            // A redirect to another host is a request to it too: charged to that host's test-run budget,
            // so test runs from many accounts can't all redirect to one site (section M11). No deferral
            // here: the person is waiting, so a refusal is the answer.
            beforeNewHost: (hopHost) => {
              if (deps.blockedHosts?.isBlocked(hopHost)) {
                return { ok: false, reason: 'blocked_target', message: blockedHopMessage(hopHost) };
              }
              if (deps.hostRate.tryTake(hopHost).ok) return { ok: true };
              return {
                ok: false,
                reason: 'redirect_not_followed',
                message: `The redirect to ${hopHost} was not followed: Watchdog is already checking that site very often; try again in a minute.`,
              };
            },
          },
          deps.probe,
        );
      const result = await (deps.hostLimiter ? deps.hostLimiter.run(host, probe) : probe());
      // The same rules as scheduled checks, so "Test now" shows exactly why a monitor would fail.
      let verdict: Verdict;
      try {
        verdict = evaluateHttp(result, monitor.config, { slowThresholdMs: monitor.slowThresholdMs });
      } catch {
        verdict = { ok: false, reason: 'unknown', message: 'The response could not be evaluated.', assertions: [] };
      }
      const values = Object.values(secrets);
      await finish(run.id, 'done', redactResult(toResult(result, verdict, values), values));
    } catch (err) {
      // One bad run never stops the others (section 13.3). Never log the input: it names secret headers.
      deps.logger.error({ err, testRunId: run.id }, 'test run failed');
      await finish(run.id, 'error', errorResult('The test could not be run')).catch((e: unknown) =>
        deps.logger.error({ err: e, testRunId: run.id }, 'saving test run error failed'),
      );
    }
  }

  /** Saves the result and drops the sealed secrets: a finished run no longer needs them. */
  async function finish(id: string, status: 'done' | 'error', result: TestRunResult): Promise<void> {
    await deps.db
      .updateTable('test_runs')
      .set({
        status,
        result: JSON.stringify(result),
        input: sql`input - 'secretHeaders'`,
        finished_at: sql`now()`,
      })
      .where('id', '=', id)
      .where('status', '=', 'running')
      .execute();
  }

  /** Claims one batch and processes it fully. Returns how many runs it processed. For tests. */
  async function runOnce(): Promise<number> {
    const runs = await claim(pool.max);
    await Promise.all(runs.map(execute));
    return runs.length;
  }

  /**
   * Marks runs stuck in `running` (a crashed worker) as errors, expires runs that waited too long in the
   * queue, and deletes old runs.
   */
  async function sweep(): Promise<void> {
    await sql`
      UPDATE test_runs SET status = 'error', finished_at = now(), input = input - 'secretHeaders',
        result = ${JSON.stringify(errorResult('The test timed out in the worker'))}::jsonb
      WHERE status = 'running' AND started_at < now() - ${STUCK_AFTER}::interval
    `.execute(deps.db);
    await sql`
      UPDATE test_runs SET status = 'error', finished_at = now(), input = input - 'secretHeaders',
        result = ${JSON.stringify(errorResult('The test waited too long and was cancelled; please try again.'))}::jsonb
      WHERE status = 'queued' AND created_at < now() - ${QUEUED_EXPIRE_AFTER}::interval
    `.execute(deps.db);
    await sql`DELETE FROM test_runs WHERE created_at < now() - ${KEEP_FOR}::interval`.execute(deps.db);
  }

  let stopped = false;
  let claiming = false;
  let again = false;
  const inFlight = new Set<Promise<void>>();

  /** Claims as many runs as there are free slots; each finished run calls this again. */
  async function fill(): Promise<void> {
    if (stopped) return;
    if (claiming) {
      again = true;
      return;
    }
    claiming = true;
    try {
      while (!stopped && pool.available > 0) {
        const runs = await claim(pool.available);
        if (runs.length === 0) break;
        for (const run of runs) {
          const task: Promise<void> = pool
            .run(() => execute(run))
            .finally(() => {
              inFlight.delete(task);
              void fill();
            });
          inFlight.add(task);
        }
      }
    } catch (err) {
      deps.logger.error({ err }, 'test runner claim failed');
    } finally {
      claiming = false;
      if (again) {
        again = false;
        void fill();
      }
    }
  }

  function start(databaseUrl: string, options: { pollMs?: number; sweepMs?: number } = {}) {
    let markReady: () => void = () => {};
    const ready = new Promise<void>((resolve) => {
      markReady = resolve;
    });
    const listener = listen(databaseUrl, [TEST_RUNS_CHANNEL], () => void fill(), deps.logger, {
      onConnected: () => {
        markReady();
        void fill(); // catch up on anything queued while disconnected
      },
    });
    const poll = setInterval(() => void fill(), options.pollMs ?? 2000);
    const sweeper = setInterval(() => {
      sweep().catch((err: unknown) => deps.logger.error({ err }, 'test run sweep failed'));
    }, options.sweepMs ?? 60_000);
    void fill();
    return {
      /** Resolves once the LISTEN connection is up. */
      ready,
      stop: async () => {
        stopped = true;
        clearInterval(poll);
        clearInterval(sweeper);
        await listener.stop();
        await Promise.allSettled([...inFlight]);
      },
    };
  }

  return { runOnce, sweep, start };
}
