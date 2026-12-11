import { zodResolver } from '@hookform/resolvers/zod';
import {
  HeartbeatMonitorForm as HeartbeatSchema,
  TcpMonitorForm as TcpSchema,
  type HeartbeatMonitorFormInput,
  type HeartbeatMonitorFormValues,
  type HeartbeatSchedule,
  type TcpMonitorFormInput,
  type TcpMonitorFormValues,
} from '@watchdog/shared';
import { useState } from 'react';
import { Controller, useForm, type FieldValues, type Path, type UseFormSetError } from 'react-hook-form';
import { isApiError } from '~/lib/api';
import { useCurrentUser } from '~/lib/me-context';
import { zoneList } from '~/lib/time-zones';
import { ChannelPicker, INTERVALS, intervalLabel, Section } from './monitor-form';
import { Button, Field, inputClass, LabeledInput, Notice } from './ui';

/** Field errors from the API land on their inputs; anything else is shown above the form. */
async function saveWith<T extends FieldValues>(
  save: () => Promise<unknown>,
  setError: UseFormSetError<T>,
  setServerError: (message: string | null) => void,
): Promise<void> {
  setServerError(null);
  try {
    await save();
  } catch (e) {
    if (isApiError(e)) {
      for (const [field, messages] of Object.entries(e.fields ?? {}))
        setError(field as Path<T>, { message: messages[0] });
      setServerError(e.message);
    } else {
      setServerError('Could not save. Check your connection and try again.');
    }
  }
}

type FormProps<V> = { defaultValues: V; submitLabel: string; onSubmit: (values: V) => Promise<unknown> };

/** A TCP port check (section M13 B): can a connection be opened to host:port? */
export function TcpMonitorForm({ defaultValues, submitLabel, onSubmit }: FormProps<TcpMonitorFormValues>) {
  const me = useCurrentUser();
  const { register, control, handleSubmit, formState, setError } = useForm<
    TcpMonitorFormInput,
    unknown,
    TcpMonitorFormValues
  >({
    resolver: zodResolver(TcpSchema),
    defaultValues,
    mode: 'onTouched',
  });
  const errors = formState.errors;
  const [serverError, setServerError] = useState<string | null>(null);
  const submit = handleSubmit((values) => saveWith(() => onSubmit(values), setError, setServerError));

  return (
    <form onSubmit={submit} noValidate className="space-y-6">
      {serverError && <Notice tone="error">{serverError}</Notice>}
      <Section title="Basics" open>
        <div className="grid gap-4 sm:grid-cols-2">
          <LabeledInput label="Name" placeholder="Database" error={errors.name?.message} {...register('name')} />
          <div className="grid grid-cols-[1fr_7rem] gap-3">
            <LabeledInput
              label="Host"
              placeholder="db.example.com"
              className="num"
              error={errors.host?.message}
              {...register('host')}
            />
            <LabeledInput
              label="Port"
              type="number"
              min={1}
              max={65_535}
              className="num"
              error={errors.port?.message}
              {...register('port', { valueAsNumber: true })}
            />
          </div>
          <Field label="Check every" error={errors.intervalSeconds?.message}>
            {(id, describedBy) => (
              <select
                id={id}
                aria-describedby={describedBy}
                className={inputClass}
                {...register('intervalSeconds', { valueAsNumber: true })}
              >
                {INTERVALS.map((s) => (
                  <option key={s} value={s} disabled={s < me.plan.minIntervalSeconds}>
                    {intervalLabel(s)}
                    {s < me.plan.minIntervalSeconds ? ' (paid plans)' : ''}
                  </option>
                ))}
              </select>
            )}
          </Field>
          <LabeledInput
            label="Alert me after this many failed checks in a row"
            type="number"
            min={1}
            max={10}
            error={errors.failureThreshold?.message}
            {...register('failureThreshold', { valueAsNumber: true })}
          />
        </div>
        <p className="text-xs text-muted">
          Up means a connection opened; nothing is sent. The host must be public. You can check up to 3 ports per host
          and 10 TCP monitors in all.
        </p>
      </Section>
      <Section title="Alerts">
        <Controller
          control={control}
          name="channelIds"
          render={({ field }) => <ChannelPicker value={field.value ?? []} onChange={field.onChange} />}
        />
      </Section>
      <div className="border-t border-border pt-6">
        <Button type="submit" variant="primary" busy={formState.isSubmitting}>
          {submitLabel}
        </Button>
      </div>
    </form>
  );
}

const PERIODS = [
  [300, 'Every 5 minutes'],
  [900, 'Every 15 minutes'],
  [3600, 'Every hour'],
  [21_600, 'Every 6 hours'],
  [86_400, 'Every day'],
  [604_800, 'Every week'],
] as const;

const GRACES = [
  [60, '1 minute'],
  [300, '5 minutes'],
  [900, '15 minutes'],
  [3600, '1 hour'],
  [21_600, '6 hours'],
] as const;

/** A heartbeat (section M13 A): the job pings us; no ping by its deadline means it didn't run. */
export function HeartbeatMonitorForm({ defaultValues, submitLabel, onSubmit }: FormProps<HeartbeatMonitorFormValues>) {
  const me = useCurrentUser();
  const { register, control, handleSubmit, formState, setError } = useForm<
    HeartbeatMonitorFormInput,
    unknown,
    HeartbeatMonitorFormValues
  >({
    resolver: zodResolver(HeartbeatSchema),
    defaultValues,
    mode: 'onTouched',
  });
  const errors = formState.errors;
  const [serverError, setServerError] = useState<string | null>(null);
  const submit = handleSubmit((values) => saveWith(() => onSubmit(values), setError, setServerError));
  const scheduleError = (errors.schedule as Record<string, { message?: string }> | undefined) ?? {};

  return (
    <form onSubmit={submit} noValidate className="space-y-6">
      {serverError && <Notice tone="error">{serverError}</Notice>}
      <Section title="Basics" open>
        <LabeledInput label="Name" placeholder="Nightly backup" error={errors.name?.message} {...register('name')} />
        <Controller
          control={control}
          name="schedule"
          render={({ field }) => (
            <ScheduleInput
              value={field.value}
              onChange={field.onChange}
              defaultZone={me.timezone}
              errors={{
                expression: scheduleError.expression?.message ?? errors.schedule?.message,
                timezone: scheduleError.timezone?.message,
                periodSeconds: scheduleError.periodSeconds?.message,
              }}
            />
          )}
        />
        <Field
          label="Grace period"
          hint="How late a ping may be before it counts as missed."
          error={errors.graceSeconds?.message}
        >
          {(id, describedBy) => (
            <select
              id={id}
              aria-describedby={describedBy}
              className={`${inputClass} sm:w-56`}
              {...register('graceSeconds', { valueAsNumber: true })}
            >
              {GRACES.map(([s, label]) => (
                <option key={s} value={s}>
                  {label}
                </option>
              ))}
            </select>
          )}
        </Field>
      </Section>
      <Section title="Alerts">
        <Controller
          control={control}
          name="channelIds"
          render={({ field }) => <ChannelPicker value={field.value ?? []} onChange={field.onChange} />}
        />
      </Section>
      <div className="border-t border-border pt-6">
        <Button type="submit" variant="primary" busy={formState.isSubmitting}>
          {submitLabel}
        </Button>
      </div>
    </form>
  );
}

function ScheduleInput({
  value,
  onChange,
  defaultZone,
  errors,
}: {
  value: HeartbeatSchedule;
  onChange: (s: HeartbeatSchedule) => void;
  defaultZone: string;
  errors: { expression?: string; timezone?: string; periodSeconds?: string };
}) {
  return (
    <fieldset className="space-y-3">
      <legend className="text-sm font-medium">The job runs</legend>
      <div className="flex flex-wrap gap-4 text-sm">
        <label className="flex items-center gap-2">
          <input
            type="radio"
            checked={value.kind === 'period'}
            onChange={() => onChange({ kind: 'period', periodSeconds: 86_400 })}
          />
          At a regular interval
        </label>
        <label className="flex items-center gap-2">
          <input
            type="radio"
            checked={value.kind === 'cron'}
            onChange={() => onChange({ kind: 'cron', expression: '0 2 * * *', timezone: defaultZone })}
          />
          On a cron schedule
        </label>
      </div>
      {value.kind === 'period' ? (
        <Field label="Interval" error={errors.periodSeconds}>
          {(id, describedBy) => (
            <select
              id={id}
              aria-describedby={describedBy}
              className={`${inputClass} sm:w-56`}
              value={value.periodSeconds}
              onChange={(e) => onChange({ kind: 'period', periodSeconds: Number(e.target.value) })}
            >
              {PERIODS.map(([s, label]) => (
                <option key={s} value={s}>
                  {label}
                </option>
              ))}
            </select>
          )}
        </Field>
      ) : (
        <div className="grid gap-3 sm:grid-cols-[1fr_16rem]">
          <Field
            label="Cron expression"
            hint='Five fields: minute hour day month weekday, e.g. "0 2 * * *" for 02:00 daily.'
            error={errors.expression}
          >
            {(id, describedBy) => (
              <input
                id={id}
                aria-describedby={describedBy}
                className={`${inputClass} num`}
                value={value.expression}
                onChange={(e) => onChange({ ...value, expression: e.target.value })}
              />
            )}
          </Field>
          <Field label="Time zone" error={errors.timezone}>
            {(id, describedBy) => (
              <select
                id={id}
                aria-describedby={describedBy}
                className={inputClass}
                value={value.timezone}
                onChange={(e) => onChange({ ...value, timezone: e.target.value })}
              >
                {zoneList(value.timezone).map((z) => (
                  <option key={z}>{z}</option>
                ))}
              </select>
            )}
          </Field>
        </div>
      )}
    </fieldset>
  );
}
