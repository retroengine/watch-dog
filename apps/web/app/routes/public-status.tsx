import { useParams } from 'react-router';
import type { Route } from './+types/public-status';
import { Logo } from '~/components/logo';
import { ComponentStatusBadge, OverallBanner } from '~/components/public-status';
import { ThemeToggle } from '~/components/theme-toggle';
import { Card, ErrorState, Loading } from '~/components/ui';
import { UptimeBars } from '~/components/uptime-bars';
import { isApiError } from '~/lib/api';
import { formatDateTime, formatUptime } from '~/lib/format';
import { usePublicStatus } from '~/lib/queries';

export function meta(): Route.MetaDescriptors {
  return [{ title: 'Status | Watchdog' }, { name: 'robots', content: 'noindex' }];
}

// Framework-required default export: a public status page (section M10 step 5). Not pre-rendered: it loads
// through the SPA fallback and reads the public API, which returns only what the owner chose to show.
export default function PublicStatus() {
  const { slug = '' } = useParams();
  const status = usePublicStatus(slug);

  return (
    <div className="mx-auto flex min-h-dvh max-w-3xl flex-col px-4 py-8 sm:px-6">
      <main className="flex-1">
        {status.isPending ? (
          <Loading label="Loading status" rows={4} />
        ) : isApiError(status.error, 'NOT_FOUND') ? (
          <div className="py-24 text-center">
            <title>Status page not found | Watchdog</title>
            <h1 className="text-2xl font-semibold">This status page does not exist</h1>
            <p className="mt-2 text-muted">The address may be wrong, or the page is no longer published.</p>
          </div>
        ) : status.isError ? (
          <ErrorState error={status.error} retry={() => void status.refetch()} />
        ) : (
          <StatusBody data={status.data} />
        )}
      </main>
      <footer className="mt-12 flex items-center justify-between border-t border-border pt-6 text-sm text-muted">
        <span className="inline-flex items-center gap-2">
          Powered by <Logo />
        </span>
        <ThemeToggle />
      </footer>
    </div>
  );
}

function StatusBody({ data }: { data: NonNullable<ReturnType<typeof usePublicStatus>['data']> }) {
  const tz = data.timezone;
  const now = Date.now();
  const ongoing = data.maintenance.filter((m) => new Date(m.startsAt).getTime() <= now);
  const upcoming = data.maintenance.filter((m) => new Date(m.startsAt).getTime() > now);
  return (
    <div className="space-y-8">
      <title>{`${data.title} | Status`}</title>
      <header className="space-y-2">
        <h1 className="text-3xl font-semibold tracking-tight">{data.title}</h1>
        {data.description && <p className="text-muted">{data.description}</p>}
      </header>

      <OverallBanner status={data.overall} />

      {ongoing.length + upcoming.length > 0 && (
        <section aria-labelledby="maintenance-heading" className="space-y-3">
          <h2 id="maintenance-heading" className="text-lg font-semibold">
            Maintenance
          </h2>
          <ul className="space-y-2">
            {[...ongoing, ...upcoming].map((m) => (
              <li key={`${m.startsAt}-${m.components.join()}`}>
                <Card className="text-sm">
                  <p className="font-medium">
                    {new Date(m.startsAt).getTime() <= now ? 'In progress' : 'Scheduled'}: {m.components.join(', ')}
                  </p>
                  <p className="mt-1 text-muted">
                    {formatDateTime(m.startsAt, tz)} to {formatDateTime(m.endsAt, tz)}
                  </p>
                </Card>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section aria-labelledby="components-heading" className="space-y-3">
        <h2 id="components-heading" className="text-lg font-semibold">
          Components
        </h2>
        {data.components.length === 0 ? (
          <p className="text-muted">Nothing is listed on this page yet.</p>
        ) : (
          <ul className="space-y-3">
            {data.components.map((c) => (
              <li key={c.name}>
                <Card className="space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="font-medium">{c.name}</h3>
                    <div className="flex items-center gap-3">
                      <span className="num text-sm text-muted">
                        {c.uptime90d === null ? 'No data' : `${formatUptime(c.uptime90d)} uptime, 90 days`}
                      </span>
                      <ComponentStatusBadge status={c.status} />
                    </div>
                  </div>
                  <UptimeBars days={c.days.map((d) => ({ day: d.date, uptime: d.uptime }))} />
                </Card>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section aria-labelledby="incidents-heading" className="space-y-3">
        <h2 id="incidents-heading" className="text-lg font-semibold">
          Recent incidents
        </h2>
        {data.incidents.length === 0 ? (
          <p className="text-muted">No incidents in the last 14 days.</p>
        ) : (
          <ul className="divide-y divide-border rounded-xl border border-border bg-surface">
            {data.incidents.map((i) => (
              <li
                key={`${i.component}-${i.startedAt}`}
                className="flex flex-wrap justify-between gap-2 px-4 py-3 text-sm"
              >
                <span className="font-medium">{i.component}</span>
                <span className="text-muted">
                  {formatDateTime(i.startedAt, tz)}
                  {' to '}
                  {i.resolvedAt ? formatDateTime(i.resolvedAt, tz) : <strong className="text-down">ongoing</strong>}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <p className="text-xs text-muted">
        Updated {formatDateTime(data.updatedAt, tz)}. Days are in {tz}.
      </p>
    </div>
  );
}
