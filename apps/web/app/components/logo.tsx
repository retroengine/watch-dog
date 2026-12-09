import { Link } from 'react-router';

/** The mark: a pulse line inside a rounded square. */
export function Logo({ to = '/' }: { to?: string }) {
  return (
    <Link to={to} className="inline-flex items-center gap-2 font-semibold tracking-tight">
      <svg width="26" height="26" viewBox="0 0 32 32" aria-hidden="true" focusable="false">
        <rect width="32" height="32" rx="8" fill="var(--accent)" />
        <path
          d="M5 17h5l2.5-7 5 13 2.5-6H27"
          fill="none"
          stroke="var(--accent-fg)"
          strokeWidth="2.6"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
      <span>Watchdog</span>
    </Link>
  );
}
