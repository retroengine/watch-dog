import { zodResolver } from '@hookform/resolvers/zod';
import {
  HEADER_OPS,
  HTTP_METHODS,
  HttpMonitorForm as MonitorFormSchema,
  JSON_OPS,
  worstCaseDetectSeconds,
  type HttpMonitorFormInput as MonitorFormInput,
  type HttpMonitorFormValues as MonitorFormValues,
  type MaskedHeader,
} from '@watchdog/shared';
import { useEffect, useState, type ReactNode } from 'react';
import {
  Controller,
  useFieldArray,
  useForm,
  useWatch,
  type Control,
  type FieldErrors,
  type Path,
  type UseFormRegister,
} from 'react-hook-form';
import { Link } from 'react-router';
import { isApiError } from '~/lib/api';
import { formatApprox } from '~/lib/format';
import { useCurrentUser } from '~/lib/me-context';
import { statusListToText, textToStatusList, toTestRun } from '~/lib/monitor-form';
import { useChannels, useStartTestRun, useTestRun } from '~/lib/queries';
import { PlayIcon, PlusIcon, TrashIcon } from './icons';
import { TestResultPanel } from './test-result-panel';
import { Button, Field, inputClass, LabeledInput, Notice } from './ui';

export const INTERVALS = [30, 60, 120, 300, 600, 900, 1800, 3600];
const TIMEOUTS = [2000, 5000, 10_000, 15_000, 20_000, 30_000];
export const intervalLabel = (s: number) =>
  s < 60 ? `${s} seconds` : s < 3600 ? `${s / 60} minute${s === 60 ? '' : 's'}` : '1 hour';

type Props = {
  defaultValues: MonitorFormValues;
  /** Masked secret headers of an existing monitor, by name: shown as placeholders, never as values. */
  storedSecrets?: MaskedHeader[];
  submitLabel: string;
  onSubmit: (values: MonitorFormValues) => Promise<unknown>;
};

/**
 * Add and edit (section M9 step 6). Validation is the shared schema the API uses, so the browser and the
 * server can't disagree. Basics are enough to save; everything else has a working default.
 */
export function MonitorForm({ defaultValues, storedSecrets = [], submitLabel, onSubmit }: Props) {
  const me = useCurrentUser();
  const form = useForm<MonitorFormInput, unknown, MonitorFormValues>({
    resolver: zodResolver(MonitorFormSchema),
    defaultValues,
    mode: 'onTouched',
  });
  const { register, control, handleSubmit, formState, setError, getValues, trigger } = form;
  const errors = formState.errors;
  const [serverError, setServerError] = useState<string | null>(null);

  const submit = handleSubmit(async (values) => {
    setServerError(null);
    try {
      await onSubmit(values);
    } catch (e) {
      if (isApiError(e)) {
        for (const [field, messages] of Object.entries(e.fields ?? {})) {
          setError(field as Path<MonitorFormInput>, { message: messages[0] });
        }
        setServerError(e.message);
      } else {
        setServerError('Could not save. Check your connection and try again.');
      }
    }
  });

  // Test now: validate, queue a one-off check, then poll it every 500 ms until it is done.
  const start = useStartTestRun();
  const [run, setRun] = useState<{ id: string; skippedSecrets: string[] } | null>(null);
  const testRun = useTestRun(run?.id ?? null);
  async function testNow() {
    if (!(await trigger())) return;
    const parsed = MonitorFormSchema.safeParse(getValues());
    if (!parsed.success) return;
    const { monitor, skippedSecrets } = toTestRun(parsed.data);
    setRun(null);
    const queued = await start.mutateAsync({ kind: 'monitor', monitor }).catch(() => null);
    if (queued) setRun({ id: queued.id, skippedSecrets });
  }

  return (
    <form onSubmit={submit} noValidate className="space-y-6">
      {serverError && <Notice tone="error">{serverError}</Notice>}

      <Section title="Basics" open>
        <div className="grid gap-4 sm:grid-cols-2">
          <LabeledInput label="Name" placeholder="Shop homepage" error={errors.name?.message} {...register('name')} />
          <LabeledInput
            label="Address to check"
            type="url"
            inputMode="url"
            placeholder="https://shop.example.com/"
            className="num"
            error={errors.url?.message}
            {...register('url')}
          />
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
        </div>
      </Section>

      <RequestSection register={register} control={control} errors={errors} storedSecrets={storedSecrets} />
      <ChecksSection register={register} control={control} errors={errors} />
      <ToleranceSection register={register} control={control} errors={errors} />
      <AlertsSection control={control} />

      <div className="flex flex-wrap items-center gap-3 border-t border-border pt-6">
        <Button type="submit" variant="primary" busy={formState.isSubmitting}>
          {submitLabel}
        </Button>
        <Button onClick={() => void testNow()} busy={start.isPending}>
          <PlayIcon size={14} /> Test now
        </Button>
        {start.isError && (
          <span role="alert" className="text-sm text-down">
            {isApiError(start.error) ? start.error.message : 'Could not start the test.'}
          </span>
        )}
      </div>
      {run && (
        <TestResultPanel
          status={testRun.data?.status ?? 'queued'}
          result={testRun.data?.kind === 'monitor' ? testRun.data.result : null}
          skippedSecrets={run.skippedSecrets}
        />
      )}
    </form>
  );
}

/* ---------- sections ---------- */

type SectionProps = {
  register: UseFormRegister<MonitorFormInput>;
  control: Control<MonitorFormInput, unknown, MonitorFormValues>;
  errors: FieldErrors<MonitorFormInput>;
};

/** A collapsible fieldset that opens itself when it holds an error, so no error is ever hidden. */
export function Section({
  title,
  open = false,
  hasErrors = false,
  children,
}: {
  title: string;
  open?: boolean;
  hasErrors?: boolean;
  children: ReactNode;
}) {
  const [isOpen, setOpen] = useState(open);
  useEffect(() => {
    if (hasErrors) setOpen(true);
  }, [hasErrors]);
  return (
    <details
      open={isOpen}
      onToggle={(e) => setOpen(e.currentTarget.open)}
      className="group rounded-xl border border-border bg-surface"
    >
      <summary className="flex cursor-pointer items-center justify-between px-4 py-3 font-medium sm:px-5">
        {title}
        {hasErrors && <span className="text-xs font-medium text-down">Needs attention</span>}
      </summary>
      <fieldset className="space-y-4 border-t border-border px-4 py-4 sm:px-5">
        <legend className="sr-only">{title}</legend>
        {children}
      </fieldset>
    </details>
  );
}

function RequestSection({
  register,
  control,
  errors,
  storedSecrets,
}: SectionProps & { storedSecrets: MaskedHeader[] }) {
  const headers = useFieldArray({ control, name: 'config.headers' });
  const secrets = useFieldArray({ control, name: 'secretHeaders' });
  const method = useWatch({ control, name: 'config.method' });
  const masked = new Map(storedSecrets.map((h) => [h.name.toLowerCase(), h.value]));
  return (
    <Section
      title="Request"
      hasErrors={Boolean(
        errors.config?.method || errors.config?.headers || errors.config?.body || errors.secretHeaders,
      )}
    >
      <Field label="Method">
        {(id) => (
          <select id={id} className={`${inputClass} sm:w-40`} {...register('config.method')}>
            {HTTP_METHODS.map((m) => (
              <option key={m}>{m}</option>
            ))}
          </select>
        )}
      </Field>

      <div className="space-y-2">
        <p className="text-sm font-medium">Headers</p>
        {headers.fields.map((f, i) => (
          <div key={f.id} className="grid grid-cols-[1fr_1fr_auto] gap-2">
            <input
              aria-label={`Header ${i + 1} name`}
              placeholder="Accept"
              className={`${inputClass} num`}
              {...register(`config.headers.${i}.name`)}
            />
            <input
              aria-label={`Header ${i + 1} value`}
              placeholder="application/json"
              className={`${inputClass} num`}
              {...register(`config.headers.${i}.value`)}
            />
            <Button variant="ghost" aria-label={`Remove header ${i + 1}`} onClick={() => headers.remove(i)}>
              <TrashIcon />
            </Button>
          </div>
        ))}
        <FieldError message={errors.config?.headers?.message ?? firstArrayError(errors.config?.headers)} />
        <Button variant="ghost" onClick={() => headers.append({ name: '', value: '' })}>
          <PlusIcon size={14} /> Add header
        </Button>
      </div>

      <div className="space-y-2">
        <p className="text-sm font-medium">Secret headers</p>
        <p className="text-xs text-muted">
          For API keys and tokens. Stored encrypted and never shown again; leave a value empty to keep the stored one.
        </p>
        {secrets.fields.map((f, i) => (
          <div key={f.id} className="grid grid-cols-[1fr_1fr_auto] gap-2">
            <input
              aria-label={`Secret header ${i + 1} name`}
              placeholder="Authorization"
              className={`${inputClass} num`}
              {...register(`secretHeaders.${i}.name`)}
            />
            <Controller
              control={control}
              name={`secretHeaders.${i}.value`}
              render={({ field }) => {
                const stored = masked.get(f.name.toLowerCase());
                return (
                  <input
                    type="password"
                    autoComplete="off"
                    aria-label={`Secret header ${i + 1} value`}
                    placeholder={stored ? `${stored} (unchanged)` : 'Bearer …'}
                    className={`${inputClass} num`}
                    value={field.value ?? ''}
                    onBlur={field.onBlur}
                    // Empty on a stored header means "keep it" (null); on a new one it is an empty value.
                    onChange={(e) => field.onChange(e.target.value === '' && stored ? null : e.target.value)}
                  />
                );
              }}
            />
            <Button variant="ghost" aria-label={`Remove secret header ${i + 1}`} onClick={() => secrets.remove(i)}>
              <TrashIcon />
            </Button>
          </div>
        ))}
        <FieldError
          message={
            errors.secretHeaders?.message ??
            errors.secretHeaders?.root?.message ??
            firstArrayError(errors.secretHeaders)
          }
        />
        <Button variant="ghost" onClick={() => secrets.append({ name: '', value: '' })}>
          <PlusIcon size={14} /> Add secret header
        </Button>
      </div>

      {method !== 'GET' && method !== 'HEAD' && (
        <Field label="Request body" error={errors.config?.body?.message}>
          {(id, describedBy) => (
            <textarea
              id={id}
              aria-describedby={describedBy}
              rows={4}
              className={`${inputClass} num`}
              {...register('config.body')}
            />
          )}
        </Field>
      )}
    </Section>
  );
}

function ChecksSection({ register, control, errors }: SectionProps) {
  const assertions = useFieldArray({ control, name: 'config.jsonAssertions' });
  const headerRules = useFieldArray({ control, name: 'config.headerAssertions' });
  const followRedirects = useWatch({ control, name: 'config.followRedirects' });
  const c = errors.config;
  return (
    <Section
      title="What counts as up"
      hasErrors={Boolean(
        c?.expectedStatus ||
        c?.keyword ||
        c?.jsonAssertions ||
        c?.headerAssertions ||
        c?.jsonSchema ||
        c?.expectFinalUrl ||
        c?.maxRedirects,
      )}
    >
      <Controller
        control={control}
        name="config.expectedStatus"
        render={({ field }) => (
          <Field
            label="Expected status codes"
            hint="Separate with commas: 200, 2xx or 200-299."
            error={c?.expectedStatus?.message ?? firstArrayError(c?.expectedStatus)}
          >
            {(id, describedBy) => (
              <StatusListInput
                id={id}
                describedBy={describedBy}
                value={field.value ?? []}
                onChange={field.onChange}
                onBlur={field.onBlur}
              />
            )}
          </Field>
        )}
      />

      <KeywordFields control={control} register={register} errors={errors} />

      <div className="space-y-2">
        <p className="text-sm font-medium">JSON rules</p>
        <p className="text-xs text-muted">
          For APIs: the response must be JSON and every rule must hold. Paths look like data.items[0].status.
        </p>
        {assertions.fields.map((f, i) => (
          <div key={f.id} className="grid grid-cols-1 gap-2 sm:grid-cols-[1fr_9rem_1fr_auto]">
            <input
              aria-label={`Rule ${i + 1} path`}
              placeholder="status"
              className={`${inputClass} num`}
              {...register(`config.jsonAssertions.${i}.path`)}
            />
            <select
              aria-label={`Rule ${i + 1} operator`}
              className={inputClass}
              {...register(`config.jsonAssertions.${i}.op`)}
            >
              {JSON_OPS.map((op) => (
                <option key={op} value={op}>
                  {op.replace('_', ' ')}
                </option>
              ))}
            </select>
            <input
              aria-label={`Rule ${i + 1} value`}
              placeholder='"ok", 5, true'
              className={`${inputClass} num`}
              {...register(`config.jsonAssertions.${i}.value`)}
            />
            <Button variant="ghost" aria-label={`Remove rule ${i + 1}`} onClick={() => assertions.remove(i)}>
              <TrashIcon />
            </Button>
          </div>
        ))}
        <FieldError message={firstArrayError(c?.jsonAssertions)} />
        <Button variant="ghost" onClick={() => assertions.append({ path: '', op: 'eq', value: '' })}>
          <PlusIcon size={14} /> Add rule
        </Button>
      </div>

      <div className="space-y-2">
        <p className="text-sm font-medium">Response header rules</p>
        <p className="text-xs text-muted">Header names are matched in any case. "exists" and "absent" need no value.</p>
        {headerRules.fields.map((f, i) => (
          <div key={f.id} className="grid grid-cols-1 gap-2 sm:grid-cols-[1fr_9rem_1fr_auto]">
            <input
              aria-label={`Header rule ${i + 1} name`}
              placeholder="Content-Type"
              className={`${inputClass} num`}
              {...register(`config.headerAssertions.${i}.name`)}
            />
            <select
              aria-label={`Header rule ${i + 1} operator`}
              className={inputClass}
              {...register(`config.headerAssertions.${i}.op`)}
            >
              {HEADER_OPS.map((op) => (
                <option key={op} value={op}>
                  {op === 'not_exists' ? 'absent' : op}
                </option>
              ))}
            </select>
            <input
              aria-label={`Header rule ${i + 1} value`}
              placeholder="application/json"
              className={`${inputClass} num`}
              {...register(`config.headerAssertions.${i}.value`, {
                setValueAs: (v: string | null) => (v === '' ? null : v),
              })}
            />
            <Button variant="ghost" aria-label={`Remove header rule ${i + 1}`} onClick={() => headerRules.remove(i)}>
              <TrashIcon />
            </Button>
          </div>
        ))}
        <FieldError message={firstArrayError(c?.headerAssertions)} />
        <Button variant="ghost" onClick={() => headerRules.append({ name: '', op: 'contains', value: null })}>
          <PlusIcon size={14} /> Add header rule
        </Button>
      </div>

      <Controller
        control={control}
        name="config.jsonSchema"
        render={({ field }) => (
          <JsonSchemaInput
            value={field.value ?? null}
            onChange={field.onChange}
            onBlur={field.onBlur}
            serverError={(c?.jsonSchema as { message?: string } | undefined)?.message}
          />
        )}
      />

      <div className="grid gap-4 sm:grid-cols-2">
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" {...register('config.followRedirects')} /> Follow redirects
        </label>
        {followRedirects !== false && (
          <LabeledInput
            label="At most this many redirects"
            type="number"
            min={0}
            max={10}
            error={c?.maxRedirects?.message}
            {...register('config.maxRedirects', { valueAsNumber: true })}
          />
        )}
      </div>
      <LabeledInput
        label="Must end up at (optional)"
        type="url"
        placeholder="https://shop.example.com/home"
        className="num"
        error={c?.expectFinalUrl?.message}
        {...register('config.expectFinalUrl', { setValueAs: (v: string | null) => (v === '' ? null : v) })}
      />
    </Section>
  );
}

function KeywordFields({ control, register, errors }: SectionProps) {
  return (
    <Controller
      control={control}
      name="config.keyword"
      render={({ field }) =>
        field.value ? (
          <div className="space-y-3 rounded-lg border border-border p-3">
            <div className="grid gap-3 sm:grid-cols-[1fr_12rem]">
              <LabeledInput
                label="Text on the page"
                error={errors.config?.keyword?.text?.message}
                {...register('config.keyword.text')}
              />
              <Field label="Up when the text is">
                {(id) => (
                  <select id={id} className={inputClass} {...register('config.keyword.mode')}>
                    <option value="present">present</option>
                    <option value="absent">absent</option>
                  </select>
                )}
              </Field>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" {...register('config.keyword.caseSensitive')} /> Match upper and lower case
                exactly
              </label>
              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" {...register('config.keyword.regex')} /> Regular expression
              </label>
              <Button variant="ghost" onClick={() => field.onChange(null)}>
                Remove
              </Button>
            </div>
            <p className="text-xs text-muted">
              Regular expressions run on RE2: up to 200 characters, without backreferences or lookarounds.
            </p>
          </div>
        ) : (
          <Button
            variant="ghost"
            onClick={() => field.onChange({ text: '', mode: 'present', caseSensitive: false, regex: false })}
          >
            <PlusIcon size={14} /> Check for text on the page
          </Button>
        )
      }
    />
  );
}

function ToleranceSection({ register, control, errors }: SectionProps) {
  const [intervalSeconds, failureThreshold, retryDelaySeconds, timeoutMs] = useWatch({
    control,
    name: ['intervalSeconds', 'failureThreshold', 'retryDelaySeconds', 'timeoutMs'],
  });
  const settings = { intervalSeconds, failureThreshold, retryDelaySeconds, timeoutMs };
  const valid = Object.values(settings).every((v) => typeof v === 'number' && Number.isFinite(v));
  const seconds = valid ? worstCaseDetectSeconds(settings as Record<keyof typeof settings, number>) : null;
  const nullableNumber = (v: string | number | null) => (v === '' || v === null ? null : Number(v));

  return (
    <Section
      title="Tolerance and timing"
      hasErrors={Boolean(
        errors.failureThreshold ||
        errors.recoveryThreshold ||
        errors.retryDelaySeconds ||
        errors.timeoutMs ||
        errors.slowThresholdMs ||
        errors.apdexTMs,
      )}
    >
      <p role="status" className="rounded-lg bg-accent-soft px-3 py-2 text-sm">
        {seconds === null
          ? 'Fill in the numbers to see how fast you will hear about an outage.'
          : `You'll know within ${formatApprox(seconds)} of an outage.`}
      </p>
      <div className="grid gap-4 sm:grid-cols-2">
        <LabeledInput
          label="Alert me after this many failed checks in a row"
          type="number"
          min={1}
          max={10}
          hint="More means fewer false alarms, but slower alerts."
          error={errors.failureThreshold?.message}
          {...register('failureThreshold', { valueAsNumber: true })}
        />
        <LabeledInput
          label="After a failure, check again after (seconds)"
          type="number"
          min={10}
          max={300}
          error={errors.retryDelaySeconds?.message}
          {...register('retryDelaySeconds', { valueAsNumber: true })}
        />
        <Field label="Count it as failed if there is no answer within" error={errors.timeoutMs?.message}>
          {(id) => (
            <select id={id} className={inputClass} {...register('timeoutMs', { valueAsNumber: true })}>
              {TIMEOUTS.map((ms) => (
                <option key={ms} value={ms}>
                  {ms / 1000} seconds
                </option>
              ))}
            </select>
          )}
        </Field>
        <LabeledInput
          label="Call it recovered after this many good checks in a row"
          type="number"
          min={1}
          max={10}
          error={errors.recoveryThreshold?.message}
          {...register('recoveryThreshold', { valueAsNumber: true })}
        />
        <Field label="Remind me while it stays down">
          {(id) => (
            <select id={id} className={inputClass} {...register('reminderMinutes', { setValueAs: nullableNumber })}>
              <option value="">Never</option>
              <option value={30}>Every 30 minutes</option>
              <option value={60}>Every hour</option>
              <option value={360}>Every 6 hours</option>
              <option value={1440}>Every day</option>
            </select>
          )}
        </Field>
        <Field label="Warn before the certificate expires">
          {(id) => (
            <select id={id} className={inputClass} {...register('sslWarnDays', { valueAsNumber: true })}>
              <option value={0}>Don't warn</option>
              <option value={7}>7 days before</option>
              <option value={14}>14 days before</option>
              <option value={30}>30 days before</option>
            </select>
          )}
        </Field>
        <LabeledInput
          label="Call a response slow above (ms, optional)"
          type="number"
          min={50}
          placeholder="Off"
          error={errors.slowThresholdMs?.message}
          {...register('slowThresholdMs', { setValueAs: nullableNumber })}
        />
        <LabeledInput
          label="A satisfying response takes at most (ms)"
          type="number"
          min={50}
          hint="Apdex T: responses up to this count as satisfied, up to four times it as tolerable."
          error={errors.apdexTMs?.message}
          {...register('apdexTMs', { valueAsNumber: true })}
        />
      </div>
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" {...register('slowAlerts')} /> Alert me when responses stay slow
      </label>
    </Section>
  );
}

function AlertsSection({ control }: { control: SectionProps['control'] }) {
  return (
    <Section title="Alerts">
      <Controller
        control={control}
        name="channelIds"
        render={({ field }) => <ChannelPicker value={field.value ?? []} onChange={field.onChange} />}
      />
    </Section>
  );
}

/** Which verified channels get this monitor's alerts. None ticked means the account email. */
export function ChannelPicker({ value, onChange }: { value: string[]; onChange: (ids: string[]) => void }) {
  const channels = useChannels();
  const usable = channels.data?.filter((c) => c.verifiedAt !== null && c.enabled) ?? [];
  const selected = new Set(value);
  return (
    <div className="space-y-2">
      <p className="text-sm text-muted">Send alerts for this monitor to:</p>
      {channels.isPending && <p className="text-sm text-muted">Loading channels…</p>}
      <ul className="space-y-1.5">
        {usable.map((c) => (
          <li key={c.id}>
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={selected.has(c.id)}
                onChange={(e) => {
                  const next = new Set(selected);
                  if (e.target.checked) next.add(c.id);
                  else next.delete(c.id);
                  onChange([...next]);
                }}
              />
              {c.label} <span className="num text-xs text-muted">{c.display}</span>
            </label>
          </li>
        ))}
      </ul>
      <p className="text-xs text-muted">
        Leave all unticked to use your account email. Only verified channels are listed.{' '}
        <Link to="/channels" className="text-accent underline underline-offset-2">
          Add a channel
        </Link>
      </p>
    </div>
  );
}

/* ---------- small pieces ---------- */

/** One line of text for a list of status codes; the list is what the form holds. */
function StatusListInput({
  id,
  describedBy,
  value,
  onChange,
  onBlur,
}: {
  id: string;
  describedBy: string | undefined;
  value: string[];
  onChange: (v: string[]) => void;
  onBlur: () => void;
}) {
  const [text, setText] = useState(() => statusListToText(value));
  return (
    <input
      id={id}
      aria-describedby={describedBy}
      className={`${inputClass} num sm:w-72`}
      value={text}
      onChange={(e) => {
        setText(e.target.value);
        onChange(textToStatusList(e.target.value));
      }}
      onBlur={onBlur}
    />
  );
}

/** The JSON Schema as text; it reaches the form only once it parses, and the server compiles it on save. */
function JsonSchemaInput({
  value,
  onChange,
  onBlur,
  serverError,
}: {
  value: Record<string, unknown> | null;
  onChange: (v: Record<string, unknown> | null) => void;
  onBlur: () => void;
  serverError: string | undefined;
}) {
  const [text, setText] = useState(() => (value ? JSON.stringify(value, null, 2) : ''));
  const [parseError, setParseError] = useState<string | null>(null);
  return (
    <Field
      label="JSON Schema (optional)"
      hint="The response must match it (JSON Schema draft-07). Remote $ref is never fetched."
      error={parseError ?? serverError}
    >
      {(id, describedBy) => (
        <textarea
          id={id}
          aria-describedby={describedBy}
          rows={5}
          className={`${inputClass} num`}
          placeholder='{ "type": "object", "required": ["status"] }'
          value={text}
          onBlur={onBlur}
          onChange={(e) => {
            setText(e.target.value);
            if (e.target.value.trim() === '') {
              setParseError(null);
              onChange(null);
              return;
            }
            try {
              const parsed: unknown = JSON.parse(e.target.value);
              if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
                setParseError('A schema is a JSON object: { ... }');
                onChange(e.target.value as never); // not an object: the schema check fails, so the form can't save
                return;
              }
              setParseError(null);
              onChange(parsed as Record<string, unknown>);
            } catch {
              setParseError('Not valid JSON yet');
              // The text itself, not the last good schema: the form's schema check refuses it, so saving can't
              // quietly keep an older schema than the one on screen.
              onChange(e.target.value as never);
            }
          }}
        />
      )}
    </Field>
  );
}

export function FieldError({ message }: { message: string | undefined }) {
  if (!message) return null;
  return (
    <p role="alert" className="text-xs font-medium text-down">
      {message}
    </p>
  );
}

/** The first message inside an array field's errors (row-level errors are nested by index). */
function firstArrayError(errors: unknown): string | undefined {
  if (!errors || typeof errors !== 'object') return undefined;
  for (const value of Object.values(errors)) {
    if (value && typeof value === 'object') {
      if ('message' in value && typeof value.message === 'string') return value.message;
      const nested = firstArrayError(value);
      if (nested) return nested;
    }
  }
  return undefined;
}
