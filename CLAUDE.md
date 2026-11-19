# Watchdog

Website and API monitoring SaaS. PERN in TypeScript: PostgreSQL 17, Express 5, React 19 (React Router 7 framework mode, `ssr: false` + pre-rendering), Node 24. pnpm workspaces, Docker Compose, Caddy.

The full plan is `docs/PROJECT.md` (≈6,000 lines). **Do not read it whole.** Grep for the section you need (`### M5:`, `## 16.`, `### 10.8`) and read only that range. Section map:
§4.4 worked outage example · §8 how every number is measured · §9 architecture and the 12 guarantees (§9.5) · §10 data model and migrations · §11 API conventions and error codes · §12 setup, env vars, commands · §13 code style · §14 testing · §15 milestones M0–M15 · §16 Beware tables · §17 debugging · §22 templates.

## How we work

- **One milestone at a time, in order.** Branch `m<N>-<slug>` from `main`. Use `/start-milestone M<N>` and `/finish-milestone M<N>`.
- I'm building this to learn and to explain it in interviews. Before writing non-obvious code (SQL with locks, the probe, the state machine, crypto), explain the approach in a few sentences and say which section it comes from. Never write code I'd be unable to explain.
- Tests listed under a milestone's "Tests you must write" are part of the milestone, not optional. Write pure-function tests first.
- `[N]`, `[X]`, `[Y]` in docs are numbers to **measure**. Never fill them with guesses, in code, docs, README or benchmarks.
- Non-obvious decisions get a record in `docs/decisions/` (`/decision-record`).
- Don't add libraries the plan doesn't name without asking. No Redis, BullMQ, Prisma, Drizzle, ORMs, or WebSockets (§20 lists the triggers for those).

## Commands

```bash
docker compose up -d                 # Postgres + Mailpit (inbox at http://localhost:8025)
pnpm install
pnpm dev                             # web :5173, api :3000, worker, mock target :4000
pnpm lint && pnpm typecheck && pnpm test
pnpm vitest run --project unit       # fast, no Docker
pnpm vitest run --project integration
pnpm db:migrate && pnpm db:types
docker exec watchdog-postgres psql -U watchdog -d watchdog -c "<sql>"
```

State-changing curl requests need `-H 'Origin: http://localhost:5173'` (otherwise 403 `BAD_ORIGIN`).

## Package rules (enforced by ESLint and review)

- `packages/shared`: browser-safe only. Zod schemas, error codes, failure reasons, `worstCaseDetectSeconds`.
- `packages/core`: business logic for api + worker. Pure decision functions (`transition`, `evaluateHttp`, `getPath`, `computeUptime`, `percentileFromHistogram`, `apdex`). Never makes network calls to targets.
- `packages/probe`: the **only** code that requests user-supplied addresses. Imported **only** by `apps/worker`.
- `packages/db`: imported by core, api, worker. Never by web.
- Only `packages/core/src/alerts` writes `alert_events` / `alert_deliveries`. Only `applyResult` writes check rows and monitor state (heartbeat pings in M13 are the documented exception).

## Non-negotiables

1. **SSRF.** Resolve names in the probe's own `lookup`, reject if *any* address is non-public, connect to the checked address, re-validate every redirect hop, check IP literals explicitly. Never `rejectUnauthorized: false`. Strip `Authorization`/`Cookie` on cross-origin redirects. Any change to `packages/probe` or `packages/core/src/targets` must extend and pass the SSRF suite, then go through the `security-reviewer` agent.
2. **Tenancy.** Every query on user data filters by `user_id`. Other users' resources return 404, never 403. Identity comes only from the session.
3. **Secrets.** AES-256-GCM with a random 12-byte IV and row-bound context; never logged, never returned unmasked, never in `VITE_` vars.
4. **No network I/O inside a DB transaction.** Probe first, then a short transaction.
5. **Alerts via the outbox**, in the same transaction as the state change. NOTIFY only wakes listeners; rows are the truth.
6. **Incidents start at the first failed check**; uptime is time-based from incidents, never check counts. Percentiles are never averaged; histograms are summed.
7. **Migrations are append-only** once on `main`. Fix mistakes with a new migration. `"user"` is always quoted.
8. **Time:** durations with `performance.now()`, timestamps `TIMESTAMPTZ` in UTC, SQL bucketing says `'UTC'` explicitly, code that needs "now" takes a `now`/`Clock` argument.

## Code style (summary of §13)

- TypeScript strict, `noUncheckedIndexedAccess`, no `any` (external data is `unknown` until Zod parses it), no `enum` (use `as const` arrays), named exports only (except framework-required defaults), `node:` prefix for built-ins, kebab-case files.
- Outcomes as discriminated unions. Functions first; classes only for errors and long-lived stateful objects.
- No floating promises. Worker loops catch per item and continue.
- Routes are thin: parse with Zod → one service call → DTO. Throw `AppError(code, message)`; never hand-build error responses.
- Kysely builder for ordinary queries, `sql` tag for complex SQL, always bound parameters. Explicit snake_case → camelCase DTO mapping (no camel-case plugin).
- pino logs with `requestId`/`userId`/`monitorId`; never one `info` line per successful check; redact auth headers, cookies, tokens, channel configs, `/hb/*` paths.
- React: server state in TanStack Query with the `queryKeys` factory, no fetching in `useEffect`, forms via React Hook Form + shared Zod schemas, status = icon + text (never colour alone), times always show the zone.

## Testing rules

- Integration tests use real Postgres (Testcontainers, template DB per file) and real sockets (the mock target). Never mock `http.request` or the database.
- No real sleeps: fake timers or polling helpers with timeouts, `runOnce()` helpers for the engine.
- Test names read as sentences. Each test creates its own users and monitors and passes alone or in any order.
- Unit tests: `*.test.ts`. Integration: `*.int.test.ts`. E2E: `*.e2e.ts`.
- Never point load tests or probes at real third-party sites in tests; use the mock target.

## Git

Conventional Commits (`feat(engine): claim due monitors with SKIP LOCKED`). Small commits. `main` always passes CI. Ask before committing, pushing or merging.
