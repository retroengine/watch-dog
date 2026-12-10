# 0015: One server, Docker Compose and Caddy

- Date: 2026-12-10
- Status: accepted
- Milestone: M12

## Context

Watchdog has to run somewhere real, with HTTPS, a database that survives mistakes, and deploys that don't
drop checks or alerts. It's a portfolio product with a small first audience, run by one person, so the setup
must be cheap and fit in my head, and I must be able to rebuild it from the repository and one backup. The
plan names the target (M12 goal): one VPS in India, so "checked from India" is true.

## Options considered

1. **A platform (Render, Fly.io, Railway) with managed PostgreSQL.** Pros: TLS, deploys and database backups
   come built in. Cons: the worker needs long-lived processes, LISTEN/NOTIFY and raw egress to any site,
   which these handle unevenly; the region in India and the egress IP aren't mine to publish on `/bot`;
   costs climb with each always-on process; less to explain about how it actually runs.
2. **Kubernetes (k3s) or several servers.** Pros: rolling deploys, room to grow. Cons: a lot of machinery
   for three containers and one database. The engine already supports many workers (SKIP LOCKED claims,
   leases, ADR 0006), so I can split later without it.
3. **One VPS: Docker Compose, Caddy in front, images built by CI (chosen).** Pros: one file describes
   production; Caddy gets and renews certificates by itself; images tagged by commit make deploys and
   rollbacks exact. Cons: the server is a single point of failure, and I own the patching, firewall and
   backups.

## Decision

- **Images.** CI builds three images per commit and tags them with the SHA, never `latest`:
  - api and worker: esbuild bundles plus only their production dependencies, via `pnpm deploy`;
  - web: the static site inside Caddy.
- **Networks.** Caddy proxies `/api`, `/hb` and `/badge` to the API on the same origin, so session cookies are first-party and there's no CORS. PostgreSQL sits only on two internal networks, one shared with the API and one with the worker, and has no published port. The worker also has `probe` for the internet, so it never shares a network with Caddy or the API.
- **Deploys.** A deploy is `deploy/deploy.sh`: pull, migrate, start, then check `/api/ready` from outside. Migrations are a separate step and never run on start, because several containers would race and a failed one would crash-loop. The worker gets `stop_grace_period: 40s` to finish running checks, and leases cover the rest.
- **Startup guards.** The images refuse any `NODE_ENV` but `production`, and production refuses SMTP without TLS.
- **Backups.** Nightly `pg_dump`, encrypted with `age` to a key that isn't on the server, uploaded with rclone to another provider, with a monthly restore drill.

## Evidence

- **Drain:** "finishes and records a check that is running when the worker is told to stop, and claims nothing new" (`engine.int.test.ts`). It fails when the drain is removed.
- **Startup guards:** `env.test.ts` in the api and worker, and `smtp-url.test.ts`.
- **Local production stack** (`deploy/try-local.sh`):
  - the smoke test passes, including a sign-up email over STARTTLS;
  - in a real browser, the pages have no CSP violations, and the live stream's first byte arrives in 25 ms (not buffered);
  - the worker can't resolve `api` or `caddy`;
  - `docker stop` of the worker exits 0 in 3 s;
  - a deploy rehearsal (`local` → `local2`) passes;
  - a restore drill passes in 8 s on a tiny database. A real one is TBD (measure in M14).
- **Production numbers** (server size, restore time on real data, security-headers grade): TBD, measured after the first deploy and in M14.

## Consequences

- If the server dies, Watchdog is down until I restore. The dead man's switch and outside uptime checks tell me within minutes, and the drill tells me how long a restore takes. That is acceptable for a first launch, but not for paid customers.
- A deploy restarts the API, which gives a few seconds of 502s, and checks due during the worker's restart run up to about 40 s late. None are lost.
- Rolling back only works because migrations keep the previous release working. Columns are added first and removed a release later.
- Some state lives in each process: redirect budgets (ADR 0014), API rate limits and the status page cache. That assumes one worker and one API process, so splitting onto more servers means revisiting them. Live updates already work across processes, because each one LISTENs.
- CSP still allows inline scripts, for React Router's hydration data and the theme script. Tightening it with hashes is a follow-up. The plan suggested starting with `Report-Only`. I enforce the policy from day one instead, because a browser pass over every page showed no violations, and a report-only header protects nothing.
