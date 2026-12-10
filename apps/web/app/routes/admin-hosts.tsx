import { useState } from 'react';
import { AdminPage, cell, Table } from '~/components/admin';
import { Button, Card, EmptyState, ErrorState, LabeledInput, Loading, Notice } from '~/components/ui';
import { formatDateTime } from '~/lib/format';
import { useTimeZone } from '~/lib/me-context';
import { useBlockedHosts, useBlockHost, useTopTargets, useUnblockHost } from '~/lib/queries';

export function meta() {
  return [{ title: 'Admin: hosts and targets · Watchdog' }];
}

// Framework-required default export (section M11 step 1: blocked hosts and top targets).
export default function AdminHosts() {
  const [host, setHost] = useState('');
  return (
    <AdminPage title="Hosts and targets">
      <BlockForm host={host} setHost={setHost} />
      <BlockedList />
      <TopTargets onBlock={setHost} />
    </AdminPage>
  );
}

function BlockForm({ host, setHost }: { host: string; setHost: (h: string) => void }) {
  const block = useBlockHost();
  const [reason, setReason] = useState('');
  return (
    <Card className="space-y-3">
      <h2 className="font-medium">Block a host</h2>
      <p className="text-sm text-muted">
        Suspends every monitor on the host and its subdomains, and refuses new monitors, tests and webhooks there.
      </p>
      {block.isError && <ErrorState error={block.error} />}
      {block.isSuccess && (
        <Notice tone="ok">
          Blocked {block.data.host}; {block.data.suspended} monitors suspended.
        </Notice>
      )}
      <form
        className="grid gap-3 sm:grid-cols-[1fr_1fr_auto] sm:items-end"
        onSubmit={(e) => {
          e.preventDefault();
          block.mutate(
            { host: host.trim(), reason: reason.trim() },
            {
              onSuccess: () => {
                setHost('');
                setReason('');
              },
            },
          );
        }}
      >
        <LabeledInput label="Host" placeholder="example.com" value={host} onChange={(e) => setHost(e.target.value)} />
        <LabeledInput label="Reason" value={reason} onChange={(e) => setReason(e.target.value)} />
        <Button type="submit" variant="danger" busy={block.isPending} disabled={!host.trim() || !reason.trim()}>
          Block
        </Button>
      </form>
    </Card>
  );
}

function BlockedList() {
  const timeZone = useTimeZone();
  const hosts = useBlockedHosts();
  const unblock = useUnblockHost();
  if (hosts.isPending) return <Loading label="Loading blocked hosts" rows={2} />;
  if (hosts.isError) return <ErrorState error={hosts.error} retry={() => void hosts.refetch()} />;
  return (
    <section className="space-y-2">
      <h2 className="font-medium">Blocked hosts</h2>
      {unblock.isError && <ErrorState error={unblock.error} />}
      {hosts.data.length === 0 ? (
        <EmptyState title="No blocked hosts" />
      ) : (
        <Table head={['Host', 'Reason', 'Suspended monitors', 'Blocked', '']}>
          {hosts.data.map((h) => (
            <tr key={h.host}>
              <td className={`${cell} num`}>{h.host}</td>
              <td className={cell}>{h.reason}</td>
              <td className={`${cell} num`}>{h.suspendedMonitors}</td>
              <td className={cell}>{formatDateTime(h.createdAt, timeZone)}</td>
              <td className={cell}>
                <Button busy={unblock.isPending && unblock.variables === h.host} onClick={() => unblock.mutate(h.host)}>
                  Unblock
                </Button>
              </td>
            </tr>
          ))}
        </Table>
      )}
    </section>
  );
}

function TopTargets({ onBlock }: { onBlock: (host: string) => void }) {
  const targets = useTopTargets();
  if (targets.isPending) return <Loading label="Loading top targets" rows={2} />;
  if (targets.isError) return <ErrorState error={targets.error} retry={() => void targets.refetch()} />;
  return (
    <section className="space-y-2">
      <h2 className="font-medium">Top targets</h2>
      <p className="text-sm text-muted">Scheduled checks per minute by host, across all accounts.</p>
      {targets.data.length === 0 ? (
        <EmptyState title="No active monitors yet" />
      ) : (
        <Table head={['Host', 'Checks per minute', 'Monitors', 'Accounts', '']}>
          {targets.data.map((t) => (
            <tr key={t.host}>
              <td className={`${cell} num`}>{t.host}</td>
              <td className={`${cell} num`}>{t.checksPerMinute}</td>
              <td className={`${cell} num`}>{t.monitors}</td>
              <td className={`${cell} num`}>{t.accounts}</td>
              <td className={cell}>
                <Button onClick={() => onBlock(t.host)}>Block…</Button>
              </td>
            </tr>
          ))}
        </Table>
      )}
    </section>
  );
}
