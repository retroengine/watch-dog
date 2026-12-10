import { useState } from 'react';
import { Link } from 'react-router';
import { AdminPage, cell, Table } from '~/components/admin';
import { Button, EmptyState, ErrorState, LabeledInput, Loading } from '~/components/ui';
import { formatDateTime } from '~/lib/format';
import { useTimeZone } from '~/lib/me-context';
import { useAdminUsers } from '~/lib/queries';

export function meta() {
  return [{ title: 'Admin: users · Watchdog' }];
}

// Framework-required default export (section M11 step 1).
export default function AdminUsers() {
  const timeZone = useTimeZone();
  const [text, setText] = useState('');
  const [q, setQ] = useState('');
  const users = useAdminUsers(q);
  return (
    <AdminPage title="Users">
      <form
        className="flex max-w-xl items-end gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          setQ(text.trim());
        }}
      >
        <div className="flex-1">
          <LabeledInput label="Search by email or name" value={text} onChange={(e) => setText(e.target.value)} />
        </div>
        <Button type="submit">Search</Button>
      </form>
      {users.isPending ? (
        <Loading label="Loading users" />
      ) : users.isError ? (
        <ErrorState error={users.error} retry={() => void users.refetch()} />
      ) : users.data.length === 0 ? (
        <EmptyState title="No users found" />
      ) : (
        <Table head={['Email', 'Name', 'Plan', 'Monitors', 'State', 'Joined']}>
          {users.data.map((u) => (
            <tr key={u.id}>
              <td className={cell}>
                <Link to={`/admin/users/${u.id}`} className="font-medium underline-offset-2 hover:underline">
                  {u.email}
                </Link>
              </td>
              <td className={cell}>{u.name}</td>
              <td className={cell}>{u.planId}</td>
              <td className={`${cell} num`}>{u.monitors}</td>
              <td className={cell}>{u.disabledAt ? 'Disabled' : u.role === 'admin' ? 'Admin' : 'Active'}</td>
              <td className={cell}>{formatDateTime(u.createdAt, timeZone)}</td>
            </tr>
          ))}
        </Table>
      )}
    </AdminPage>
  );
}
