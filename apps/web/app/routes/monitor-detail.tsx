import {
  FAILURE_REASON_TEXT,
  monitorTarget,
  STATS_RANGES,
  SUSPENDED_REASON_TEXT,
  type MonitorDto,
  type MonitorStatsDto,
  type StatsRange,
} from '@watchdog/shared';
import { useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import { BadgeCard } from '~/components/badge-card';
import { CertificateCard } from '~/components/certificate-card';
import { HeartbeatCard, PingsSection, scheduleText } from '~/components/heartbeat-card';
import { SiteChecksCard } from '~/components/site-checks-card';
import { ArrowLeftIcon, PauseIcon, PlayIcon, TrashIcon } from '~/components/icons';
import { IncidentLine } from '~/components/incident-line';
import { PhaseBreakdown } from '~/components/phase-breakdown';
import { ResponseTimeChart } from '~/components/response-time-chart';
import { displayStatus, StatusBadge } from '~/components/status-badge';
import { Button, ButtonLink, Card, EmptyState, ErrorState, Loading, Notice, Skeleton } from '~/components/ui';
import { UptimeBars } from '~/components/uptime-bars';
import { formatAgo, formatDateTime, formatDuration, formatMs, formatUptime } from '~/lib/format';
import { useTimeZone } from '~/lib/me-context';
import { useChecks, useDeleteMonitor, useMonitor, useMonitorIncidents, usePauseMonitor, useStats } from '~/lib/queries';

export function meta() {
  return [{ title: 'Monitor · Watchdog' }];
}

const RANGE_LABEL: Record<StatsRange, string> = {
  '24h': '24 hours',
  '7d': '7 days',
  '30d': '30 days',
  '90d': '90 days',
  '1y': '1 year',
};
const isRange = (v: string | null): v is StatsRange => (STATS_RANGES as readonly string[]).includes(v ?? '');

// Framework-required default export (section M9 step 7).
export default function MonitorDetail() {
  const { id = '' } = useParams();
  const monitor = useMonitor(id);
  const timeZone = useTimeZone();

  if (monitor.isPending) return <Loading label="Loading monitor" rows={6} />;
  if (monitor.isError) return <ErrorState error={monitor.error} retry={() => void monitor.refetch()} />;
  const m = monitor.data;
  return (
    <div className="space-y-6">
      <Header monitor={m} timeZone={timeZone} />
      <StatsSection id={id} timeZone={timeZone} />
      <div className="grid gap-6 lg:grid-cols-3">
        <div className="lg:col-span-2">
          <IncidentsSection id={id} timeZone={timeZone} />
        </div>
        <div className="space-y-6">
          {m.type === 'heartbeat' && <HeartbeatCard monitor={m} timeZone={timeZone} />}
          {m.type === 'http' && (
            <>
              <CertificateCard certificate={m.certificate} warnDays={m.sslWarnDays} timeZone={timeZone} />
              <SiteChecksCard id={id} timeZone={timeZone} />
            </>
          )}
          <BadgeCard monitor={m} />
        </div>
      </div>
      {m.type === 'heartbeat' && <PingsSection id={id} timeZone={timeZone} />}
      <RecentChecks id={id} timeZone={timeZone} />
    </div>
  );
}

function Header({ monitor: m, timeZone }: { monitor: MonitorDto; timeZone: string }) {
  const navigate = useNavigate();
  const pause = usePauseMonitor(m.id);
  const remove = useDeleteMonitor(m.id);
  const checks = useChecks(m.id);
  const [confirming, setConfirming] = useState(false);
  const region = checks.data?.items[0]?.region;
  return (
    <header className="space-y-3">
      <Link to="/dashboard" className="inline-flex items-center gap-1.5 text-sm text-muted hover:text-text">
        <ArrowLeftIcon size={14} /> Dashboard
      </Link>
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-3">
            <h1 className="text-2xl font-semibold tracking-tight">{m.name}</h1>
            <StatusBadge status={displayStatus(m)} size="lg" />
          </div>
          <p className="num truncate text-sm text-muted">
            {m.type === 'http' ? (
              <a href={m.url} target="_blank" rel="noreferrer noopener" className="hover:underline">
                {m.url}
              </a>
            ) : m.type === 'tcp' ? (
              <>TCP {monitorTarget(m)}</>
            ) : (
              <>Heartbeat: expects a ping {scheduleText(m.heartbeat.schedule)}</>
            )}
          </p>
          <p className="text-sm text-muted">
            {m.lastCheckedAt ? (
              <span title={formatDateTime(m.lastCheckedAt, timeZone)}>Last checked {formatAgo(m.lastCheckedAt)}</span>
            ) : (
              'Not checked yet'
            )}
            {region && region !== 'primary' && <> · measured from {region[0]?.toUpperCase() + region.slice(1)}</>}
            {m.type !== 'heartbeat' && (
              <>
                {' · '}every {m.intervalSeconds < 60 ? `${m.intervalSeconds} s` : `${m.intervalSeconds / 60} min`}
              </>
            )}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button busy={pause.isPending} onClick={() => pause.mutate(!m.isPaused)}>
            {m.isPaused ? <PlayIcon size={14} /> : <PauseIcon />}
            {m.isPaused ? 'Resume' : 'Pause'}
          </Button>
          <ButtonLink to={`/monitors/${m.id}/edit`}>Edit</ButtonLink>
          <Button variant="danger" onClick={() => setConfirming(true)}>
            <TrashIcon /> Delete
          </Button>
        </div>
      </div>
      {m.suspendedReason && <Notice tone="warn">{SUSPENDED_REASON_TEXT[m.suspendedReason]}</Notice>}
      {m.lastCheck && !m.lastCheck.ok && m.lastCheck.reason && (
        <Notice tone="error">
          {FAILURE_REASON_TEXT[m.lastCheck.reason]}
          {m.lastCheck.statusCode !== null && <> (HTTP {m.lastCheck.statusCode})</>}
        </Notice>
      )}
      {confirming && (
        <div
          role="alertdialog"
          aria-labelledby="delete-title"
          className="rounded-xl border border-down/40 bg-down-soft p-4"
        >
          <p id="delete-title" className="font-medium">
            Delete “{m.name}”?
          </p>
          <p className="mt-1 text-sm">Its checks, incidents and statistics are deleted too. This cannot be undone.</p>
          <div className="mt-3 flex gap-2">
            <Button
              variant="danger"
              busy={remove.isPending}
              autoFocus
              onClick={() =>
                remove.mutate(undefined, { onSuccess: () => void navigate('/dashboard', { replace: true }) })
              }
            >
              Delete monitor
            </Button>
            <Button variant="ghost" onClick={() => setConfirming(false)}>
              Keep it
            </Button>
          </div>
        </div>
      )}
    </header>
  );
}

function StatsSection({ id, timeZone }: { id: string; timeZone: string }) {
  const [params, setParams] = useSearchParams();
  const range: StatsRange = isRange(params.get('range')) ? (params.get('range') as StatsRange) : '24h';
  const stats = useStats(id, range);
  const bars = useStats(id, '90d');

  return (
    <section aria-labelledby="stats-heading" className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 id="stats-heading" className="text-lg font-semibold">
          Performance
        </h2>
        <div
          role="radiogroup"
          aria-label="Time range"
          className="inline-flex rounded-lg border border-border bg-surface p-0.5"
        >
          {STATS_RANGES.map((r) => (
            <button
              key={r}
              type="button"
              role="radio"
              aria-checked={r === range}
              aria-label={RANGE_LABEL[r]}
              onClick={() => setParams({ range: r }, { replace: true, preventScrollReset: true })}
              className={`num rounded-md px-2.5 py-1 text-sm ${r === range ? 'bg-accent text-accent-fg' : 'text-muted hover:text-text'}`}
            >
              {r}
            </button>
          ))}
        </div>
      </div>

      {stats.isPending ? (
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
          {Array.from({ length: 4 }, (_, i) => (
            <Skeleton key={i} className="h-24" />
          ))}
        </div>
      ) : stats.isError ? (
        <ErrorState error={stats.error} retry={() => void stats.refetch()} />
      ) : (
        <div
          className={stats.isPlaceholderData ? 'opacity-60 transition-opacity' : ''}
          aria-busy={stats.isPlaceholderData}
        >
          <StatCards stats={stats.data} />
          <Card className="mt-4">
            <h3 className="mb-3 text-sm font-medium text-muted">Response time · last {RANGE_LABEL[range]}</h3>
            {stats.data.series.length === 0 ? (
              <EmptyState title="No checks in this range yet">The chart fills in as checks run.</EmptyState>
            ) : (
              <ResponseTimeChart stats={stats.data} timeZone={timeZone} />
            )}
          </Card>
          {stats.data.phases && (
            <Card className="mt-4">
              <h3 className="mb-3 text-sm font-medium text-muted">Where the time goes (median of each phase)</h3>
              <PhaseBreakdown phases={stats.data.phases} />
            </Card>
          )}
          {stats.data.failureReasons && stats.data.failureReasons.length > 0 && (
            <Card className="mt-4">
              <h3 className="mb-2 text-sm font-medium text-muted">Why checks failed</h3>
              <ul className="space-y-1 text-sm">
                {stats.data.failureReasons.map((f) => (
                  <li key={f.reason} className="flex justify-between gap-4">
                    <span>{FAILURE_REASON_TEXT[f.reason]}</span>
                    <span className="num text-muted">{f.count}</span>
                  </li>
                ))}
              </ul>
            </Card>
          )}
        </div>
      )}

      <Card>
        <h3 className="mb-3 text-sm font-medium text-muted">Uptime per day · last 90 days ({timeZone})</h3>
        {bars.isPending ? (
          <Skeleton className="h-10" />
        ) : bars.isError ? (
          <ErrorState error={bars.error} />
        ) : (
          <UptimeBars days={bars.data.days} />
        )}
      </Card>
    </section>
  );
}

const APDEX_TEXT = {
  excellent: 'Excellent',
  good: 'Good',
  fair: 'Fair',
  poor: 'Poor',
  unacceptable: 'Unacceptable',
} as const;

function StatCards({ stats: s }: { stats: MonitorStatsDto }) {
  const budgetLeft = s.errorBudget.allowedMs - s.errorBudget.usedMs;
  const approx = s.latency.exact ? '' : '≈ ';
  return (
    <dl className="grid grid-cols-2 gap-3 md:grid-cols-4">
      <Card>
        <dt className="text-sm text-muted">Uptime</dt>
        <dd className="num mt-1 text-2xl font-semibold">{formatUptime(s.uptime)}</dd>
        <dd className="mt-1 text-xs text-muted">
          {s.downtimeMs > 0 ? `Down ${formatDuration(s.downtimeMs)}` : 'No downtime'} ·{' '}
          {budgetLeft >= 0
            ? `${formatDuration(budgetLeft)} of budget left for ${formatUptime(s.errorBudget.target)}`
            : `over the ${formatUptime(s.errorBudget.target)} budget`}
        </dd>
      </Card>
      <Card>
        <dt className="text-sm text-muted">Response time</dt>
        <dd className="num mt-1 text-2xl font-semibold">
          {s.latency.p50Ms === null ? '—' : `${approx}${formatMs(s.latency.p50Ms)}`}
        </dd>
        <dd className="num mt-1 text-xs text-muted">
          p95 {s.latency.p95Ms === null ? '—' : `${approx}${formatMs(s.latency.p95Ms)}`} · p99{' '}
          {s.latency.p99Ms === null ? '—' : `${approx}${formatMs(s.latency.p99Ms)}`}
        </dd>
        {s.latency.p99Ms === null && s.latency.samples > 0 && (
          <dd className="mt-1 text-xs text-muted">p99 needs 1,000 checks; p95 needs 100.</dd>
        )}
      </Card>
      <Card>
        <dt className="text-sm text-muted">Apdex</dt>
        <dd className="num mt-1 text-2xl font-semibold">{s.apdex ? s.apdex.score.toFixed(2) : '—'}</dd>
        <dd className="mt-1 text-xs text-muted">
          {s.apdex ? `${APDEX_TEXT[s.apdex.rating]} · T = ${formatMs(s.apdex.thresholdMs)}` : 'Not enough checks yet'}
        </dd>
      </Card>
      <Card>
        <dt className="text-sm text-muted">Incidents</dt>
        <dd className="num mt-1 text-2xl font-semibold">{s.incidents}</dd>
        <dd className="mt-1 text-xs text-muted">
          {s.mttrMs === null ? 'No resolved incidents' : `Fixed in ${formatDuration(s.mttrMs)} on average (MTTR)`}
        </dd>
      </Card>
    </dl>
  );
}

function IncidentsSection({ id, timeZone }: { id: string; timeZone: string }) {
  const incidents = useMonitorIncidents(id);
  return (
    <section aria-labelledby="monitor-incidents" className="space-y-2">
      <h2 id="monitor-incidents" className="text-lg font-semibold">
        Incidents
      </h2>
      {incidents.isPending ? (
        <Loading label="Loading incidents" rows={2} />
      ) : incidents.isError ? (
        <ErrorState error={incidents.error} retry={() => void incidents.refetch()} />
      ) : incidents.data.items.length === 0 ? (
        <EmptyState title="No incidents">Every check has passed, or the monitor is new.</EmptyState>
      ) : (
        <ul className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-surface">
          {incidents.data.items.map((i) => (
            <IncidentLine key={i.id} incident={i} timeZone={timeZone} />
          ))}
        </ul>
      )}
    </section>
  );
}

function RecentChecks({ id, timeZone }: { id: string; timeZone: string }) {
  const checks = useChecks(id);
  return (
    <section aria-labelledby="recent-checks" className="space-y-2">
      <h2 id="recent-checks" className="text-lg font-semibold">
        Recent checks
      </h2>
      {checks.isPending ? (
        <Loading label="Loading checks" rows={3} />
      ) : checks.isError ? (
        <ErrorState error={checks.error} retry={() => void checks.refetch()} />
      ) : checks.data.items.length === 0 ? (
        <EmptyState title="No checks yet">The first check runs within a minute of saving.</EmptyState>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-border bg-surface">
          <table className="w-full text-sm">
            <caption className="sr-only">The latest checks, newest first</caption>
            <thead className="text-left text-xs text-muted">
              <tr className="border-b border-border">
                <th scope="col" className="px-4 py-2 font-medium">
                  Time ({timeZone})
                </th>
                <th scope="col" className="px-4 py-2 font-medium">
                  Result
                </th>
                <th scope="col" className="px-4 py-2 font-medium">
                  Status
                </th>
                <th scope="col" className="px-4 py-2 text-right font-medium">
                  Total
                </th>
                <th scope="col" className="hidden px-4 py-2 text-right font-medium md:table-cell">
                  Server
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {checks.data.items.map((c) => (
                <tr key={c.checkedAt}>
                  <td className="num px-4 py-2 whitespace-nowrap">{formatDateTime(c.checkedAt, timeZone)}</td>
                  <td className="px-4 py-2">
                    <StatusBadge status={c.ok ? (c.slow ? 'slow' : 'up') : 'down'} />
                    {!c.ok && c.failureReason && (
                      <span className="ml-2 text-xs text-muted">
                        {c.errorMessage ?? FAILURE_REASON_TEXT[c.failureReason]}
                      </span>
                    )}
                  </td>
                  <td className="num px-4 py-2">{c.statusCode ?? '—'}</td>
                  <td className="num px-4 py-2 text-right">{formatMs(c.totalMs)}</td>
                  <td className="num hidden px-4 py-2 text-right md:table-cell">{formatMs(c.serverMs)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
