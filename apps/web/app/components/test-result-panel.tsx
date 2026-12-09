import { FAILURE_REASON_TEXT, type TestRunResult } from '@watchdog/shared';
import { formatMs } from '~/lib/format';
import { CheckIcon, DownIcon, PendingIcon } from './icons';
import { PhaseBreakdown } from './phase-breakdown';

const num = (v: number | null | undefined) => (typeof v === 'number' ? v : null);

/**
 * What one real check saw (section M9 step 6): the verdict, a phase bar, TLS details, every redirect hop,
 * each assertion's result and the start of the body. Shown before the monitor is saved.
 */
export function TestResultPanel({
  status,
  result,
  skippedSecrets,
}: {
  status: 'queued' | 'running' | 'done' | 'error';
  result: TestRunResult | null;
  skippedSecrets: string[];
}) {
  if (status === 'queued' || status === 'running') {
    return (
      <div role="status" className="flex items-center gap-2 rounded-xl border border-border bg-surface-2 px-4 py-3 text-sm">
        <PendingIcon className="animate-spin text-muted" /> Checking… this takes as long as the site does.
      </div>
    );
  }
  if (status === 'error' || !result) {
    return (
      <div role="alert" className="rounded-xl border border-down/30 bg-down-soft px-4 py-3 text-sm text-down">
        The test could not run. Try again in a moment.
      </div>
    );
  }

  const t = result.timings;
  return (
    <section
      aria-label="Test result"
      className={`space-y-4 rounded-xl border p-4 ${result.ok ? 'border-up/30 bg-up-soft/40' : 'border-down/30 bg-down-soft/40'}`}
    >
      <div role="status" className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className={`inline-flex items-center gap-1.5 font-semibold ${result.ok ? 'text-up' : 'text-down'}`}>
          {result.ok ? <CheckIcon /> : <DownIcon />}
          {result.ok ? 'Passed' : 'Failed'}
        </span>
        {result.statusCode !== null && <span className="num text-sm">HTTP {result.statusCode}</span>}
        {num(t.totalMs) !== null && <span className="num text-sm text-muted">{formatMs(num(t.totalMs))} total</span>}
      </div>
      {!result.ok && (
        <p className="text-sm">{result.message ?? (result.reason ? FAILURE_REASON_TEXT[result.reason] : 'The check failed.')}</p>
      )}
      {skippedSecrets.length > 0 && (
        <p className="text-xs text-muted">
          Not sent in this test: {skippedSecrets.join(', ')}. Stored secret values never come back to the browser; type
          the value again to include it in a test.
        </p>
      )}
      {num(t.totalMs) !== null && (
        <PhaseBreakdown
          phases={{
            dnsMs: num(t.dnsMs),
            connectMs: num(t.connectMs),
            tlsMs: num(t.tlsMs),
            serverMs: num(t.serverMs),
            downloadMs: num(t.downloadMs),
          }}
        />
      )}
      {result.redirects.length > 0 && (
        <div>
          <h3 className="text-xs font-medium text-muted">Redirects</h3>
          <ol className="num mt-1 space-y-0.5 text-xs">
            {result.redirects.map((r, i) => (
              <li key={i} className="break-all">
                {r.statusCode} → {r.url}
              </li>
            ))}
            {result.finalUrl && <li className="break-all font-medium">Final: {result.finalUrl}</li>}
          </ol>
        </div>
      )}
      {result.tls && (
        <div>
          <h3 className="text-xs font-medium text-muted">Certificate</h3>
          <p className="mt-1 text-xs">
            {String(result.tls.protocol ?? 'TLS')} · issued by {String(result.tls.issuer ?? 'unknown')} · valid until{' '}
            {typeof result.tls.validTo === 'string' ? new Date(result.tls.validTo).toUTCString() : 'unknown'}
          </p>
        </div>
      )}
      {result.assertions.length > 0 && (
        <div>
          <h3 className="text-xs font-medium text-muted">Checks on the response</h3>
          <ul className="mt-1 space-y-1 text-sm">
            {result.assertions.map((a, i) => (
              <li key={i} className={`flex items-start gap-1.5 ${a.ok ? 'text-up' : 'text-down'}`}>
                {a.ok ? <CheckIcon className="mt-0.5 shrink-0" /> : <DownIcon className="mt-0.5 shrink-0" />}
                <span>
                  <span className="sr-only">{a.ok ? 'Passed: ' : 'Failed: '}</span>
                  <span className="text-text">{a.name}</span> {!a.ok && <span>— {a.message}</span>}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {result.bodyPreview !== null && (
        <details>
          <summary className="cursor-pointer text-xs font-medium text-muted">
            Response body{result.truncated ? ' (first part)' : ''}
          </summary>
          {/* Rendered as text, never as HTML: the body is whatever the target sent. */}
          <pre className="num mt-2 max-h-64 overflow-auto rounded-lg bg-surface p-3 text-xs whitespace-pre-wrap">
            {result.bodyPreview}
          </pre>
        </details>
      )}
    </section>
  );
}
