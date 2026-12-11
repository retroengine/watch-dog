import { MutationCache, QueryCache, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useState } from 'react';
import { isRouteErrorResponse, Link, Links, Meta, Outlet, Scripts, ScrollRestoration } from 'react-router';
import type { Route } from './+types/root';
import { ApiError, queryKeys } from './lib/api';
import { THEME_BOOT_SCRIPT } from './lib/theme';
import './app.css';

export function meta(): Route.MetaDescriptors {
  return [{ title: 'Watchdog' }];
}

// Framework-required export: the HTML shell for every page.
export function Layout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" data-theme="light" suppressHydrationWarning>
      <head>
        <meta charSet="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <meta name="color-scheme" content="light dark" />
        {/* Installable as a web app: on iPhones, web push only works from the Home Screen (section M13 F). */}
        <link rel="manifest" href="/manifest.json" />
        {/* Sets data-theme before first paint, so dark-mode users never see a white flash. */}
        <script dangerouslySetInnerHTML={{ __html: THEME_BOOT_SCRIPT }} />
        <Meta />
        <Links />
      </head>
      <body className="min-h-dvh">
        {children}
        <ScrollRestoration />
        <Scripts />
      </body>
    </html>
  );
}

/** Client errors (4xx) are answers, not glitches: retrying them only delays the message. */
const retry = (count: number, error: unknown) => !(error instanceof ApiError && error.status < 500) && count < 2;

function makeQueryClient() {
  const client: QueryClient = new QueryClient({
    defaultOptions: { queries: { retry, staleTime: 15_000 }, mutations: { retry: false } },
    // A 401 anywhere means the session ended: refetch /me, and the app layout sends the user to sign in.
    queryCache: new QueryCache({
      onError: (error, query) => {
        if (error instanceof ApiError && error.status === 401 && query.queryKey[0] !== queryKeys.me[0]) {
          void client.invalidateQueries({ queryKey: queryKeys.me });
        }
      },
    }),
    mutationCache: new MutationCache({
      onError: (error) => {
        if (error instanceof ApiError && error.status === 401)
          void client.invalidateQueries({ queryKey: queryKeys.me });
      },
    }),
  });
  return client;
}

// Framework-required default export.
export default function App() {
  const [queryClient] = useState(makeQueryClient);
  return (
    <QueryClientProvider client={queryClient}>
      <Outlet />
    </QueryClientProvider>
  );
}

// Framework-required export: shown when a route throws while rendering.
export function ErrorBoundary({ error }: Route.ErrorBoundaryProps) {
  const notFound = isRouteErrorResponse(error) && error.status === 404;
  return (
    <main className="mx-auto max-w-lg px-6 py-24 text-center">
      <p className="num text-sm text-muted">{notFound ? '404' : 'Error'}</p>
      <h1 className="mt-2 text-2xl font-semibold">{notFound ? 'This page does not exist' : 'Something broke'}</h1>
      <p className="mt-2 text-muted">
        {notFound
          ? 'The link may be old, or the monitor may have been deleted.'
          : 'The page hit an unexpected error. Reloading usually helps; if not, we have the details in our logs.'}
      </p>
      {import.meta.env.DEV && error instanceof Error && (
        <pre className="mt-6 overflow-x-auto rounded-lg bg-surface-2 p-4 text-left text-xs">{error.stack}</pre>
      )}
      <Link to="/dashboard" className="mt-6 inline-block font-medium text-accent underline underline-offset-4">
        Back to the dashboard
      </Link>
    </main>
  );
}
