import { MONITOR_TYPES, type MonitorType } from '@watchdog/shared';
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { MonitorForm } from '~/components/monitor-form';
import { HeartbeatMonitorForm, TcpMonitorForm } from '~/components/monitor-type-forms';
import { Notice, PageHeader } from '~/components/ui';
import { useCurrentUser } from '~/lib/me-context';
import {
  newFormValues,
  newHeartbeatValues,
  newTcpValues,
  toCreateHeartbeat,
  toCreateInput,
  toCreateTcp,
} from '~/lib/monitor-form';
import { useCreateMonitor } from '~/lib/queries';

export function meta() {
  return [{ title: 'Add a monitor · Watchdog' }];
}

const TYPE_LABELS: Record<MonitorType, { title: string; hint: string }> = {
  http: { title: 'Website or API', hint: 'We request a URL and check the answer.' },
  tcp: { title: 'TCP port', hint: 'We check that a port accepts connections, e.g. a database.' },
  heartbeat: { title: 'Cron job (heartbeat)', hint: 'Your job pings us; we alert when a ping is late.' },
};

// Framework-required default export.
export default function NewMonitor() {
  const navigate = useNavigate();
  const create = useCreateMonitor();
  const me = useCurrentUser();
  const [type, setType] = useState<MonitorType>('http');
  const full = me.usage.monitors.used >= me.usage.monitors.allowed;
  const created = (m: { id: string }) => void navigate(`/monitors/${m.id}`);
  return (
    <>
      <PageHeader title="Add a monitor">
        <p className="text-sm text-muted">
          A name and what to watch are enough. Everything else has a sensible default.
        </p>
      </PageHeader>
      {full && (
        <div className="mb-6">
          <Notice tone="warn">
            You are using all {me.usage.monitors.allowed} monitors on the {me.plan.name} plan. Delete one to add
            another.
          </Notice>
        </div>
      )}
      <fieldset className="mb-6">
        <legend className="mb-2 text-sm font-medium">What do you want to watch?</legend>
        <div className="grid gap-2 sm:grid-cols-3">
          {MONITOR_TYPES.map((t) => (
            <label
              key={t}
              className={`flex cursor-pointer gap-2 rounded-lg border p-3 text-sm ${type === t ? 'border-accent bg-accent-soft' : 'border-border'}`}
            >
              <input
                type="radio"
                name="monitor-type"
                checked={type === t}
                onChange={() => setType(t)}
                className="mt-0.5"
              />
              <span>
                <span className="block font-medium">{TYPE_LABELS[t].title}</span>
                <span className="text-xs text-muted">{TYPE_LABELS[t].hint}</span>
              </span>
            </label>
          ))}
        </div>
      </fieldset>
      {type === 'http' && (
        <MonitorForm
          defaultValues={newFormValues()}
          submitLabel="Save monitor"
          onSubmit={async (values) => created(await create.mutateAsync(toCreateInput(values)))}
        />
      )}
      {type === 'tcp' && (
        <TcpMonitorForm
          defaultValues={newTcpValues()}
          submitLabel="Save monitor"
          onSubmit={async (values) => created(await create.mutateAsync(toCreateTcp(values)))}
        />
      )}
      {type === 'heartbeat' && (
        <HeartbeatMonitorForm
          defaultValues={newHeartbeatValues(me.timezone)}
          submitLabel="Save monitor"
          onSubmit={async (values) => created(await create.mutateAsync(toCreateHeartbeat(values)))}
        />
      )}
    </>
  );
}
