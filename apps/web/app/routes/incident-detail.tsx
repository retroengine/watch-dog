import { FAILURE_REASON_TEXT, type AlertDeliveryDto, type IncidentDetailDto } from '@watchdog/shared';
import { Link, useParams } from 'react-router';
import { ArrowLeftIcon, CheckIcon, DownIcon } from '~/components/icons';
import { PhaseBreakdown } from '~/components/phase-breakdown';
import { Button, Card, EmptyState, ErrorState, Loading, Notice } from '~/components/ui';
import { formatDateTime, formatDuration, formatMs } from '~/lib/format';
import { useTimeZone } from '~/lib/me-context';
import { useAcknowledgeIncident, useIncident } from '~/lib/queries';

export function meta() {
  return [{ title: 'Incident · Watchdog' }];
}

const KIND_TEXT: Record<AlertDeliveryDto['kind'], string> = {
  down: 'Down alert',
  recovered: 'Recovery',
  reminder: 'Reminder',
  ssl_expiring: 'Certificate warning',
  slow: 'Slow alert',
  domain_expiring: 'Domain warning',
};
const DELIVERY_TONE: Record<AlertDeliveryDto['status'], string> = {
  sent: 'text-up',
  failed: 'text-down',
  pending: 'text-muted',
  sending: 'text-muted',
  skipped: 'text-muted',
};

// Framework-required default export.
export default function IncidentDetail() {
  const { id = '' } = useParams();
  const incident = useIncident(id);
  const ack = useAcknowledgeIncident(id);
  const timeZone = useTimeZone();

  if (incident.isPending) return <Loading label="Loading incident" rows={5} />;
  if (incident.isError) return <ErrorState error={incident.error} retry={() => void incident.refetch()} />;
  const i = incident.data;
  const ongoing = i.resolvedAt === null;
  const duration = (i.resolvedAt ? new Date(i.resolvedAt).getTime() : Date.now()) - new Date(i.startedAt).getTime();

  return (
    <div className="space-y-6">
      <Link to="/incidents" className="inline-flex items-center gap-1.5 text-sm text-muted hover:text-text">
        <ArrowLeftIcon size={14} /> Incidents
      </Link>
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-1">
          <h1 className="text-2xl font-semibold tracking-tight">
            <Link to={`/monitors/${i.monitorId}`} className="hover:underline">
              {i.monitorName}
            </Link>
          </h1>
          <p className={`flex items-center gap-1.5 font-medium ${ongoing ? 'text-down' : 'text-up'}`}>
            {ongoing ? <DownIcon /> : <CheckIcon />}
            {ongoing ? `Down for ${formatDuration(duration)} so far` : `Resolved after ${formatDuration(duration)}`}
          </p>
          <p className="text-sm text-muted">{FAILURE_REASON_TEXT[i.cause]}</p>
        </div>
        {ongoing && !i.acknowledgedAt && (
          <Button busy={ack.isPending} onClick={() => ack.mutate()}>
            Acknowledge (stop reminders)
          </Button>
        )}
      </header>
      {i.inMaintenance && (
        <Notice tone="info">This happened during a maintenance window, so no alerts were sent.</Notice>
      )}
      {i.acknowledgedAt && (
        <Notice tone="info">Acknowledged {formatDateTime(i.acknowledgedAt, timeZone)}. Reminders are off.</Notice>
      )}

      <Card>
        <h2 className="mb-3 text-sm font-medium text-muted">Timeline</h2>
        <ol className="space-y-2 text-sm">
          <li>
            <span className="num text-muted">{formatDateTime(i.startedAt, timeZone)}</span> · first failed check (the
            incident starts here)
          </li>
          <li>
            <span className="num text-muted">{formatDateTime(i.confirmedAt, timeZone)}</span> · confirmed down, alerts
            sent
          </li>
          {i.resolvedAt && (
            <li>
              <span className="num text-muted">{formatDateTime(i.resolvedAt, timeZone)}</span> · recovered
            </li>
          )}
        </ol>
      </Card>

      <Snapshot incident={i} />
      <Deliveries deliveries={i.deliveries} timeZone={timeZone} />
    </div>
  );
}

/** What the failing check saw, saved when the incident was confirmed. */
function Snapshot({ incident: i }: { incident: IncidentDetailDto }) {
  const s = i.snapshot;
  if (!s) return null;
  const t = s.timings;
  return (
    <Card>
      <h2 className="mb-3 text-sm font-medium text-muted">The failing check</h2>
      <p className="text-sm">{s.message}</p>
      <dl className="mt-3 grid grid-cols-1 gap-2 text-sm sm:grid-cols-3">
        <div>
          <dt className="text-xs text-muted">Status</dt>
          <dd className="num">{s.statusCode ?? '—'}</dd>
        </div>
        <div>
          <dt className="text-xs text-muted">Resolved address</dt>
          <dd className="num">{s.resolvedIp ?? '—'}</dd>
        </div>
        <div>
          <dt className="text-xs text-muted">Total time</dt>
          <dd className="num">{formatMs(t.totalMs)}</dd>
        </div>
      </dl>
      {typeof t.totalMs === 'number' && (
        <div className="mt-4">
          <PhaseBreakdown
            phases={{
              dnsMs: t.dnsMs ?? null,
              connectMs: t.connectMs ?? null,
              tlsMs: t.tlsMs ?? null,
              serverMs: t.serverMs ?? null,
              downloadMs: t.downloadMs ?? null,
            }}
          />
        </div>
      )}
      {Object.keys(s.headers).length > 0 && (
        <details className="mt-4">
          <summary className="cursor-pointer text-xs font-medium text-muted">Response headers</summary>
          <dl className="num mt-2 space-y-0.5 text-xs">
            {Object.entries(s.headers).map(([k, v]) => (
              <div key={k} className="break-all">
                <dt className="inline font-medium">{k}:</dt> <dd className="inline">{v}</dd>
              </div>
            ))}
          </dl>
        </details>
      )}
      {s.bodyPreview !== null && (
        <details className="mt-2">
          <summary className="cursor-pointer text-xs font-medium text-muted">
            Response body{s.truncated ? ' (first part)' : ''}
          </summary>
          <pre className="num mt-2 max-h-64 overflow-auto rounded-lg bg-surface-2 p-3 text-xs whitespace-pre-wrap">
            {s.bodyPreview}
          </pre>
        </details>
      )}
    </Card>
  );
}

function Deliveries({ deliveries, timeZone }: { deliveries: AlertDeliveryDto[]; timeZone: string }) {
  return (
    <section aria-labelledby="deliveries" className="space-y-2">
      <h2 id="deliveries" className="text-lg font-semibold">
        Alerts sent
      </h2>
      {deliveries.length === 0 ? (
        <EmptyState title="No alerts for this incident">
          Alerts go out once the failure is confirmed, unless the monitor has no enabled channels.
        </EmptyState>
      ) : (
        <ul className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-surface">
          {deliveries.map((d, n) => (
            <li key={n} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-sm">
              <div>
                <p className="font-medium">
                  {KIND_TEXT[d.kind]} → {d.channel.label}
                </p>
                {d.lastError && <p className="text-xs text-down">{d.lastError}</p>}
              </div>
              <div className="text-right">
                <p className={`font-medium capitalize ${DELIVERY_TONE[d.status]}`}>{d.status}</p>
                <p className="text-xs text-muted">
                  {d.sentAt ? formatDateTime(d.sentAt, timeZone) : formatDateTime(d.createdAt, timeZone)}
                  {d.attempts > 1 && ` · ${d.attempts} attempts`}
                </p>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
