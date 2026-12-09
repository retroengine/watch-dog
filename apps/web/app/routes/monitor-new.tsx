import { useNavigate } from 'react-router';
import { MonitorForm } from '~/components/monitor-form';
import { Notice, PageHeader } from '~/components/ui';
import { useCurrentUser } from '~/lib/me-context';
import { newFormValues, toCreateInput } from '~/lib/monitor-form';
import { useCreateMonitor } from '~/lib/queries';

export function meta() {
  return [{ title: 'Add a monitor · Watchdog' }];
}

// Framework-required default export.
export default function NewMonitor() {
  const navigate = useNavigate();
  const create = useCreateMonitor();
  const me = useCurrentUser();
  const full = me.usage.monitors.used >= me.usage.monitors.allowed;
  return (
    <>
      <PageHeader title="Add a monitor">
        <p className="text-sm text-muted">Name and address are enough. Everything else has a sensible default.</p>
      </PageHeader>
      {full && (
        <div className="mb-6">
          <Notice tone="warn">
            You are using all {me.usage.monitors.allowed} monitors on the {me.plan.name} plan. Delete one to add another.
          </Notice>
        </div>
      )}
      <MonitorForm
        defaultValues={newFormValues()}
        submitLabel="Save monitor"
        onSubmit={async (values) => {
          const m = await create.mutateAsync(toCreateInput(values));
          void navigate(`/monitors/${m.id}`);
        }}
      />
    </>
  );
}
