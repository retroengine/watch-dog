import { IncidentLine } from '~/components/incident-line';
import { EmptyState, ErrorState, Loading, PageHeader } from '~/components/ui';
import { useTimeZone } from '~/lib/me-context';
import { useIncidents } from '~/lib/queries';

export function meta() {
  return [{ title: 'Incidents · Watchdog' }];
}

// Framework-required default export.
export default function Incidents() {
  const incidents = useIncidents(100);
  const timeZone = useTimeZone();
  return (
    <>
      <PageHeader title="Incidents">
        <p className="text-sm text-muted">
          An incident starts at the first failed check and ends when the monitor recovers. Times in {timeZone}.
        </p>
      </PageHeader>
      {incidents.isPending ? (
        <Loading label="Loading incidents" rows={5} />
      ) : incidents.isError ? (
        <ErrorState error={incidents.error} retry={() => void incidents.refetch()} />
      ) : incidents.data.items.length === 0 ? (
        <EmptyState title="No incidents yet">When one of your monitors goes down, the outage is recorded here.</EmptyState>
      ) : (
        <ul className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-surface">
          {incidents.data.items.map((i) => (
            <IncidentLine key={i.id} incident={i} timeZone={timeZone} />
          ))}
        </ul>
      )}
    </>
  );
}
