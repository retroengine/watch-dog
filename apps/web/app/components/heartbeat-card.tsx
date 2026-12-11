import type { HeartbeatMonitorDto, HeartbeatSchedule } from '@watchdog/shared';
import { formatApprox, formatDateTime, formatDuration } from '~/lib/format';
import { usePings } from '~/lib/queries';
import { Card, EmptyState, ErrorState, inputClass, Loading } from './ui';

export function scheduleText(s: HeartbeatSchedule): string {
  return s.kind === 'period' ? `every ${formatApprox(s.periodSeconds)}` : `on "${s.expression}" (${s.timezone})`;
}

/** Where the job pings, with copy-paste examples (section M13 A step 1). The URL is a credential. */
export function HeartbeatCard({ monitor: m, timeZone }: { monitor: HeartbeatMonitorDto; timeZone: string }) {
  const url = `${typeof window === 'undefined' ? '' : window.location.origin}/hb/${m.heartbeat.token}`;
  const hb = m.heartbeat;
  return (
    <Card>
      <h2 className="mb-2 text-sm font-medium text-muted">Ping URL</h2>
      <input
        readOnly
        aria-label="Ping URL"
        className={`${inputClass} num text-xs`}
        value={url}
        onFocus={(e) => e.currentTarget.select()}
      />
      <p className="mt-2 text-xs text-muted">
        Anyone with this URL can ping it: keep it out of public repositories and logs.
      </p>
      <p className="mt-3 text-xs font-medium">At the end of the job</p>
      <pre className="num mt-1 overflow-x-auto rounded-lg bg-surface-2 p-2 text-xs">{`curl -fsS -m 10 --retry 3 ${url} > /dev/null`}</pre>
      <p className="mt-3 text-xs font-medium">With its duration, and failures reported at once</p>
      <pre className="num mt-1 overflow-x-auto rounded-lg bg-surface-2 p-2 text-xs">
        {`curl -fsS -m 10 ${url}/start\n./backup.sh && curl -fsS -m 10 ${url} \\\n  || curl -fsS -m 10 --data-raw "exit code $?" ${url}/fail`}
      </pre>
      <dl className="mt-3 space-y-1 text-sm">
        <div className="flex justify-between gap-3">
          <dt className="text-muted">Expected</dt>
          <dd className="text-right">
            {scheduleText(hb.schedule)}, {formatApprox(hb.graceSeconds)} grace
          </dd>
        </div>
        <div className="flex justify-between gap-3">
          <dt className="text-muted">Last ping</dt>
          <dd className="num text-right">{hb.lastPingAt ? formatDateTime(hb.lastPingAt, timeZone) : 'Never'}</dd>
        </div>
        <div className="flex justify-between gap-3">
          <dt className="text-muted">Next deadline</dt>
          <dd className="num text-right">{formatDateTime(m.nextCheckAt, timeZone)}</dd>
        </div>
      </dl>
    </Card>
  );
}

const KIND_TEXT = { success: 'Success', start: 'Started', fail: 'Failed' } as const;

/** The latest pings, newest first, with the job's output if it sent any. */
export function PingsSection({ id, timeZone }: { id: string; timeZone: string }) {
  const pings = usePings(id);
  return (
    <section aria-labelledby="recent-pings" className="space-y-2">
      <h2 id="recent-pings" className="text-lg font-semibold">
        Recent pings
      </h2>
      {pings.isPending ? (
        <Loading label="Loading pings" rows={3} />
      ) : pings.isError ? (
        <ErrorState error={pings.error} retry={() => void pings.refetch()} />
      ) : pings.data.length === 0 ? (
        <EmptyState title="No pings yet">Add the curl line to the end of your job, then run it once.</EmptyState>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-border bg-surface">
          <table className="w-full text-sm">
            <caption className="sr-only">The latest pings, newest first</caption>
            <thead className="text-left text-xs text-muted">
              <tr className="border-b border-border">
                <th scope="col" className="px-4 py-2 font-medium">
                  Time ({timeZone})
                </th>
                <th scope="col" className="px-4 py-2 font-medium">
                  Kind
                </th>
                <th scope="col" className="px-4 py-2 text-right font-medium">
                  Duration
                </th>
                <th scope="col" className="hidden px-4 py-2 font-medium md:table-cell">
                  From
                </th>
                <th scope="col" className="px-4 py-2 font-medium">
                  Output
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {pings.data.map((p, i) => (
                <tr key={`${p.receivedAt}-${i}`}>
                  <td className="num px-4 py-2 whitespace-nowrap">{formatDateTime(p.receivedAt, timeZone)}</td>
                  <td className={`px-4 py-2 ${p.kind === 'fail' ? 'text-down' : ''}`}>
                    {p.kind === 'fail' ? '✗ ' : p.kind === 'success' ? '✓ ' : '▶ '}
                    {KIND_TEXT[p.kind]}
                  </td>
                  <td className="num px-4 py-2 text-right">
                    {p.durationMs === null ? '—' : formatDuration(p.durationMs)}
                  </td>
                  <td className="num hidden px-4 py-2 md:table-cell">{p.sourceIp ?? '—'}</td>
                  <td className="num max-w-xs truncate px-4 py-2 text-xs text-muted" title={p.body ?? undefined}>
                    {p.body?.split('\n', 1)[0] ?? ''}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
