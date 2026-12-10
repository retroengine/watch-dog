import { useState } from 'react';
import { useSearchParams } from 'react-router';
import { AdminPage, cell, Table } from '~/components/admin';
import { Button, EmptyState, ErrorState, LabeledInput, Loading } from '~/components/ui';
import { formatDateTime } from '~/lib/format';
import { useTimeZone } from '~/lib/me-context';
import { useAudit } from '~/lib/queries';

export function meta() {
  return [{ title: 'Admin: audit log · Watchdog' }];
}

// Framework-required default export (section M11: every admin write leaves an audit row).
export default function AdminAudit() {
  const timeZone = useTimeZone();
  const [params, setParams] = useSearchParams();
  const actor = params.get('actor') ?? '';
  const [text, setText] = useState(actor);
  const [before, setBefore] = useState<number | null>(null);
  const audit = useAudit(actor, before);
  return (
    <AdminPage title="Audit log">
      <form
        className="flex max-w-xl items-end gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          setBefore(null);
          setParams(text.trim() ? { actor: text.trim() } : {});
        }}
      >
        <div className="flex-1">
          <LabeledInput
            label="Actor user id (empty: everyone)"
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
        </div>
        <Button type="submit">Filter</Button>
      </form>
      {audit.isPending ? (
        <Loading label="Loading audit log" />
      ) : audit.isError ? (
        <ErrorState error={audit.error} retry={() => void audit.refetch()} />
      ) : audit.data.items.length === 0 ? (
        <EmptyState title="No entries" />
      ) : (
        <>
          <Table head={['When', 'Actor', 'Action', 'Target', 'Details']}>
            {audit.data.items.map((e) => (
              <tr key={e.id}>
                <td className={cell}>{formatDateTime(e.createdAt, timeZone)}</td>
                <td className={`${cell} break-all`}>{e.actorEmail ?? e.actorId ?? 'system'}</td>
                <td className={`${cell} num`}>{e.action}</td>
                <td className={`${cell} num break-all`}>
                  {e.targetType} {e.targetId}
                </td>
                <td className={`${cell} num break-all text-xs`}>{JSON.stringify(e.details)}</td>
              </tr>
            ))}
          </Table>
          <div className="flex gap-2">
            {before !== null && <Button onClick={() => setBefore(null)}>Newest</Button>}
            {audit.data.nextCursor && (
              <Button onClick={() => setBefore(Number(audit.data.nextCursor))}>Older entries</Button>
            )}
          </div>
        </>
      )}
    </AdminPage>
  );
}
