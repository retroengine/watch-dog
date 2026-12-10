import { zodResolver } from '@hookform/resolvers/zod';
import { useQueryClient } from '@tanstack/react-query';
import { UserName } from '@watchdog/shared';
import { useMemo, useState } from 'react';
import { useForm } from 'react-hook-form';
import { useNavigate } from 'react-router';
import { z } from 'zod';
import { PushSettings } from '~/components/push-settings';
import { Button, Card, Field, inputClass, LabeledInput, Notice, PageHeader, QuotaMeter } from '~/components/ui';
import { isApiError } from '~/lib/api';
import { formatTime } from '~/lib/format';
import { useCurrentUser } from '~/lib/me-context';
import { useDeleteMe, useUpdateMe } from '~/lib/queries';
import { zoneList } from '~/lib/time-zones';

export function meta() {
  return [{ title: 'Settings · Watchdog' }];
}

const ProfileForm = z.object({ name: UserName, timezone: z.string().min(1) });
type ProfileForm = z.infer<typeof ProfileForm>;

// Framework-required default export (section M9 step 9).
export default function Settings() {
  const me = useCurrentUser();
  return (
    <>
      <PageHeader title="Settings" />
      <div className="space-y-6">
        <Profile />
        <Card>
          <h2 className="font-medium">Plan and usage</h2>
          <p className="mt-1 text-sm text-muted">
            You are on the <strong className="text-text">{me.plan.name}</strong> plan: checks as often as every{' '}
            {me.plan.minIntervalSeconds < 60
              ? `${me.plan.minIntervalSeconds} seconds`
              : `${me.plan.minIntervalSeconds / 60} minutes`}
            .
          </p>
          <div className="mt-4 flex flex-wrap gap-8">
            <QuotaMeter used={me.usage.monitors.used} allowed={me.usage.monitors.allowed} noun="monitors" />
            <QuotaMeter used={me.usage.statusPages.used} allowed={me.usage.statusPages.allowed} noun="status pages" />
          </div>
        </Card>
        <PushSettings />
        <DeleteAccount />
      </div>
    </>
  );
}

function Profile() {
  const me = useCurrentUser();
  const update = useUpdateMe();
  const zones = useMemo(() => zoneList(me.timezone), [me.timezone]);
  const { register, handleSubmit, formState, watch, reset } = useForm<ProfileForm>({
    resolver: zodResolver(ProfileForm),
    defaultValues: { name: me.name, timezone: me.timezone },
  });
  const zone = watch('timezone');

  const onSubmit = handleSubmit(async (values) => {
    const saved = await update.mutateAsync(values).catch(() => null);
    if (saved) reset({ name: saved.name, timezone: saved.timezone });
  });

  return (
    <Card>
      <h2 className="font-medium">Profile</h2>
      <form onSubmit={onSubmit} noValidate className="mt-4 space-y-4">
        {update.isError && (
          <Notice tone="error">{isApiError(update.error) ? update.error.message : 'Could not save.'}</Notice>
        )}
        {update.isSuccess && !formState.isDirty && <Notice tone="ok">Saved.</Notice>}
        <div className="grid gap-4 sm:grid-cols-2">
          <LabeledInput label="Name" autoComplete="name" error={formState.errors.name?.message} {...register('name')} />
          <LabeledInput
            label="Email"
            value={me.email}
            readOnly
            disabled
            hint="Used to sign in and for account emails."
          />
          <Field
            label="Time zone"
            hint={`Times, uptime bars and daily reports use it. It is ${formatTime(new Date(), zone)} there now.`}
          >
            {(id, describedBy) => (
              <select id={id} aria-describedby={describedBy} className={inputClass} {...register('timezone')}>
                {zones.map((z) => (
                  <option key={z} value={z}>
                    {z.replaceAll('_', ' ')}
                  </option>
                ))}
              </select>
            )}
          </Field>
        </div>
        <Button type="submit" variant="primary" busy={formState.isSubmitting} disabled={!formState.isDirty}>
          Save
        </Button>
      </form>
    </Card>
  );
}

/** Deleting everything needs the word DELETE typed out, not just a click. */
function DeleteAccount() {
  const remove = useDeleteMe();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [typed, setTyped] = useState('');
  return (
    <Card className="border-down/40">
      <h2 className="font-medium text-down">Delete account</h2>
      <p className="mt-1 text-sm text-muted">
        Deletes your monitors, their history, incidents, channels and status pages, then signs you out. This cannot be
        undone.
      </p>
      <form
        className="mt-4 flex flex-wrap items-end gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          remove.mutate(undefined, {
            onSuccess: () => {
              queryClient.clear();
              void navigate('/', { replace: true });
            },
          });
        }}
      >
        <Field
          label={
            <>
              Type <span className="num">DELETE</span> to confirm
            </>
          }
        >
          {(id) => (
            <input
              id={id}
              className={`${inputClass} num w-48`}
              autoComplete="off"
              value={typed}
              onChange={(e) => setTyped(e.target.value)}
            />
          )}
        </Field>
        <Button type="submit" variant="danger" disabled={typed !== 'DELETE'} busy={remove.isPending}>
          Delete my account
        </Button>
      </form>
      {remove.isError && (
        <div className="mt-3">
          <Notice tone="error">
            {isApiError(remove.error) ? remove.error.message : 'Could not delete the account.'}
          </Notice>
        </div>
      )}
    </Card>
  );
}
