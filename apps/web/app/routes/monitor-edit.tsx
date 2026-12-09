import { Link, useNavigate, useParams } from 'react-router';
import type { Route } from './+types/monitor-edit';
import { ArrowLeftIcon } from '~/components/icons';
import { MonitorForm } from '~/components/monitor-form';
import { ErrorState, Loading, PageHeader } from '~/components/ui';
import { formValuesFrom, toUpdateInput } from '~/lib/monitor-form';
import { useMonitor, useUpdateMonitor } from '~/lib/queries';

export function meta(): Route.MetaDescriptors {
  return [{ title: 'Edit monitor · Watchdog' }];
}

// Framework-required default export.
export default function EditMonitor() {
  const { id = '' } = useParams();
  const navigate = useNavigate();
  const monitor = useMonitor(id);
  const update = useUpdateMonitor(id);

  if (monitor.isPending) return <Loading label="Loading monitor" rows={5} />;
  if (monitor.isError) return <ErrorState error={monitor.error} retry={() => void monitor.refetch()} />;
  const m = monitor.data;
  return (
    <>
      <Link to={`/monitors/${id}`} className="mb-4 inline-flex items-center gap-1.5 text-sm text-muted hover:text-text">
        <ArrowLeftIcon size={14} /> {m.name}
      </Link>
      <PageHeader title="Edit monitor">
        <p className="text-sm text-muted">Changing the address resets its status and checks it right away.</p>
      </PageHeader>
      <MonitorForm
        // A new key per saved version, so the form starts from what the server now has.
        key={m.updatedAt}
        defaultValues={formValuesFrom(m)}
        storedSecrets={m.secretHeaders}
        submitLabel="Save changes"
        onSubmit={async (values) => {
          await update.mutateAsync(toUpdateInput(values));
          void navigate(`/monitors/${id}`);
        }}
      />
    </>
  );
}
