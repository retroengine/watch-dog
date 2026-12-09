import { zodResolver } from '@hookform/resolvers/zod';
import { StatusPageSlug, type StatusPageDto } from '@watchdog/shared';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { Link, useNavigate } from 'react-router';
import { z } from 'zod';
import { GlobeIcon, PlusIcon } from '~/components/icons';
import {
  Button,
  Card,
  EmptyState,
  ErrorState,
  LabeledInput,
  Loading,
  Notice,
  PageHeader,
  QuotaMeter,
} from '~/components/ui';
import { isApiError } from '~/lib/api';
import { useCurrentUser } from '~/lib/me-context';
import { useCreateStatusPage, useStatusPages } from '~/lib/queries';

export function meta() {
  return [{ title: 'Status pages · Watchdog' }];
}

// Framework-required default export (section M10 step 4).
export default function StatusPages() {
  const me = useCurrentUser();
  const pages = useStatusPages();
  const [adding, setAdding] = useState(false);
  const { used, allowed } = me.usage.statusPages;
  const full = used >= allowed;
  return (
    <>
      <PageHeader
        title="Status pages"
        actions={
          !adding &&
          !full && (
            <Button variant="primary" onClick={() => setAdding(true)}>
              <PlusIcon /> New status page
            </Button>
          )
        }
      >
        <p className="max-w-2xl text-sm text-muted">
          A public page showing the monitors you pick, under names you choose. Addresses, error messages and settings
          are never shown.
        </p>
      </PageHeader>
      <div className="mb-6 max-w-sm">
        <QuotaMeter used={used} allowed={allowed} noun="status pages" />
      </div>
      {adding && <NewPage onCancel={() => setAdding(false)} />}
      {pages.isPending ? (
        <Loading label="Loading status pages" rows={1} />
      ) : pages.isError ? (
        <ErrorState error={pages.error} retry={() => void pages.refetch()} />
      ) : pages.data.length === 0 ? (
        !adding && (
          <EmptyState
            title="No status pages yet"
            action={
              <Button variant="primary" onClick={() => setAdding(true)}>
                Create one
              </Button>
            }
          >
            Give your customers one place to check whether something is wrong.
          </EmptyState>
        )
      ) : (
        <ul className="space-y-3">
          {pages.data.map((p) => (
            <PageItem key={p.id} page={p} />
          ))}
        </ul>
      )}
    </>
  );
}

function PageItem({ page: p }: { page: StatusPageDto }) {
  return (
    <li>
      <Card className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <p className="flex items-center gap-2 font-medium">
            <GlobeIcon className="text-muted" />
            <Link to={`/status-pages/${p.id}`} className="hover:underline">
              {p.title}
            </Link>
          </p>
          <p className="num text-sm text-muted">/status/{p.slug}</p>
          <p className="mt-1 text-xs text-muted">
            {p.published ? 'Published' : 'Draft, not public yet'} · {p.components.length}{' '}
            {p.components.length === 1 ? 'component' : 'components'}
          </p>
        </div>
        <div className="flex gap-2">
          {p.published && (
            <a
              href={`/status/${p.slug}`}
              target="_blank"
              rel="noreferrer"
              className="text-sm font-medium text-accent underline underline-offset-4"
            >
              View public page
            </a>
          )}
          <Link to={`/status-pages/${p.id}`} className="text-sm font-medium underline underline-offset-4">
            Edit
          </Link>
        </div>
      </Card>
    </li>
  );
}

const NewPageForm = z.object({ title: z.string().trim().min(1, 'Give it a title').max(80), slug: StatusPageSlug });

function NewPage({ onCancel }: { onCancel: () => void }) {
  const navigate = useNavigate();
  const me = useCurrentUser();
  const create = useCreateStatusPage();
  const { register, handleSubmit, formState, setError } = useForm<z.infer<typeof NewPageForm>>({
    resolver: zodResolver(NewPageForm),
    defaultValues: { title: '', slug: '' },
  });
  const { errors } = formState;
  const onSubmit = handleSubmit((v) =>
    create.mutate(
      { ...v, description: null, timezone: me.timezone, published: false, components: [] },
      {
        onSuccess: (page) => void navigate(`/status-pages/${page.id}`),
        onError: (e) => {
          const message = isApiError(e) ? e.fields?.slug?.[0] : undefined;
          if (message) setError('slug', { message });
        },
      },
    ),
  );
  return (
    <Card className="mb-6">
      <form onSubmit={onSubmit} noValidate className="space-y-4">
        <h2 className="font-medium">New status page</h2>
        {create.isError && !(isApiError(create.error) && create.error.fields?.slug) && (
          <Notice tone="error">{create.error.message}</Notice>
        )}
        <div className="grid gap-4 sm:grid-cols-2">
          <LabeledInput label="Title" placeholder="Acme status" error={errors.title?.message} {...register('title')} />
          <LabeledInput
            label="Address"
            placeholder="acme"
            hint="3 to 40 lowercase letters, digits and dashes: /status/acme"
            autoCapitalize="none"
            spellCheck={false}
            error={errors.slug?.message}
            {...register('slug')}
          />
        </div>
        <p className="text-sm text-muted">It starts as a draft; you choose what it shows before publishing.</p>
        <div className="flex gap-2">
          <Button type="submit" variant="primary" busy={create.isPending}>
            Create
          </Button>
          <Button variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
        </div>
      </form>
    </Card>
  );
}
