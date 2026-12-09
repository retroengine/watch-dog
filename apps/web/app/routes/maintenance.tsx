import { zodResolver } from '@hookform/resolvers/zod';
import { windowProblem, type MaintenanceWindowDto } from '@watchdog/shared';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
import { PlusIcon, TrashIcon, WrenchIcon } from '~/components/icons';
import {
  Button,
  Card,
  EmptyState,
  ErrorState,
  Field,
  inputClass,
  LabeledInput,
  Loading,
  Notice,
  PageHeader,
} from '~/components/ui';
import { isApiError } from '~/lib/api';
import { formatDateTime, zoneAbbr } from '~/lib/format';
import { useTimeZone } from '~/lib/me-context';
import {
  useCreateMaintenanceWindow,
  useDeleteMaintenanceWindow,
  useMaintenanceWindows,
  useMonitors,
  useUpdateMaintenanceWindow,
} from '~/lib/queries';
import { isoToLocalInput, localInputToIso } from '~/lib/zoned-input';

export function meta() {
  return [{ title: 'Maintenance · Watchdog' }];
}

const STATE_LABEL: Record<MaintenanceWindowDto['state'], string> = {
  active: 'In progress',
  upcoming: 'Scheduled',
  ended: 'Ended',
};

// Framework-required default export (section M10 step 3).
export default function Maintenance() {
  const windows = useMaintenanceWindows();
  const [adding, setAdding] = useState(false);
  return (
    <>
      <PageHeader
        title="Maintenance"
        actions={
          !adding && (
            <Button variant="primary" onClick={() => setAdding(true)}>
              <PlusIcon /> Schedule maintenance
            </Button>
          )
        }
      >
        <p className="max-w-2xl text-sm text-muted">
          During a window, outages send no alerts and the time is left out of uptime. Windows can't start in the past,
          so downtime that has already been measured stays measured.
        </p>
      </PageHeader>
      {adding && <AddWindow onDone={() => setAdding(false)} />}
      {windows.isPending ? (
        <Loading label="Loading maintenance windows" rows={2} />
      ) : windows.isError ? (
        <ErrorState error={windows.error} retry={() => void windows.refetch()} />
      ) : windows.data.length === 0 ? (
        <EmptyState title="No maintenance scheduled">
          Schedule a window before planned work, such as a deploy or a database upgrade.
        </EmptyState>
      ) : (
        <ul className="space-y-3">
          {windows.data.map((w) => (
            <WindowItem key={w.id} window={w} />
          ))}
        </ul>
      )}
    </>
  );
}

function WindowItem({ window: w }: { window: MaintenanceWindowDto }) {
  const timeZone = useTimeZone();
  const update = useUpdateMaintenanceWindow();
  const remove = useDeleteMaintenanceWindow();
  const [confirming, setConfirming] = useState(false);
  return (
    <li>
      <Card className={w.state === 'ended' ? 'opacity-75' : ''}>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 space-y-1">
            <p className="flex flex-wrap items-center gap-2 font-medium">
              <span
                className={`inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-xs ${
                  w.state === 'active' ? 'bg-accent-soft text-accent' : 'bg-idle-soft text-idle'
                }`}
              >
                <WrenchIcon size={14} /> {STATE_LABEL[w.state]}
              </span>
              {w.monitorName ?? 'All monitors'}
            </p>
            <p className="text-sm text-muted">
              {formatDateTime(w.startsAt, timeZone)} to {formatDateTime(w.endsAt, timeZone)}
            </p>
            {w.reason && <p className="text-sm">{w.reason}</p>}
          </div>
          <div className="flex flex-wrap gap-2">
            {w.state === 'active' && (
              <Button
                busy={update.isPending}
                onClick={() => update.mutate({ id: w.id, endsAt: new Date().toISOString() })}
              >
                End now
              </Button>
            )}
            {confirming ? (
              <>
                <Button variant="danger" busy={remove.isPending} onClick={() => remove.mutate(w.id)}>
                  Delete window
                </Button>
                <Button variant="ghost" onClick={() => setConfirming(false)}>
                  Keep
                </Button>
              </>
            ) : (
              <Button variant="ghost" onClick={() => setConfirming(true)}>
                <TrashIcon /> <span className="sr-only">Delete this window</span>
              </Button>
            )}
          </div>
        </div>
        {confirming && w.state !== 'upcoming' && (
          <p className="mt-3 text-xs text-muted">
            Deleting a window that has started puts its time back into your uptime, outages included.
          </p>
        )}
        {(update.isError || remove.isError) && (
          <div className="mt-3">
            <Notice tone="error">{(update.error ?? remove.error)?.message}</Notice>
          </div>
        )}
      </Card>
    </li>
  );
}

const WindowForm = z.object({
  monitorId: z.string(), // '' = all monitors
  startsAt: z.string().min(1, 'Choose when it starts'),
  endsAt: z.string().min(1, 'Choose when it ends'),
  reason: z.string().trim().max(200),
});
type WindowForm = z.infer<typeof WindowForm>;

function AddWindow({ onDone }: { onDone: () => void }) {
  const timeZone = useTimeZone();
  const monitors = useMonitors();
  const create = useCreateMaintenanceWindow();
  const now = new Date();
  const { register, handleSubmit, formState, setError } = useForm<WindowForm>({
    resolver: zodResolver(
      WindowForm.superRefine((v, ctx) => {
        const start = localInputToIso(v.startsAt, timeZone);
        const end = localInputToIso(v.endsAt, timeZone);
        if (!start || !end) return;
        const problem = windowProblem(new Date(start), new Date(end));
        if (problem) ctx.addIssue({ code: 'custom', path: ['endsAt'], message: problem });
      }),
    ),
    defaultValues: {
      monitorId: '',
      startsAt: isoToLocalInput(now, timeZone),
      endsAt: isoToLocalInput(new Date(now.getTime() + 3600_000), timeZone),
      reason: '',
    },
  });
  const { errors } = formState;
  const zone = zoneAbbr(timeZone);

  const onSubmit = handleSubmit((v) => {
    const startsAt = localInputToIso(v.startsAt, timeZone);
    const endsAt = localInputToIso(v.endsAt, timeZone);
    if (!startsAt || !endsAt) return;
    create.mutate(
      { monitorId: v.monitorId || null, startsAt, endsAt, reason: v.reason || null },
      {
        onSuccess: onDone,
        onError: (e) => {
          if (!isApiError(e) || !e.fields) return;
          for (const field of ['startsAt', 'endsAt'] as const) {
            const message = e.fields[field]?.[0];
            if (message) setError(field, { message });
          }
        },
      },
    );
  });

  return (
    <Card className="mb-6">
      <form onSubmit={onSubmit} noValidate className="space-y-4">
        <h2 className="font-medium">Schedule maintenance</h2>
        {create.isError && !(isApiError(create.error) && create.error.fields) && (
          <Notice tone="error">{create.error.message}</Notice>
        )}
        <Field label="Monitors">
          {(id) => (
            <select id={id} className={inputClass} {...register('monitorId')}>
              <option value="">All my monitors</option>
              {monitors.data?.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
            </select>
          )}
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <LabeledInput
            label={`Starts (${zone})`}
            type="datetime-local"
            error={errors.startsAt?.message}
            {...register('startsAt')}
          />
          <LabeledInput
            label={`Ends (${zone})`}
            type="datetime-local"
            hint="At most 7 days after the start."
            error={errors.endsAt?.message}
            {...register('endsAt')}
          />
        </div>
        <LabeledInput
          label="Reason (optional)"
          hint="For you; it is not shown on status pages."
          maxLength={200}
          error={errors.reason?.message}
          {...register('reason')}
        />
        <div className="flex gap-2">
          <Button type="submit" variant="primary" busy={create.isPending}>
            Schedule
          </Button>
          <Button variant="ghost" onClick={onDone}>
            Cancel
          </Button>
        </div>
      </form>
    </Card>
  );
}
