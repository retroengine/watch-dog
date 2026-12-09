import { zodResolver } from '@hookform/resolvers/zod';
import { useQueryClient } from '@tanstack/react-query';
import { CreateChannel, type ChannelDto, type CreateChannelInput, type TelegramLinkDto } from '@watchdog/shared';
import { useEffect, useState } from 'react';
import { useForm, useWatch } from 'react-hook-form';
import { CheckIcon, DownIcon, PendingIcon, PlusIcon, TrashIcon } from '~/components/icons';
import { Button, Card, EmptyState, ErrorState, Field, inputClass, LabeledInput, Loading, Notice, PageHeader } from '~/components/ui';
import { isApiError, queryKeys } from '~/lib/api';
import { formatDateTime } from '~/lib/format';
import { useTimeZone } from '~/lib/me-context';
import {
  useChannels,
  useCreateChannel,
  useDeleteChannel,
  useStartTestRun,
  useTelegramLink,
  useTestRun,
  useUpdateChannel,
} from '~/lib/queries';

export function meta() {
  return [{ title: 'Alert channels · Watchdog' }];
}

const TYPE_LABEL: Record<string, string> = {
  email: 'Email',
  telegram: 'Telegram',
  discord: 'Discord',
  slack: 'Slack',
  webhook: 'Webhook',
  push: 'Browser push',
};

// Framework-required default export (section M9 step 9).
export default function Channels() {
  const channels = useChannels();
  const [adding, setAdding] = useState(false);
  return (
    <>
      <PageHeader
        title="Alert channels"
        actions={
          !adding && (
            <Button variant="primary" onClick={() => setAdding(true)}>
              <PlusIcon /> Add channel
            </Button>
          )
        }
      >
        <p className="text-sm text-muted">Where alerts go. Each monitor chooses its channels on its edit page.</p>
      </PageHeader>
      {adding && <AddChannel onDone={() => setAdding(false)} />}
      {channels.isPending ? (
        <Loading label="Loading channels" rows={3} />
      ) : channels.isError ? (
        <ErrorState error={channels.error} retry={() => void channels.refetch()} />
      ) : channels.data.length === 0 ? (
        <EmptyState title="No channels">Add one so alerts have somewhere to go.</EmptyState>
      ) : (
        <ul className="space-y-3">
          {channels.data.map((c) => (
            <ChannelItem key={c.id} channel={c} />
          ))}
        </ul>
      )}
    </>
  );
}

function ChannelItem({ channel: c }: { channel: ChannelDto }) {
  const timeZone = useTimeZone();
  const update = useUpdateChannel();
  const remove = useDeleteChannel();
  const start = useStartTestRun();
  const [runId, setRunId] = useState<string | null>(null);
  const run = useTestRun(runId);
  const [confirming, setConfirming] = useState(false);
  const verified = c.verifiedAt !== null;
  const result = run.data?.kind === 'channel' ? run.data.result : null;

  return (
    <li>
      <Card>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="font-medium">
              {c.label} <span className="ml-1 text-xs font-normal text-muted">{TYPE_LABEL[c.type] ?? c.type}</span>
            </p>
            <p className="num truncate text-sm text-muted">{c.display}</p>
            <p className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-xs">
              {!verified ? (
                <span className="inline-flex items-center gap-1 text-warn">
                  <PendingIcon size={14} /> Waiting for verification: open the link we sent
                </span>
              ) : c.health === 'broken' ? (
                <span className="inline-flex items-center gap-1 text-down">
                  <DownIcon size={14} /> Not delivering ({c.consecutiveFailures} failures in a row)
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 text-up">
                  <CheckIcon size={14} /> Working
                </span>
              )}
              {!c.enabled && <span className="text-muted">Disabled</span>}
            </p>
            {c.lastError && <p className="mt-1 text-xs text-down">Last error: {c.lastError}</p>}
          </div>
          <div className="flex flex-wrap gap-2">
            <Button
              busy={start.isPending || (runId !== null && !result && run.data?.status !== 'error')}
              onClick={() => {
                setRunId(null);
                start.mutate({ kind: 'channel', channelId: c.id }, { onSuccess: (r) => setRunId(r.id) });
              }}
            >
              Send test
            </Button>
            <Button busy={update.isPending} onClick={() => update.mutate({ id: c.id, patch: { enabled: !c.enabled } })}>
              {c.enabled ? 'Disable' : 'Enable'}
            </Button>
            <Button variant="danger" aria-label={`Delete ${c.label}`} onClick={() => setConfirming(true)}>
              <TrashIcon />
            </Button>
          </div>
        </div>
        {start.isError && (
          <div className="mt-3">
            <Notice tone="error">{isApiError(start.error) ? start.error.message : 'Could not send the test.'}</Notice>
          </div>
        )}
        {result && (
          <div className="mt-3">
            <Notice tone={result.ok ? 'ok' : 'error'}>
              {result.ok ? 'Test message sent. Check that it arrived.' : `The provider refused it: ${result.message ?? 'no reason given'}`}
            </Notice>
          </div>
        )}
        {run.data?.status === 'error' && (
          <div className="mt-3">
            <Notice tone="error">The test could not run. Try again in a moment.</Notice>
          </div>
        )}
        {confirming && (
          <div role="alertdialog" aria-label={`Delete ${c.label}?`} className="mt-3 rounded-lg border border-down/40 bg-down-soft p-3 text-sm">
            <p>Delete “{c.label}”? Monitors using it stop alerting there.</p>
            <div className="mt-2 flex gap-2">
              <Button variant="danger" autoFocus busy={remove.isPending} onClick={() => remove.mutate(c.id)}>
                Delete channel
              </Button>
              <Button variant="ghost" onClick={() => setConfirming(false)}>
                Keep it
              </Button>
            </div>
          </div>
        )}
        <p className="mt-3 text-xs text-muted">Added {formatDateTime(c.createdAt, timeZone)}</p>
      </Card>
    </li>
  );
}

type AddType = CreateChannelInput['type'] | 'telegram';

function AddChannel({ onDone }: { onDone: () => void }) {
  const [type, setType] = useState<AddType>('email');
  return (
    <Card className="mb-6">
      <h2 className="font-medium">Add a channel</h2>
      <div role="radiogroup" aria-label="Channel type" className="mt-3 flex flex-wrap gap-2">
        {(['email', 'telegram', 'discord', 'slack', 'webhook'] as const).map((t) => (
          <button
            key={t}
            type="button"
            role="radio"
            aria-checked={type === t}
            onClick={() => setType(t)}
            className={`rounded-lg border px-3 py-1.5 text-sm ${type === t ? 'border-accent bg-accent-soft font-medium' : 'border-border text-muted hover:text-text'}`}
          >
            {TYPE_LABEL[t]}
          </button>
        ))}
      </div>
      <div className="mt-4">
        {type === 'telegram' ? <TelegramLink onDone={onDone} /> : <ChannelForm key={type} type={type} onDone={onDone} />}
      </div>
    </Card>
  );
}

const HINTS = {
  discord: 'In Discord: Server settings → Integrations → Webhooks → New webhook → Copy webhook URL.',
  slack: 'In Slack: create an app with Incoming Webhooks, add one to a channel, and copy its URL.',
  webhook: 'We POST JSON to this address, signed with a secret shown once after you save.',
  email: 'We send a verification link first; alerts start once it is opened.',
} as const;

function ChannelForm({ type, onDone }: { type: CreateChannelInput['type']; onDone: () => void }) {
  const create = useCreateChannel();
  const [secret, setSecret] = useState<string | null>(null);
  const { register, handleSubmit, formState, control, setError } = useForm<CreateChannelInput>({
    resolver: zodResolver(CreateChannel),
    defaultValues: { type, label: TYPE_LABEL[type] } as CreateChannelInput,
    shouldUnregister: true,
  });
  const current = useWatch({ control, name: 'type' });
  const errors = formState.errors as Partial<Record<'label' | 'address' | 'webhookUrl' | 'url', { message?: string }>>;

  const onSubmit = handleSubmit(async (values) => {
    try {
      const created = await create.mutateAsync(values);
      if (created.secret) setSecret(created.secret);
      else onDone();
    } catch (e) {
      if (isApiError(e)) setError('root', { message: e.message });
    }
  });

  if (secret) {
    return (
      <div className="space-y-3">
        <Notice tone="warn">
          Copy this signing secret now; it is not shown again. Use it to check the <code>X-Watchdog-Signature</code> header.
        </Notice>
        <pre className="num overflow-x-auto rounded-lg bg-surface-2 p-3 text-sm select-all">{secret}</pre>
        <Button onClick={onDone}>Done</Button>
      </div>
    );
  }

  return (
    <form onSubmit={onSubmit} noValidate className="space-y-4">
      <input type="hidden" {...register('type')} />
      {formState.errors.root && <Notice tone="error">{formState.errors.root.message}</Notice>}
      <p className="text-sm text-muted">{HINTS[type]}</p>
      <div className="grid gap-4 sm:grid-cols-2">
        <LabeledInput label="Name" error={errors.label?.message} {...register('label')} />
        {current === 'email' && (
          <LabeledInput label="Email address" type="email" error={errors.address?.message} {...register('address')} />
        )}
        {(current === 'discord' || current === 'slack') && (
          <LabeledInput label="Webhook URL" type="url" className="num" error={errors.webhookUrl?.message} {...register('webhookUrl')} />
        )}
        {current === 'webhook' && (
          <LabeledInput label="Your endpoint" type="url" className="num" error={errors.url?.message} {...register('url')} />
        )}
      </div>
      <div className="flex gap-2">
        <Button type="submit" variant="primary" busy={formState.isSubmitting}>
          Add channel
        </Button>
        <Button variant="ghost" onClick={onDone}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

/**
 * Telegram links through the bot (section M7 step 5): we make a one-time code, the user presses Start in
 * Telegram, and the channel appears. The list polls while we wait.
 */
function TelegramLink({ onDone }: { onDone: () => void }) {
  const link = useTelegramLink();
  const qc = useQueryClient();
  const channels = useChannels();
  const [startedWith, setStartedWith] = useState<{ link: TelegramLinkDto; count: number } | null>(null);
  const [label, setLabel] = useState('Telegram');

  // While waiting for the user to press Start, refetch the channel list every few seconds.
  useEffect(() => {
    if (!startedWith) return;
    const timer = setInterval(() => void qc.invalidateQueries({ queryKey: queryKeys.channels }), 3000);
    return () => clearInterval(timer);
  }, [startedWith, qc]);
  const telegramCount = channels.data?.filter((c) => c.type === 'telegram').length ?? 0;
  const linked = startedWith !== null && telegramCount > startedWith.count;

  if (linked) {
    return (
      <div className="space-y-3">
        <Notice tone="ok">Telegram is connected. Send a test to check it.</Notice>
        <Button onClick={onDone}>Done</Button>
      </div>
    );
  }
  if (startedWith) {
    return (
      <div className="space-y-3 text-sm">
        <p>
          Open this link and press <strong>Start</strong> in Telegram. This page updates by itself.
        </p>
        <a href={startedWith.link.url} target="_blank" rel="noreferrer noopener" className="num block break-all font-medium text-accent underline">
          {startedWith.link.url}
        </a>
        <p className="text-xs text-muted">
          Or send <code className="num">/start {startedWith.link.code}</code> to the bot. The code works until{' '}
          {new Date(startedWith.link.expiresAt).toLocaleTimeString()}.
        </p>
        <p role="status" className="inline-flex items-center gap-1.5 text-muted">
          <PendingIcon className="animate-spin" /> Waiting for Telegram…
        </p>
      </div>
    );
  }
  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        link.mutate(label, { onSuccess: (l) => setStartedWith({ link: l, count: telegramCount }) });
      }}
    >
      <p className="text-sm text-muted">Alerts arrive as messages from our bot, in a chat or a group.</p>
      <Field label="Name">
        {(id) => <input id={id} className={`${inputClass} sm:w-72`} value={label} onChange={(e) => setLabel(e.target.value)} />}
      </Field>
      {link.isError && <Notice tone="error">{isApiError(link.error) ? link.error.message : 'Could not create a link.'}</Notice>}
      <div className="flex gap-2">
        <Button type="submit" variant="primary" busy={link.isPending}>
          Get a Telegram link
        </Button>
        <Button variant="ghost" onClick={onDone}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
