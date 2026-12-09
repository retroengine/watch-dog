import { Link, NavLink, Outlet } from 'react-router';
import { Logo } from '~/components/logo';
import { ThemeToggle } from '~/components/theme-toggle';
import { ButtonLink } from '~/components/ui';
import { STATUS_SLUG } from '~/lib/site';

const NAV = [
  { to: '/features', label: 'Features' },
  { to: '/pricing', label: 'Pricing' },
  { to: '/services', label: 'Services' },
  { to: '/bot', label: 'Our bot' },
];

const navClass = ({ isActive }: { isActive: boolean }) =>
  `rounded-lg px-3 py-1.5 text-sm ${isActive ? 'bg-surface-2 font-medium text-text' : 'text-muted hover:text-text'}`;

// Framework-required default export: the frame around the pre-rendered public pages (section M10 step 1).
// Nothing here depends on a session, so the HTML written at build time is right for every visitor.
export default function MarketingLayout() {
  return (
    <div className="flex min-h-dvh flex-col">
      <a
        href="#main"
        className="sr-only z-50 rounded-lg bg-accent px-3 py-2 text-accent-fg focus:not-sr-only focus:fixed focus:top-3 focus:left-3"
      >
        Skip to content
      </a>
      <header className="border-b border-border">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-x-6 gap-y-3 px-4 py-4 sm:px-6">
          <Logo />
          <nav aria-label="Main" className="order-3 -mx-3 w-full sm:order-none sm:mx-0 sm:w-auto">
            <ul className="flex flex-wrap gap-1">
              {NAV.map((n) => (
                <li key={n.to}>
                  <NavLink to={n.to} className={navClass}>
                    {n.label}
                  </NavLink>
                </li>
              ))}
            </ul>
          </nav>
          <div className="ml-auto flex items-center gap-2">
            <ButtonLink to="/sign-in" variant="ghost">
              Sign in
            </ButtonLink>
            <ButtonLink to="/sign-up" variant="primary">
              Start free
            </ButtonLink>
          </div>
        </div>
      </header>

      <main id="main" className="flex-1">
        <Outlet />
      </main>

      <footer className="border-t border-border">
        <div className="mx-auto grid max-w-6xl gap-8 px-4 py-10 text-sm sm:grid-cols-3 sm:px-6">
          <div className="space-y-3">
            <Logo />
            <p className="text-muted">Website and API monitoring, from the people who build websites.</p>
            <ThemeToggle />
          </div>
          <nav aria-label="Product">
            <h2 className="font-medium">Product</h2>
            <ul className="mt-3 space-y-2 text-muted">
              <li>
                <Link className="hover:text-text" to="/features">
                  Features
                </Link>
              </li>
              <li>
                <Link className="hover:text-text" to="/pricing">
                  Pricing
                </Link>
              </li>
              <li>
                <Link className="hover:text-text" to="/services">
                  Web development
                </Link>
              </li>
              <li>
                <Link className="hover:text-text" to="/bot">
                  WatchdogBot
                </Link>
              </li>
              {STATUS_SLUG && (
                <li>
                  <Link className="hover:text-text" to={`/status/${STATUS_SLUG}`}>
                    Our status
                  </Link>
                </li>
              )}
            </ul>
          </nav>
          <nav aria-label="Legal">
            <h2 className="font-medium">Legal</h2>
            <ul className="mt-3 space-y-2 text-muted">
              <li>
                <Link className="hover:text-text" to="/legal/terms">
                  Terms of service
                </Link>
              </li>
              <li>
                <Link className="hover:text-text" to="/legal/privacy">
                  Privacy policy
                </Link>
              </li>
              <li>
                <Link className="hover:text-text" to="/legal/acceptable-use">
                  Acceptable use
                </Link>
              </li>
            </ul>
          </nav>
        </div>
      </footer>
    </div>
  );
}
