import { index, layout, prefix, route, type RouteConfig } from '@react-router/dev/routes';

// Section M9 step 2 and M10 step 1: a marketing layout (pre-rendered), an auth layout, an app layout that
// requires a user, public link pages that work without a session, and public status pages (SPA only).
export default [
  layout('routes/marketing-layout.tsx', [
    index('routes/home.tsx'),
    route('features', 'routes/features.tsx'),
    route('pricing', 'routes/pricing.tsx'),
    route('services', 'routes/services.tsx'),
    route('bot', 'routes/bot.tsx'),
    ...prefix('legal', [
      route('terms', 'routes/legal-terms.tsx'),
      route('privacy', 'routes/legal-privacy.tsx'),
      route('acceptable-use', 'routes/legal-acceptable-use.tsx'),
    ]),
  ]),
  route('robots.txt', 'routes/robots-txt.ts'),
  route('sitemap.xml', 'routes/sitemap-xml.ts'),

  // Not pre-rendered: loads through the SPA fallback and fetches the public API (section M10 step 5).
  route('status/:slug', 'routes/public-status.tsx'),

  layout('routes/auth-layout.tsx', [
    route('sign-up', 'routes/sign-up.tsx'),
    route('sign-in', 'routes/sign-in.tsx'),
    route('check-inbox', 'routes/check-inbox.tsx'),
    route('forgot-password', 'routes/forgot-password.tsx'),
    route('reset-password', 'routes/reset-password.tsx'),
    route('links/verify-channel', 'routes/link-verify-channel.tsx'),
    route('links/feedback', 'routes/link-feedback.tsx'),
  ]),

  layout('routes/app-layout.tsx', [
    route('dashboard', 'routes/dashboard.tsx'),
    route('monitors/new', 'routes/monitor-new.tsx'),
    route('monitors/:id', 'routes/monitor-detail.tsx'),
    route('monitors/:id/edit', 'routes/monitor-edit.tsx'),
    route('incidents', 'routes/incidents.tsx'),
    route('incidents/:id', 'routes/incident-detail.tsx'),
    route('channels', 'routes/channels.tsx'),
    route('maintenance', 'routes/maintenance.tsx'),
    route('status-pages', 'routes/status-pages.tsx'),
    route('status-pages/:id', 'routes/status-page-edit.tsx'),
    route('settings', 'routes/settings.tsx'),
    route('feedback', 'routes/feedback.tsx'),
    // Admins only (section M11); the API answers 403 to everyone else.
    ...prefix('admin', [
      index('routes/admin-users.tsx'),
      route('users/:id', 'routes/admin-user.tsx'),
      route('hosts', 'routes/admin-hosts.tsx'),
      route('system', 'routes/admin-system.tsx'),
      route('feedback', 'routes/admin-feedback.tsx'),
      route('audit', 'routes/admin-audit.tsx'),
    ]),
  ]),

  route('*', 'routes/not-found.tsx'),
] satisfies RouteConfig;
