import { AdminPage, cell, Table } from '~/components/admin';
import { EmptyState, ErrorState, Loading } from '~/components/ui';
import { formatDateTime } from '~/lib/format';
import { useTimeZone } from '~/lib/me-context';
import { useAdminFeedback } from '~/lib/queries';

export function meta() {
  return [{ title: 'Admin: feedback · Watchdog' }];
}

// Framework-required default export (section M11: in-app feedback).
export default function AdminFeedback() {
  const timeZone = useTimeZone();
  const feedback = useAdminFeedback();
  return (
    <AdminPage title="Feedback">
      {feedback.isPending ? (
        <Loading label="Loading feedback" />
      ) : feedback.isError ? (
        <ErrorState error={feedback.error} retry={() => void feedback.refetch()} />
      ) : feedback.data.length === 0 ? (
        <EmptyState title="No feedback yet" />
      ) : (
        <Table head={['When', 'From', 'Kind', 'Page', 'Message']}>
          {feedback.data.map((f) => (
            <tr key={f.id}>
              <td className={cell}>{formatDateTime(f.createdAt, timeZone)}</td>
              <td className={cell}>{f.userEmail ?? 'Deleted account'}</td>
              <td className={cell}>{f.kind}</td>
              <td className={`${cell} num break-all`}>{f.page ?? ''}</td>
              <td className={`${cell} whitespace-pre-wrap`}>{f.message}</td>
            </tr>
          ))}
        </Table>
      )}
    </AdminPage>
  );
}
