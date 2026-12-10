import type { ReactNode } from 'react';
import { NavLink } from 'react-router';
import { useCurrentUser } from '~/lib/me-context';
import { Notice, PageHeader } from './ui';

const LINKS = [
  { to: '/admin', label: 'Users', end: true },
  { to: '/admin/hosts', label: 'Hosts and targets', end: false },
  { to: '/admin/system', label: 'System health', end: false },
  { to: '/admin/feedback', label: 'Feedback', end: false },
  { to: '/admin/audit', label: 'Audit log', end: false },
];

/** Frame for every admin page (section M11): admins only, with links between the admin pages. */
export function AdminPage({ title, children }: { title: string; children: ReactNode }) {
  const me = useCurrentUser();
  if (me.role !== 'admin') return <Notice tone="error">This page is for admins only.</Notice>;
  return (
    <>
      <PageHeader title={title}>
        <nav aria-label="Admin" className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
          {LINKS.map((l) => (
            <NavLink
              key={l.to}
              to={l.to}
              end={l.end}
              className={({ isActive }) =>
                isActive ? 'font-medium text-text underline' : 'text-muted hover:text-text'
              }
            >
              {l.label}
            </NavLink>
          ))}
        </nav>
      </PageHeader>
      <div className="space-y-6">{children}</div>
    </>
  );
}

/** A plain table: admin pages are lists of facts. */
export function Table({ head, children }: { head: string[]; children: ReactNode }) {
  return (
    <div className="overflow-x-auto rounded-xl border border-border">
      <table className="w-full text-left text-sm">
        <thead className="bg-surface-2 text-xs text-muted">
          <tr>
            {head.map((h) => (
              <th key={h} scope="col" className="px-3 py-2 font-medium">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-border">{children}</tbody>
      </table>
    </div>
  );
}

export const cell = 'px-3 py-2 align-top';
