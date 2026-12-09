import { Link } from 'react-router';
import { usePublicStatus } from '~/lib/queries';
import { ComponentStatusBadge, OverallBanner } from './public-status';

/**
 * Our own status page, live on the landing page (section M10 step 1). The page is pre-rendered, so the
 * HTML has the placeholder; the data arrives in the browser after hydration. Hidden when the slug is unset
 * or the page isn't published: a broken widget would be worse than none.
 */
export function LiveStatusWidget({ slug }: { slug: string }) {
  const status = usePublicStatus(slug);
  if (status.isError) return null;
  return (
    <section
      aria-label="Watchdog's own status, live"
      className="rounded-2xl border border-border bg-surface p-5 shadow-sm"
    >
      <p className="text-xs font-medium tracking-wide text-muted uppercase">Live: our own status page</p>
      {status.isPending ? (
        <div role="status" className="mt-3 h-10 animate-pulse rounded-lg bg-surface-2">
          <span className="sr-only">Loading our status</span>
        </div>
      ) : (
        <div className="mt-3 space-y-3">
          <OverallBanner status={status.data.overall} compact />
          <ul className="space-y-1.5 text-sm">
            {status.data.components.slice(0, 5).map((c) => (
              <li key={c.name} className="flex items-center justify-between gap-2">
                <span>{c.name}</span>
                <ComponentStatusBadge status={c.status} />
              </li>
            ))}
          </ul>
          <Link to={`/status/${slug}`} className="text-sm font-medium text-accent underline underline-offset-4">
            See the full status page
          </Link>
        </div>
      )}
    </section>
  );
}
