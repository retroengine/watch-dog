# Watchdog

Website and API monitoring: checks your sites on a schedule, opens an incident at the first failed check,
and alerts you when something goes down or comes back.

What it watches:

- **Websites and APIs** over HTTP(S): status codes, text on the page (plain or RE2 regular expressions),
  JSON rules, a JSON Schema, response headers, response time, and the TLS certificate's expiry.
- **TCP ports** such as a database or mail server: can a connection be opened?
- **Cron jobs** through heartbeats: the job pings `/hb/<token>` when it finishes, and a late ping is an
  incident ([decision 0016](docs/decisions/0016-heartbeats-as-deadlines.md)).
- **Daily site checks** for HTTP monitors: a security-headers grade (a quick hygiene check, not an audit)
  and the domain's registration expiry from RDAP, where the registry publishes it.

Alerts go to email, Telegram, Discord, Slack, signed webhooks, and browser push notifications.

> Work in progress. Built milestone by milestone from `docs/PROJECT.md`; see the Progress Tracker there.

## Architecture

A pnpm monorepo in strict TypeScript (PERN):

| Path              | What it is                                                                   |
| ----------------- | ---------------------------------------------------------------------------- |
| `apps/web`        | React 19 + React Router 7 (SPA with pre-rendered marketing pages), Vite      |
| `apps/api`        | Express 5 API                                                                |
| `apps/worker`     | Check engine, notifier and scheduled jobs                                    |
| `packages/shared` | Browser-safe Zod schemas, error codes, `worstCaseDetectSeconds`              |
| `packages/core`   | Business logic shared by api and worker                                      |
| `packages/db`     | Kysely database access and migrations                                        |
| `packages/probe`  | The only code that requests user-supplied addresses; imported only by worker |
| `docs/decisions/` | Decision records                                                             |

PostgreSQL 17 is the source of truth, the check queue and the alert outbox
([decision 0001](docs/decisions/0001-pern-monorepo-with-postgres-as-queue.md)).

## Run it locally

Prerequisites: Node.js 24, pnpm (via `corepack enable`), Docker with Compose, Git.

```bash
cp .env.example .env          # safe development defaults (its auth secret is refused in production)
docker compose up -d          # PostgreSQL :5432 and Mailpit (inbox at http://localhost:8025)
docker compose ps             # both should be "healthy"
pnpm install
pnpm db:migrate               # apply migrations to the development database
pnpm dev                      # web :5173, api :3000, worker, mock target :4000
curl -s localhost:3000/api/health   # {"status":"ok"}
curl -s localhost:3000/api/ready    # {"status":"ready"} once the database answers
```

Open http://localhost:5173. Account emails (verification, password reset) land in Mailpit at
http://localhost:8025. To make yourself an admin: `pnpm --filter @watchdog/api make-admin you@example.in`.

## Testing

```bash
pnpm lint && pnpm typecheck && pnpm test
pnpm vitest run --project unit          # fast, no Docker
pnpm vitest run --project integration   # needs Docker running
```

CI (GitHub Actions) runs lint, typecheck, tests and build on every push.

## Deploying

Production is one server running `compose.prod.yaml`, with Caddy in front. CI builds the three images on every push to `main` and tags them with the commit SHA. A deploy (pull, migrate, start, check) waits for approval. To try the production stack on your machine, run `deploy/try-local.sh up`, then open https://localhost:8443. Setup, secrets, backups and the launch checklist are in [docs/deploy.md](docs/deploy.md). What to do when something breaks is in [docs/runbook.md](docs/runbook.md).
