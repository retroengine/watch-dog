import type { Certificate } from '@watchdog/shared';
import { formatDate } from '~/lib/format';
import { CheckIcon, LockIcon, SlowIcon } from './icons';
import { Card } from './ui';

const DAY = 86_400_000;

/** Expiry and issuer of the certificate the latest HTTPS check saw, with a warning when it is close. */
export function CertificateCard({
  certificate,
  warnDays,
  timeZone,
}: {
  certificate: Certificate | null;
  warnDays: number;
  timeZone: string;
}) {
  if (!certificate) {
    return (
      <Card>
        <h2 className="flex items-center gap-2 text-sm font-medium text-muted">
          <LockIcon /> Certificate
        </h2>
        <p className="mt-2 text-sm text-muted">No HTTPS certificate seen yet.</p>
      </Card>
    );
  }
  const daysLeft = Math.floor((new Date(certificate.validTo).getTime() - Date.now()) / DAY);
  const soon = daysLeft <= Math.max(warnDays, 7);
  return (
    <Card>
      <h2 className="flex items-center gap-2 text-sm font-medium text-muted">
        <LockIcon /> Certificate
      </h2>
      <p className={`mt-2 flex items-center gap-1.5 font-medium ${daysLeft < 0 ? 'text-down' : soon ? 'text-warn' : 'text-up'}`}>
        {soon ? <SlowIcon /> : <CheckIcon />}
        {daysLeft < 0 ? 'Expired' : `Expires in ${daysLeft} ${daysLeft === 1 ? 'day' : 'days'}`}
      </p>
      <dl className="mt-3 space-y-1 text-sm">
        <div className="flex justify-between gap-4">
          <dt className="text-muted">Valid until</dt>
          <dd>{formatDate(certificate.validTo, timeZone)}</dd>
        </div>
        <div className="flex justify-between gap-4">
          <dt className="text-muted">Issuer</dt>
          <dd className="truncate text-right" title={certificate.issuer}>
            {certificate.issuer}
          </dd>
        </div>
        {certificate.protocol && (
          <div className="flex justify-between gap-4">
            <dt className="text-muted">Protocol</dt>
            <dd className="num">{certificate.protocol}</dd>
          </div>
        )}
      </dl>
    </Card>
  );
}
