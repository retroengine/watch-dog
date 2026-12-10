import { DOCTOR_CHECKS } from '@watchdog/shared';
import { AdminPage, cell, Table } from '~/components/admin';
import { CheckIcon, DownIcon } from '~/components/icons';
import { Card, ErrorState, Loading, Notice } from '~/components/ui';
import { formatDateTime } from '~/lib/format';
import { useTimeZone } from '~/lib/me-context';
import { useSystemHealth } from '~/lib/queries';

export function meta() {
  return [{ title: 'Admin: system health · Watchdog' }];
}

// Framework-required default export (section M11 step 4: the doctor's results).
export default function AdminSystem() {
  const timeZone = useTimeZone();
  const health = useSystemHealth();
  return (
    <AdminPage title="System health">
      {health.isPending ? (
        <Loading label="Loading system health" />
      ) : health.isError ? (
        <ErrorState error={health.error} retry={() => void health.refetch()} />
      ) : (
        <>
          <Card>
            <dl className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-5">
              {[
                ['Users', health.data.users],
                ['Disabled users', health.data.disabledUsers],
                ['Monitors running', health.data.activeMonitors],
                ['Monitors suspended', health.data.suspendedMonitors],
                ['Alerts waiting to send', health.data.outboxPending],
              ].map(([k, v]) => (
                <div key={k}>
                  <dt className="text-muted">{k}</dt>
                  <dd className="num text-lg font-medium">{v}</dd>
                </div>
              ))}
            </dl>
          </Card>
          <section className="space-y-2">
            <h2 className="font-medium">Doctor</h2>
            {health.data.doctor === null ? (
              <Notice>The doctor has not run yet. It runs every 10 minutes on the worker.</Notice>
            ) : (
              <>
                <p className="text-sm text-muted">
                  Last run {formatDateTime(health.data.doctor.ranAt, timeZone)}. Every check should find 0 rows; the
                  runbook explains each one.
                </p>
                <Table head={['Check', 'Result', 'Rows', 'Examples']}>
                  {DOCTOR_CHECKS.map((c) => {
                    const n = health.data.doctor?.failures[c] ?? 0;
                    return (
                      <tr key={c}>
                        <td className={`${cell} num`}>{c}</td>
                        <td className={cell}>
                          <span className={`inline-flex items-center gap-1.5 ${n > 0 ? 'text-down' : 'text-up'}`}>
                            {n > 0 ? <DownIcon size={14} /> : <CheckIcon size={14} />}
                            {n > 0 ? 'Failing' : 'OK'}
                          </span>
                        </td>
                        <td className={`${cell} num`}>{n}</td>
                        <td className={`${cell} num break-all text-xs`}>
                          {(health.data.doctor?.samples[c] ?? []).join(', ')}
                        </td>
                      </tr>
                    );
                  })}
                </Table>
              </>
            )}
          </section>
          <section className="space-y-2">
            <h2 className="font-medium">Jobs</h2>
            <Table head={['Name', 'State', 'Updated']}>
              {health.data.jobs.map((j) => (
                <tr key={j.name}>
                  <td className={`${cell} num`}>{j.name}</td>
                  <td className={`${cell} num break-all text-xs`}>{JSON.stringify(j.value)}</td>
                  <td className={cell}>{formatDateTime(j.updatedAt, timeZone)}</td>
                </tr>
              ))}
            </Table>
          </section>
        </>
      )}
    </AdminPage>
  );
}
