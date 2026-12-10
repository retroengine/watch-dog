import { SUSPENDED_REASONS, type AdminUserDetail } from '@watchdog/shared';
import { useState } from 'react';
import { Link, useParams } from 'react-router';
import { AdminPage } from '~/components/admin';
import { ArrowLeftIcon } from '~/components/icons';
import { Button, Card, ErrorState, Field, inputClass, LabeledInput, Loading, Notice } from '~/components/ui';
import { formatDateTime } from '~/lib/format';
import { useTimeZone } from '~/lib/me-context';
import { useAdminPlans, useAdminUser, useAdminUserAction } from '~/lib/queries';

export function meta() {
  return [{ title: 'Admin: user · Watchdog' }];
}

const SUSPENDED_LABEL = {
  target_blocked: 'host blocked',
  account_disabled: 'account disabled',
  over_quota: 'over quota',
};

// Framework-required default export (section M11 step 1).
export default function AdminUser() {
  const { id = '' } = useParams();
  const user = useAdminUser(id);
  return (
    <AdminPage title="User">
      <Link to="/admin" className="inline-flex items-center gap-1.5 text-sm text-muted hover:text-text">
        <ArrowLeftIcon size={14} /> All users
      </Link>
      {user.isPending ? (
        <Loading label="Loading user" />
      ) : user.isError ? (
        <ErrorState error={user.error} retry={() => void user.refetch()} />
      ) : (
        <>
          <Facts user={user.data} />
          <Actions user={user.data} />
        </>
      )}
    </AdminPage>
  );
}

function Facts({ user: u }: { user: AdminUserDetail }) {
  const timeZone = useTimeZone();
  const suspended = SUSPENDED_REASONS.filter((r) => u.suspended[r] > 0)
    .map((r) => `${u.suspended[r]} ${SUSPENDED_LABEL[r]}`)
    .join(', ');
  const rows: [string, string][] = [
    ['Email', `${u.email}${u.emailVerified ? '' : ' (not verified)'}`],
    ['Name', u.name],
    ['Role', u.role],
    ['Plan', u.planId],
    [
      'State',
      u.disabledAt ? `Disabled ${formatDateTime(u.disabledAt, timeZone)}: ${u.disabledReason ?? ''}` : 'Active',
    ],
    ['Monitors', `${u.monitors} (${u.activeMonitors} running${suspended ? `; suspended: ${suspended}` : ''})`],
    ['Checks per minute', String(u.checksPerMinute)],
    ['Alert channels', String(u.channels)],
    ['Status pages', String(u.statusPages)],
    ['Signed-in sessions', String(u.sessions)],
    ['Joined', formatDateTime(u.createdAt, timeZone)],
    ['User id', u.id],
  ];
  return (
    <Card>
      <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-[12rem_1fr]">
        {rows.map(([k, v]) => (
          <div key={k} className="contents">
            <dt className="text-muted">{k}</dt>
            <dd className="num break-all">{v}</dd>
          </div>
        ))}
      </dl>
      <p className="mt-3 text-sm">
        <Link to={`/admin/audit?actor=${encodeURIComponent(u.id)}`} className="underline underline-offset-2">
          Their audit entries
        </Link>
      </p>
    </Card>
  );
}

function Actions({ user: u }: { user: AdminUserDetail }) {
  const action = useAdminUserAction(u.id);
  const plans = useAdminPlans();
  const [reason, setReason] = useState('');
  const [planId, setPlanId] = useState(u.planId);
  return (
    <Card className="space-y-5">
      <h2 className="font-medium">Actions</h2>
      {action.isError && <ErrorState error={action.error} />}
      {action.isSuccess && <Notice tone="ok">Done. The change is in the audit log.</Notice>}
      {u.disabledAt ? (
        <div className="space-y-2">
          <p className="text-sm text-muted">Enabling restores only the monitors that disabling suspended.</p>
          <Button busy={action.isPending} onClick={() => action.mutate({ action: 'enable' })}>
            Enable account
          </Button>
        </div>
      ) : (
        <form
          className="space-y-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (reason.trim()) action.mutate({ action: 'disable', reason: reason.trim() });
          }}
        >
          <LabeledInput
            label="Reason for disabling"
            hint="Ends every session at once and suspends all their monitors."
            value={reason}
            onChange={(e) => setReason(e.target.value)}
          />
          <Button type="submit" variant="danger" busy={action.isPending} disabled={!reason.trim()}>
            Disable account
          </Button>
        </form>
      )}
      <form
        className="space-y-2"
        onSubmit={(e) => {
          e.preventDefault();
          action.mutate({ action: 'plan', planId });
        }}
      >
        <Field
          label="Plan"
          hint="Over the new monitor limit, the newest monitors are suspended and the owner is emailed."
        >
          {(fid, describedBy) => (
            <select
              id={fid}
              aria-describedby={describedBy}
              className={inputClass}
              value={planId}
              onChange={(e) => setPlanId(e.target.value)}
            >
              {(plans.data ?? [{ id: u.planId, name: u.planId, maxMonitors: 0 }]).map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                  {p.maxMonitors ? ` (${p.maxMonitors} monitors)` : ''}
                </option>
              ))}
            </select>
          )}
        </Field>
        <Button type="submit" busy={action.isPending} disabled={planId === u.planId}>
          Change plan
        </Button>
      </form>
    </Card>
  );
}
