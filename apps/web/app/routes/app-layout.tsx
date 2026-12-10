import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { Navigate, NavLink, Outlet, useLocation, useNavigate } from 'react-router';
import {
  BellIcon,
  FlagIcon,
  GearIcon,
  GlobeIcon,
  GridIcon,
  LockIcon,
  MenuIcon,
  PulseIcon,
  WrenchIcon,
} from '~/components/icons';
import { Logo } from '~/components/logo';
import { ThemeToggle } from '~/components/theme-toggle';
import { Button, ErrorState, Skeleton } from '~/components/ui';
import { isApiError } from '~/lib/api';
import { authClient } from '~/lib/auth-client';
import { MeContext } from '~/lib/me-context';
import { useMe, useUpdateMe } from '~/lib/queries';
import { useLiveEvents } from '~/lib/use-live-events';

const NAV = [
  { to: '/dashboard', label: 'Dashboard', Icon: GridIcon },
  { to: '/incidents', label: 'Incidents', Icon: FlagIcon },
  { to: '/channels', label: 'Alert channels', Icon: BellIcon },
  { to: '/maintenance', label: 'Maintenance', Icon: WrenchIcon },
  { to: '/status-pages', label: 'Status pages', Icon: GlobeIcon },
  { to: '/settings', label: 'Settings', Icon: GearIcon },
];

// Framework-required default export: every signed-in page renders inside this (section M9 step 2).
export default function AppLayout() {
  const me = useMe();
  const location = useLocation();

  if (me.isPending) {
    return (
      <div role="status" aria-label="Loading your account" className="mx-auto max-w-6xl space-y-4 p-6">
        <Skeleton className="h-10 w-48" />
        <Skeleton className="h-40" />
      </div>
    );
  }
  if (isApiError(me.error, 'UNAUTHENTICATED') || (isApiError(me.error) && me.error.status === 401)) {
    const next = encodeURIComponent(location.pathname + location.search);
    return <Navigate to={`/sign-in?next=${next}`} replace />;
  }
  if (me.isError) {
    return (
      <div className="mx-auto max-w-lg p-6">
        <ErrorState error={me.error} retry={() => void me.refetch()} />
      </div>
    );
  }
  return (
    <MeContext.Provider value={me.data}>
      <Shell email={me.data.email} role={me.data.role} />
    </MeContext.Provider>
  );
}

function Shell({ email, role }: { email: string; role: string }) {
  useLiveEvents();
  useAdoptBrowserTimeZone();
  const [menuOpen, setMenuOpen] = useState(false);
  const location = useLocation();
  const mainRef = useRef<HTMLElement>(null);

  // Close the mobile menu after navigating.
  useEffect(() => setMenuOpen(false), [location.pathname]);

  return (
    <div className="min-h-dvh lg:grid lg:grid-cols-[15rem_1fr]">
      <a
        href="#main"
        className="sr-only z-50 rounded-lg bg-accent px-3 py-2 text-accent-fg focus:not-sr-only focus:fixed focus:top-3 focus:left-3"
      >
        Skip to content
      </a>
      <aside className="border-border bg-surface lg:sticky lg:top-0 lg:h-dvh lg:border-r">
        <div className="flex items-center justify-between px-4 py-3 lg:px-5 lg:py-5">
          <Logo to="/dashboard" />
          <button
            type="button"
            className="rounded-lg p-2 text-muted hover:bg-surface-2 lg:hidden"
            aria-expanded={menuOpen}
            aria-controls="app-nav"
            onClick={() => setMenuOpen((o) => !o)}
          >
            <MenuIcon size={20} />
            <span className="sr-only">Menu</span>
          </button>
        </div>
        <nav
          id="app-nav"
          aria-label="Main"
          className={`${menuOpen ? 'block' : 'hidden'} border-t border-border px-3 pb-4 lg:flex lg:h-[calc(100dvh-5rem)] lg:flex-col lg:border-0`}
        >
          <ul className="space-y-0.5 pt-3 lg:pt-0">
            {[
              ...NAV,
              {
                to: `/feedback?from=${encodeURIComponent(location.pathname)}`,
                label: 'Send feedback',
                Icon: PulseIcon,
              },
              ...(role === 'admin' ? [{ to: '/admin', label: 'Admin', Icon: LockIcon }] : []),
            ].map(({ to, label, Icon }) => (
              <li key={to}>
                <NavLink
                  to={to}
                  className={({ isActive }) =>
                    `flex items-center gap-3 rounded-lg px-3 py-2 text-sm ${
                      isActive
                        ? 'bg-accent-soft font-medium text-text'
                        : 'text-muted hover:bg-surface-2 hover:text-text'
                    }`
                  }
                >
                  <Icon />
                  {label}
                </NavLink>
              </li>
            ))}
          </ul>
          <div className="mt-6 space-y-3 border-t border-border px-3 pt-4 lg:mt-auto">
            <p className="truncate text-xs text-muted" title={email}>
              {email}
            </p>
            <div className="flex items-center justify-between gap-2">
              <ThemeToggle />
              <SignOutButton />
            </div>
          </div>
        </nav>
      </aside>
      <main id="main" ref={mainRef} tabIndex={-1} className="min-w-0 px-4 py-6 outline-none sm:px-6 lg:px-10 lg:py-8">
        <div className="mx-auto max-w-6xl">
          <Outlet />
        </div>
      </main>
    </div>
  );
}

function SignOutButton() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);
  return (
    <Button
      variant="ghost"
      busy={busy}
      onClick={async () => {
        setBusy(true);
        await authClient.signOut();
        queryClient.clear();
        void navigate('/sign-in', { replace: true });
      }}
    >
      Sign out
    </Button>
  );
}

/**
 * On a new account the profile says UTC; adopt the browser's zone once (section M9 step 4), so times and
 * uptime bars match the user's day. Remembered per browser, so a user who later picks UTC keeps it.
 */
function useAdoptBrowserTimeZone() {
  const me = useMe();
  const update = useUpdateMe();
  const done = useRef(false);
  useEffect(() => {
    if (done.current || !me.data) return;
    done.current = true;
    const key = `watchdog-tz-adopted:${me.data.id}`;
    const browserZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (localStorage.getItem(key) || me.data.timezone !== 'UTC' || !browserZone || browserZone === 'UTC') return;
    localStorage.setItem(key, '1');
    update.mutate({ timezone: browserZone });
  }, [me.data, update]);
}
