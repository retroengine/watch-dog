import { index, layout, route, type RouteConfig } from '@react-router/dev/routes';

// Section M9 step 2: a marketing layout (M10), an auth layout, an app layout that requires a user, and
// public link pages that work without a session.
export default [
  index('routes/home.tsx'),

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
    route('settings', 'routes/settings.tsx'),
  ]),

  route('*', 'routes/not-found.tsx'),
] satisfies RouteConfig;
