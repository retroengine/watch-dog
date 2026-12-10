import { formatDate, formatDateTime } from '~/lib/format';
import { useSiteChecks } from '~/lib/queries';
import { Card, ErrorState, Skeleton } from './ui';

const DAY = 86_400_000;

/**
 * The daily site checks of an HTTP monitor (section M13 D and E): the security-headers grade, framed as a
 * quick hygiene check rather than an audit, and the domain's registration expiry from RDAP.
 */
export function SiteChecksCard({ id, timeZone }: { id: string; timeZone: string }) {
  const checks = useSiteChecks(id);
  if (checks.isPending) return <Skeleton className="h-40" />;
  if (checks.isError) return <ErrorState error={checks.error} retry={() => void checks.refetch()} />;
  const { security, domain } = checks.data;
  return (
    <>
      <Card>
        <h2 className="text-sm font-medium text-muted">Security headers</h2>
        {security ? (
          <>
            <p className="mt-1 flex items-baseline gap-2">
              <span className="text-3xl font-semibold">{security.grade}</span>
              <span className="num text-sm text-muted">{security.score} / 100</span>
            </p>
            <p className="mt-1 text-xs text-muted">
              A quick hygiene check of the response headers, not a security audit. Checked{' '}
              {formatDateTime(security.scannedAt, timeZone)}.
            </p>
            <ul className="mt-3 space-y-2 text-sm">
              {security.findings.map((f) => (
                <li key={f.check}>
                  <p>
                    <span aria-hidden="true">{f.ok ? '✓' : '✗'}</span> <span className="font-medium">{f.check}</span>
                    <span className="sr-only">{f.ok ? ': passes' : ': needs a fix'}</span>
                    <span className="text-muted"> · {f.message}</span>
                  </p>
                  {f.fix && <p className="ml-4 text-xs text-muted">Fix: {f.fix}</p>}
                </li>
              ))}
            </ul>
          </>
        ) : (
          <p className="mt-1 text-sm text-muted">
            Graded daily for HTTPS sites. The first grade appears within the hour.
          </p>
        )}
      </Card>
      <Card>
        <h2 className="text-sm font-medium text-muted">Domain registration</h2>
        {!domain ? (
          <p className="mt-1 text-sm text-muted">Looked up daily. The first result appears within the hour.</p>
        ) : domain.status === 'unsupported' ? (
          <p className="mt-1 text-sm">
            Expiry is not available for <span className="num">{domain.domain}</span>: its registry doesn&apos;t publish
            RDAP.
          </p>
        ) : (
          <>
            <p className="num mt-1 text-sm font-medium">{domain.domain}</p>
            {domain.expiresAt ? (
              <p className="mt-1 text-sm">
                Expires on {formatDate(domain.expiresAt, timeZone)} (
                {Math.floor((Date.parse(domain.expiresAt) - Date.now()) / DAY)} days)
              </p>
            ) : (
              <p className="mt-1 text-sm text-muted">The registry doesn&apos;t say when it expires.</p>
            )}
            {domain.registrar && <p className="mt-1 text-xs text-muted">Registrar: {domain.registrar}</p>}
            {domain.status === 'error' && (
              <p className="mt-1 text-xs text-muted">
                The last lookup failed ({formatDateTime(domain.checkedAt, timeZone)}); this is the last known answer.
              </p>
            )}
            <p className="mt-1 text-xs text-muted">Alerts go out 30, 14 and 7 days before it expires.</p>
          </>
        )}
      </Card>
    </>
  );
}
