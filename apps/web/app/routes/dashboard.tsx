import { SUMMARY_RANGES, type MonitorDto } from '@watchdog/shared';
import { Link } from 'react-router';
import { CheckIcon, DownIcon, PauseIcon, PlusIcon } from '~/components/icons';
import { IncidentLine } from '~/components/incident-line';
import { byAttention, MonitorRow } from '~/components/monitor-row';
import { displayStatus } from '~/components/status-badge';
import {
  ButtonLink,
  Card,
  EmptyState,
  ErrorState,
  Loading,
  Notice,
  PageHeader,
  QuotaMeter,
  Skeleton,
} from '~/components/ui';
import { formatUptime } from '~/lib/format';
import { useCurrentUser } from '~/lib/me-context';
import { useChannels, useIncidents, useMonitors, useSummary } from '~/lib/queries';

export function meta() {
  return [{ title: 'Dashboard · Watchdog' }];
}

// Framework-required default export (section M9 step 8).
export default function Dashboard() {
  const me = useCurrentUser();
  const monitors = useMonitors();
  const quota = me.usage.monitors;

  return (
    <>
      <PageHeader
        title="Dashboard"
        actions={
          <ButtonLink to="/monitors/new" variant="primary">
            <PlusIcon /> Add monitor
          </ButtonLink>
        }
      >
        <QuotaMeter used={quota.used} allowed={quota.allowed} noun="monitors" />
      </PageHeader>
      <BrokenChannelsBanner />
      {monitors.isPending ? (
        <Loading label="Loading monitors" rows={4} />
      ) : monitors.isError ? (
        <ErrorState error={monitors.error} retry={() => void monitors.refetch()} />
      ) : monitors.data.length === 0 ? (
        <FirstMonitor />
      ) : (
        <div className="space-y-6">
          <SummaryCards monitors={monitors.data} />
          <MonitorList monitors={monitors.data} timeZone={me.timezone} />
          <RecentIncidents timeZone={me.timezone} />
        </div>
      )}
    </>
  );
}

function BrokenChannelsBanner() {
  const channels = useChannels();
  const broken = channels.data?.filter((c) => c.enabled && c.health === 'broken') ?? [];
  if (broken.length === 0) return null;
  return (
    <div className="mb-6">
      <Notice tone="warn">
        <strong className="font-medium">
          {broken.length === 1
            ? `“${broken[0]?.label}” is not delivering alerts.`
            : `${broken.length} alert channels are not delivering alerts.`}
        </strong>{' '}
        <Link to="/channels" className="underline underline-offset-2">
          Check your channels
        </Link>
      </Notice>
    </div>
  );
}

function SummaryCards({ monitors }: { monitors: MonitorDto[] }) {
  const summary = useSummary();
  const count = (s: string) => monitors.filter((m) => displayStatus(m) === s).length;
  const up = count('up') + count('slow');
  const tiles = [
    { label: 'Up', value: up, Icon: CheckIcon, className: 'text-up' },
    { label: 'Down', value: count('down'), Icon: DownIcon, className: 'text-down' },
    { label: 'Paused', value: count('paused') + count('suspended'), Icon: PauseIcon, className: 'text-idle' },
  ];
  return (
    <div className="grid grid-cols-2 gap-3 md:grid-cols-6">
      {tiles.map((t) => (
        <Card key={t.label} className="md:col-span-1">
          <p className={`flex items-center gap-1.5 text-sm ${t.className}`}>
            <t.Icon /> {t.label}
          </p>
          <p className="num mt-1 text-3xl font-semibold">{t.value}</p>
        </Card>
      ))}
      <Card className="col-span-2 md:col-span-3">
        <p className="text-sm text-muted">Overall uptime</p>
        {summary.isError ? (
          <p className="mt-2 text-sm text-down">Could not load uptime.</p>
        ) : (
          <dl className="mt-1 grid grid-cols-3 gap-2">
            {SUMMARY_RANGES.map((r) => (
              <div key={r}>
                <dt className="text-xs text-muted">{r === '24h' ? '24 hours' : r === '7d' ? '7 days' : '30 days'}</dt>
                <dd className="num text-xl font-semibold">
                  {summary.isPending ? <Skeleton className="h-7 w-20" /> : formatUptime(summary.data.uptime[r])}
                </dd>
              </div>
            ))}
          </dl>
        )}
      </Card>
    </div>
  );
}

function MonitorList({ monitors, timeZone }: { monitors: MonitorDto[]; timeZone: string }) {
  const sorted = [...monitors].sort(byAttention);
  return (
    <section aria-labelledby="monitors-heading">
      <h2 id="monitors-heading" className="mb-2 text-sm font-medium text-muted">
        Monitors
      </h2>
      <ul className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-surface">
        {sorted.map((m) => (
          <MonitorRow key={m.id} monitor={m} timeZone={timeZone} />
        ))}
      </ul>
    </section>
  );
}

function RecentIncidents({ timeZone }: { timeZone: string }) {
  const incidents = useIncidents(5);
  return (
    <section aria-labelledby="incidents-heading">
      <div className="mb-2 flex items-baseline justify-between">
        <h2 id="incidents-heading" className="text-sm font-medium text-muted">
          Recent incidents
        </h2>
        <Link to="/incidents" className="text-sm text-accent underline-offset-4 hover:underline">
          All incidents
        </Link>
      </div>
      {incidents.isPending ? (
        <Loading label="Loading incidents" rows={2} />
      ) : incidents.isError ? (
        <ErrorState error={incidents.error} retry={() => void incidents.refetch()} />
      ) : incidents.data.items.length === 0 ? (
        <EmptyState title="No incidents yet">When a monitor goes down, the outage shows up here.</EmptyState>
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

function FirstMonitor() {
  const steps = [
    ['Add a monitor', 'Paste the address of a website or API. Defaults are sensible; you can change them later.'],
    ['Test it', '“Test now” runs one real check and shows every phase of the request before you save.'],
    ['Get alerted', 'Alerts go to your account email from the start. Add Telegram, Discord or Slack any time.'],
  ];
  return (
    <EmptyState
      title="Watch your first site"
      action={
        <ButtonLink to="/monitors/new" variant="primary">
          <PlusIcon /> Add your first monitor
        </ButtonLink>
      }
    >
      <ol className="mt-4 space-y-3 text-left">
        {steps.map(([title, text], n) => (
          <li key={title} className="flex gap-3">
            <span className="num flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-accent-soft text-xs font-semibold text-accent">
              {n + 1}
            </span>
            <span>
              <span className="font-medium text-text">{title}.</span> {text}
            </span>
          </li>
        ))}
      </ol>
    </EmptyState>
  );
}
