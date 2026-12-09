import { zodResolver } from '@hookform/resolvers/zod';
import { StatusPageComponentInput, StatusPageSlug, type MonitorDto, type StatusPageDto } from '@watchdog/shared';
import { useMemo, useState } from 'react';
import { useFieldArray, useForm } from 'react-hook-form';
import { Link, useNavigate, useParams } from 'react-router';
import { z } from 'zod';
import { ArrowDownIcon, ArrowLeftIcon, ArrowUpIcon, TrashIcon } from '~/components/icons';
import {
  Button,
  Card,
  ErrorState,
  Field,
  inputClass,
  LabeledInput,
  Loading,
  Notice,
  PageHeader,
} from '~/components/ui';
import { isApiError } from '~/lib/api';
import { useDeleteStatusPage, useMonitors, useStatusPage, useUpdateStatusPage } from '~/lib/queries';
import { zoneList } from '~/lib/time-zones';

export function meta() {
  return [{ title: 'Edit status page · Watchdog' }];
}

const PageForm = z.object({
  title: z.string().trim().min(1, 'Give it a title').max(80),
  slug: StatusPageSlug,
  description: z.string().trim().max(500),
  timezone: z.string().min(1),
  published: z.boolean(),
  components: z.array(StatusPageComponentInput).max(50),
});
type PageForm = z.infer<typeof PageForm>;

// Framework-required default export (section M10 step 4).
export default function StatusPageEdit() {
  const { id = '' } = useParams();
  const page = useStatusPage(id);
  const monitors = useMonitors();
  if (page.isPending || monitors.isPending) return <Loading label="Loading the status page" rows={4} />;
  if (page.isError) return <ErrorState error={page.error} retry={() => void page.refetch()} />;
  if (monitors.isError) return <ErrorState error={monitors.error} retry={() => void monitors.refetch()} />;
  return <Editor page={page.data} monitors={monitors.data} />;
}

function Editor({ page, monitors }: { page: StatusPageDto; monitors: MonitorDto[] }) {
  const navigate = useNavigate();
  const update = useUpdateStatusPage(page.id);
  const remove = useDeleteStatusPage(page.id);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const zones = useMemo(() => zoneList(page.timezone), [page.timezone]);
  const nameOf = useMemo(() => new Map(monitors.map((m) => [m.id, m.name])), [monitors]);

  const { register, handleSubmit, formState, control, reset, setError, watch } = useForm<PageForm>({
    resolver: zodResolver(PageForm),
    defaultValues: toForm(page),
  });
  const { fields, append, remove: removeAt, move } = useFieldArray({ control, name: 'components', keyName: 'key' });
  const { errors, isDirty } = formState;
  const chosen = new Set(watch('components').map((c) => c.monitorId));
  const available = monitors.filter((m) => !chosen.has(m.id));
  const [adding, setAdding] = useState('');

  const onSubmit = handleSubmit((v) =>
    update.mutate(v, {
      onSuccess: (saved) => reset(toForm(saved)),
      onError: (e) => {
        const message = isApiError(e) ? e.fields?.slug?.[0] : undefined;
        if (message) setError('slug', { message });
      },
    }),
  );

  return (
    <>
      <Link to="/status-pages" className="mb-4 inline-flex items-center gap-1 text-sm text-muted hover:text-text">
        <ArrowLeftIcon /> Status pages
      </Link>
      <PageHeader
        title={page.title}
        actions={
          page.published && (
            <a
              href={`/status/${page.slug}`}
              target="_blank"
              rel="noreferrer"
              className="text-sm font-medium text-accent underline underline-offset-4"
            >
              View public page
            </a>
          )
        }
      >
        <p className="text-sm text-muted">
          {page.published ? 'Published' : 'Draft'} · <span className="num">/status/{page.slug}</span>
        </p>
      </PageHeader>

      <form onSubmit={onSubmit} noValidate className="space-y-6">
        {update.isSuccess && !isDirty && <Notice tone="ok">Saved. The public page shows the change at once.</Notice>}
        {update.isError && !(isApiError(update.error) && update.error.fields?.slug) && (
          <Notice tone="error">{update.error.message}</Notice>
        )}

        <Card className="space-y-4">
          <h2 className="font-medium">Page</h2>
          <div className="grid gap-4 sm:grid-cols-2">
            <LabeledInput label="Title" error={errors.title?.message} {...register('title')} />
            <LabeledInput
              label="Address"
              hint="/status/your-address"
              autoCapitalize="none"
              spellCheck={false}
              error={errors.slug?.message}
              {...register('slug')}
            />
          </div>
          <Field label="Description (optional)" error={errors.description?.message} hint="Shown under the title.">
            {(fid, describedBy) => (
              <textarea
                id={fid}
                rows={2}
                aria-describedby={describedBy}
                className={inputClass}
                {...register('description')}
              />
            )}
          </Field>
          <Field label="Time zone" hint="Daily bars and times on the public page use it.">
            {(fid, describedBy) => (
              <select id={fid} aria-describedby={describedBy} className={inputClass} {...register('timezone')}>
                {zones.map((z) => (
                  <option key={z} value={z}>
                    {z}
                  </option>
                ))}
              </select>
            )}
          </Field>
          <label className="flex items-start gap-3 text-sm">
            <input type="checkbox" className="mt-0.5 h-4 w-4 accent-[var(--accent)]" {...register('published')} />
            <span>
              <span className="font-medium">Published</span>
              <span className="block text-muted">
                Anyone with the address can see it. Unpublish to take it down at once.
              </span>
            </span>
          </label>
        </Card>

        <Card className="space-y-4">
          <div>
            <h2 className="font-medium">Components</h2>
            <p className="text-sm text-muted">
              The public name is all visitors see of a monitor, with its status and uptime. Never its address.
            </p>
          </div>
          {fields.length === 0 ? (
            <p className="text-sm text-muted">No components yet. Add a monitor below.</p>
          ) : (
            <ol className="space-y-2">
              {fields.map((f, i) => (
                <li key={f.key} className="flex flex-wrap items-end gap-2 rounded-lg border border-border p-3">
                  <div className="min-w-48 flex-1">
                    <LabeledInput
                      label={`Public name for “${nameOf.get(f.monitorId) ?? 'deleted monitor'}”`}
                      error={errors.components?.[i]?.displayName?.message}
                      {...register(`components.${i}.displayName`)}
                    />
                  </div>
                  <div className="flex gap-1">
                    <Button variant="ghost" disabled={i === 0} onClick={() => move(i, i - 1)} aria-label="Move up">
                      <ArrowUpIcon />
                    </Button>
                    <Button
                      variant="ghost"
                      disabled={i === fields.length - 1}
                      onClick={() => move(i, i + 1)}
                      aria-label="Move down"
                    >
                      <ArrowDownIcon />
                    </Button>
                    <Button variant="ghost" onClick={() => removeAt(i)} aria-label="Remove from page">
                      <TrashIcon />
                    </Button>
                  </div>
                </li>
              ))}
            </ol>
          )}
          {available.length > 0 && (
            <div className="flex flex-wrap items-end gap-2">
              <Field label="Add a monitor">
                {(fid) => (
                  <select id={fid} className={inputClass} value={adding} onChange={(e) => setAdding(e.target.value)}>
                    <option value="">Choose a monitor</option>
                    {available.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.name}
                      </option>
                    ))}
                  </select>
                )}
              </Field>
              <Button
                disabled={!adding}
                onClick={() => {
                  append({ monitorId: adding, displayName: nameOf.get(adding) ?? '' });
                  setAdding('');
                }}
              >
                Add
              </Button>
            </div>
          )}
        </Card>

        <div className="flex flex-wrap items-center justify-between gap-3">
          <Button type="submit" variant="primary" busy={update.isPending} disabled={!isDirty}>
            Save changes
          </Button>
          {confirmDelete ? (
            <div className="flex items-center gap-2">
              <span className="text-sm text-muted">Delete this page for everyone?</span>
              <Button
                variant="danger"
                busy={remove.isPending}
                onClick={() => remove.mutate(undefined, { onSuccess: () => void navigate('/status-pages') })}
              >
                Delete page
              </Button>
              <Button variant="ghost" onClick={() => setConfirmDelete(false)}>
                Keep
              </Button>
            </div>
          ) : (
            <Button variant="danger" onClick={() => setConfirmDelete(true)}>
              Delete page
            </Button>
          )}
        </div>
      </form>
    </>
  );
}

function toForm(p: StatusPageDto): PageForm {
  return {
    title: p.title,
    slug: p.slug,
    description: p.description ?? '',
    timezone: p.timezone,
    published: p.published,
    components: p.components.map((c) => ({ monitorId: c.monitorId, displayName: c.displayName })),
  };
}
