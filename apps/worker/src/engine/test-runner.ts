import { openHeaders, TEST_RUNS_CHANNEL, type KeyRing, type StoredTestRunInput } from '@watchdog/core';
import { listen, type Db } from '@watchdog/db';
import { probeHttp, type ProbeDeps, type ProbeResult } from '@watchdog/probe';
import { CreateMonitor, type TestRunResult } from '@watchdog/shared';
import { sql } from 'kysely';
import type { Logger } from 'pino';

export type TestRunnerDeps = { db: Db; keys: KeyRing; probe: ProbeDeps; logger: Logger };

const BATCH = 5;
const PREVIEW_BYTES = 2048;
const STUCK_AFTER = '2 minutes';
const KEEP_FOR = '24 hours';

type ClaimedRun = { id: string; input: unknown };

const round = (n: number | null | undefined) => (typeof n === 'number' ? Math.round(n * 10) / 10 : null);

function toResult(r: ProbeResult): TestRunResult {
  const timings = Object.fromEntries(Object.entries(r.timings).map(([k, v]) => [k, round(v)]));
  if (!r.ok) return { ok: false, reason: r.reason, message: r.message, timings };
  return {
    ok: true,
    statusCode: r.statusCode,
    timings,
    tls: r.tls,
    redirects: r.redirects.map((h) => ({ url: h.url, statusCode: h.statusCode })),
    finalUrl: r.finalUrl,
    bodyPreview: new TextDecoder('utf-8', { fatal: false }).decode(r.body.bytes.subarray(0, PREVIEW_BYTES)),
    truncated: r.body.truncated || r.body.bytes.length > PREVIEW_BYTES,
  };
}

/**
 * The engine role's "Test now" runner (section M4 step 9). Claims queued runs with SKIP LOCKED, so several
 * workers never take the same run; probes outside any transaction (section 9.5); then saves the result.
 * Secret header values are decrypted only here, in memory, while building the request.
 */
export function createTestRunner(deps: TestRunnerDeps) {
  async function claim(): Promise<ClaimedRun[]> {
    const { rows } = await sql<ClaimedRun>`
      UPDATE test_runs SET status = 'running', started_at = now()
      WHERE id IN (
        SELECT id FROM test_runs WHERE status = 'queued'
        ORDER BY created_at LIMIT ${BATCH}
        FOR UPDATE SKIP LOCKED
      )
      RETURNING id, input
    `.execute(deps.db);
    return rows;
  }

  async function execute(run: ClaimedRun): Promise<void> {
    try {
      const stored = run.input as StoredTestRunInput;
      const monitor = CreateMonitor.parse({ ...stored.monitor, secretHeaders: [] });
      const secrets = openHeaders(deps.keys, `test_run:${run.id}`, stored.secretHeaders ?? {});
      const headers = { ...Object.fromEntries(monitor.config.headers.map((h) => [h.name, h.value])), ...secrets };
      const result = await probeHttp(
        {
          url: monitor.url,
          method: monitor.config.method,
          headers,
          body: monitor.config.body ?? undefined,
          timeoutMs: monitor.timeoutMs,
          followRedirects: monitor.config.followRedirects,
          maxRedirects: monitor.config.maxRedirects,
        },
        deps.probe,
      );
      await finish(run.id, 'done', toResult(result));
    } catch (err) {
      // One bad run never stops the others (section 13.3). Never log the input: it names secret headers.
      deps.logger.error({ err, testRunId: run.id }, 'test run failed');
      await finish(run.id, 'error', {
        ok: false,
        reason: 'unknown',
        message: 'The test could not be run',
        timings: {},
      }).catch((e: unknown) => deps.logger.error({ err: e, testRunId: run.id }, 'saving test run error failed'));
    }
  }

  async function finish(id: string, status: 'done' | 'error', result: TestRunResult): Promise<void> {
    await deps.db
      .updateTable('test_runs')
      .set({ status, result: JSON.stringify(result), finished_at: sql`now()` })
      .where('id', '=', id)
      .where('status', '=', 'running')
      .execute();
  }

  /** Claims and runs one batch. Returns how many runs it processed. */
  async function runOnce(): Promise<number> {
    const runs = await claim();
    await Promise.all(runs.map(execute));
    return runs.length;
  }

  /** Marks runs stuck in `running` (a crashed worker) as errors, and deletes old runs. */
  async function sweep(): Promise<void> {
    await sql`
      UPDATE test_runs SET status = 'error', finished_at = now(),
        result = ${JSON.stringify({ ok: false, reason: 'unknown', message: 'The test timed out in the worker', timings: {} })}::jsonb
      WHERE status = 'running' AND started_at < now() - ${STUCK_AFTER}::interval
    `.execute(deps.db);
    await sql`DELETE FROM test_runs WHERE created_at < now() - ${KEEP_FOR}::interval`.execute(deps.db);
  }

  let stopped = false;
  let active: Promise<void> | null = null;
  let again = false;

  /** Runs batches until the queue is empty. A wake-up during a run schedules one more pass. */
  function wake(): void {
    if (stopped) return;
    if (active) {
      again = true;
      return;
    }
    active = (async () => {
      do {
        again = false;
        try {
          while (!stopped && (await runOnce()) === BATCH) {
            // a full batch: there may be more waiting
          }
        } catch (err) {
          deps.logger.error({ err }, 'test runner pass failed');
        }
      } while (again && !stopped);
      active = null;
    })();
  }

  function start(databaseUrl: string, options: { pollMs?: number; sweepMs?: number } = {}) {
    let markReady: () => void = () => {};
    const ready = new Promise<void>((resolve) => {
      markReady = resolve;
    });
    const listener = listen(databaseUrl, [TEST_RUNS_CHANNEL], () => wake(), deps.logger, {
      onConnected: () => {
        markReady();
        wake(); // catch up on anything queued while disconnected
      },
    });
    const poll = setInterval(wake, options.pollMs ?? 2000);
    const sweeper = setInterval(() => {
      sweep().catch((err: unknown) => deps.logger.error({ err }, 'test run sweep failed'));
    }, options.sweepMs ?? 60_000);
    wake();
    return {
      /** Resolves once the LISTEN connection is up. */
      ready,
      stop: async () => {
        stopped = true;
        clearInterval(poll);
        clearInterval(sweeper);
        await listener.stop();
        await active;
      },
    };
  }

  return { runOnce, sweep, start };
}
