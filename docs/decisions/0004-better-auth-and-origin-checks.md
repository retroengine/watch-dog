# 0004: Better Auth and Origin checks

- Date: 2026-11-29
- Status: accepted
- Milestone: M3

## Context

Every Watchdog feature is per user. I need sign-up with email verification, sign-in, password reset,
optional Google and GitHub, and sessions, on our own PostgreSQL. The web app and API share one origin and
use a session cookie, so cookie-authenticated APIs must be protected from cross-site requests (CSRF).

## Options considered

1. **Hand-rolled auth** (bcrypt/argon2, session table, tokens). Pros: nothing hidden. Cons: password
   storage, token expiry, timing-safe comparisons and OAuth are easy to get subtly wrong.
2. **A hosted service** (Auth0, Clerk, Supabase Auth). Pros: polished. Cons: users live outside our
   database, another vendor and bill, and the API must call out to it for every session.
3. **Better Auth (chosen).** A library, so users and sessions sit in our Postgres (`"user"`, `session`,
   `account`, `verification`, `"rateLimit"`), framework-neutral, with verification, reset and OAuth built in.

For CSRF: **CSRF tokens** (one more thing to thread through every form) versus **`SameSite=Lax` plus an
`Origin` check (chosen)**: browsers always send `Origin` on cross-site state-changing requests.

## Decision

Better Auth mounted at `/api/auth/*splat` before `express.json()`. Every `/api/v1` request then passes an
Origin check (non-GET must carry `Origin: APP_URL`, else 403 `BAD_ORIGIN`), `requireUser` (session from the
cookie only; profile created on first use; disabled profiles get 403 `ACCOUNT_DISABLED` on every request),
and a per-user rate limit. Handlers read the caller only through `currentUser(req)`.

Three things the plan didn't spell out:

- Better Auth finds the client IP only from `X-Forwarded-For`; with none it puts everyone in one shared
  rate-limit bucket. `forwardClientIp` overwrites that header with Express's `req.ip` (trusting exactly
  one proxy), so per-IP sign-in limits work and clients can't pass a spoofed list.
- Better Auth puts one-time tokens in URLs and redirects. Logged auth URLs lose their query, parsed
  params and reset-token segment, and `Location` headers are redacted.
- Time zones are validated with `Intl.DateTimeFormat`, not `Intl.supportedValuesOf`, which on Node 24
  omits `UTC` and `Asia/Kolkata`.

## Evidence

- `auth.int.test.ts`: verification email sent and unverified sign-in refused; session cookie `HttpOnly`
  and `SameSite=Lax`; the 4th failed sign-in from one address gets 429 while another address still gets
  401; the emailed reset link works and the old password stops working.
- `origin.int.test.ts`: missing, foreign, `null` and look-alike origins get 403; `APP_URL` passes; GET passes.
- `require-user.int.test.ts`: 401 without a session, profile created on first use, disabled account
  rejected on its next request, 403 for non-admins.
- `logger.int.test.ts`: a full sign-up, verify, sign-in and reset flow leaves no password, token or
  session cookie in the logs.

## Consequences

- Easier: auth is a library upgrade away from fixes; all identity data is in one database and one backup.
- Harder: Better Auth owns its tables' shape; its migration SQL is printed (`auth:schema`), reviewed and
  committed by hand on upgrades. Raw queries on its camelCase tables stay in `core/accounts/auth-users.ts`.
- Watch: the API port must never be reachable except through Caddy, or `X-Forwarded-For` becomes
  spoofable (M12). The in-memory per-user limiter only works for one API instance (section 20).
