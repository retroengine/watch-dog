import { createAuthClient } from 'better-auth/react';

/**
 * Better Auth's browser client (section M9 step 4). Same origin as the app, so no baseURL: it calls
 * /api/auth/*, which the dev server proxies and Caddy routes in production.
 */
export const authClient = createAuthClient();
