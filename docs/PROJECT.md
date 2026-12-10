# Watchdog: Website and API Monitoring Platform

> **Working name:** Watchdog (change anytime).
> **Stack:** PERN in TypeScript: PostgreSQL, Express 5, React, Node.js. pnpm workspaces, Docker, Caddy.
> **This file is self-contained.** It replaces the earlier draft and covers everything needed to understand, plan, build, test, run and present the product.

Watchdog watches websites and APIs from the outside. A user signs up, adds the URLs and endpoints they care about, and Watchdog checks them on a schedule. It records how fast and how reliably they respond, and alerts the user by email, Telegram, Discord, Slack or webhook when something breaks and when it recovers.

It is also the flagship of a web development site. The landing page sells the developer's services, and Watchdog is the working software that makes the site stand out: visitors get something useful for free, and clients get a "we build it, then we watch over it" offer.

The hard part is not sending HTTP requests. It is **being right**: no false alarms, no missed outages, no duplicate alerts, honest numbers, and no way for a stranger to turn the checker against your own servers.

---

## Progress Tracker

- [x] M0 Project setup and tooling
- [x] M1 The safe probe and the mock target
- [x] M2 API foundation and database
- [x] M3 Authentication, profiles and plans
- [x] M4 Monitors API, quotas and test runs
- [x] M5 Check engine: scheduling, rules and results
- [x] M6 Monitor state, incidents and the alert outbox
- [x] M7 Notifier and alert channels
- [x] M8 Statistics and data lifecycle
- [x] M9 Web app: dashboard and live updates
- [x] M10 Public site, status pages and badges
- [x] M11 Admin, abuse protection and self-monitoring
- [ ] M12 Deployment and launch
- [ ] M13 More checks and channels
- [ ] M14 Load testing and benchmarks
- [ ] M15 Chaos testing
- [ ] Later: section 20 (Redis, brokers, multi-region, mobile, billing and more)

---

## Table of Contents

1. [How to Use This File](#1-how-to-use-this-file)
2. [What Changed From the Draft](#2-what-changed-from-the-draft)
3. [Category and Sub-category](#3-category-and-sub-category)
4. [The Product and Its Use Cases](#4-the-product-and-its-use-cases)
5. [Glossary](#5-glossary)
6. [Concepts to Learn Before Starting](#6-concepts-to-learn-before-starting)
7. [Features](#7-features)
8. [How Each Measurement Works](#8-how-each-measurement-works)
9. [Architecture](#9-architecture)
10. [Data Model](#10-data-model)
11. [API Design](#11-api-design)
12. [Tech Stack and Setup](#12-tech-stack-and-setup)
13. [Code Style and Conventions](#13-code-style-and-conventions)
14. [Testing Strategy](#14-testing-strategy)
15. [Build Plan](#15-build-plan)
16. [Beware: Common Pitfalls](#16-beware-common-pitfalls)
17. [When You Are Stuck](#17-when-you-are-stuck)
18. [Interview Prep](#18-interview-prep)
19. [Resume Bullets](#19-resume-bullets)
20. [Later Phases and the Technology Adoption Plan](#20-later-phases-and-the-technology-adoption-plan)
21. [Out of Scope](#21-out-of-scope)
22. [Templates](#22-templates)
23. [References](#23-references)

---

## 1. How to Use This File

1. **Read sections 2 to 14 once, end to end, before writing code.** They explain what you are building, how every number is measured, and the rules every milestone follows.
2. **Build one milestone at a time, in order** (section 15). Each one ends with something that works and can be demoed.
3. **For each milestone:**
    1. Read its "Concepts used" and look up anything unclear in sections 5 and 6.
    2. Read its part of section 16 (Beware) so you know the traps first.
    3. Create a branch, for example `m5-engine`.
    4. Work through the build checklist and the "How to build it" steps.
    5. Write every test listed under "Tests you must write".
    6. Run the "Try it yourself" commands.
    7. Check every item in the "Definition of done", merge to `main`, tick the Progress Tracker.
4. **Never skip the SSRF tests or the alerting tests.** They protect your servers and your users' trust.
5. **Record every non-obvious decision** in `docs/decisions/` using the template in section 22.
6. **When something breaks,** go to section 17.

Markers used in this file:

- `[N]`, `[X]`, `[Y]` are numbers you must measure yourself. Never fill them with guesses.
- "Beware" blocks are mistakes that are easy to make and hard to notice.
- Code snippets show the important parts. Imports and obvious boilerplate are left out.
- Times in examples are in India Standard Time (IST, UTC+5:30) unless marked UTC.

---

## 2. What Changed From the Draft

The draft's product thinking (scope tiers, state machine, SSRF rules, alert protections, retention, risks) carries over. These are the technical changes and the reasons.

| Area | Draft | Now | Why |
|---|---|---|---|
| Frontend | Next.js on Vercel | React with React Router 7 in framework mode: an SPA plus pre-rendered marketing pages | True PERN; marketing pages still get static HTML for SEO. |
| API | Next.js route handlers, Fastify later | Express 5 from day one, under `/api/v1` | One long-running API process; versioned before mobile needs it. |
| Hosting | Vercel plus a worker VPS | One VPS running Caddy, API, worker and PostgreSQL in Docker | Same origin for cookies, no cross-site setup, one bill. |
| Job queue | pg-boss behind `QueueAdapter` | PostgreSQL itself: `monitors.next_check_at` with `FOR UPDATE SKIP LOCKED` leases, plus an alert outbox table | The monitor row already is the queue entry; one fewer library and no extra writes per check. |
| Auth | Auth.js or Supabase Auth | Better Auth (email and password, verification, reset, optional Google and GitHub) | Framework-neutral, works with Express and Postgres, still not hand-rolled password storage. |
| Database access | Drizzle or Prisma | Kysely (typed SQL builder) plus migrations written as plain SQL | Partitioning, partial indexes and time-series SQL stay readable. |
| Who fetches user URLs | Web app ("Test now") and worker | **Only the worker.** "Test now" becomes a queued test run | One place to secure and isolate. |
| Incident start | Time the threshold was reached | Time of the **first failed check**; the confirmation time is stored separately | The draft would undercount every outage. |
| Uptime % | Not defined | Time-based, from incidents, excluding paused and maintenance time | Matches how people read "99.9%". |
| p95 over long ranges | Stored hourly p95 | Fixed-bucket latency histograms per hour | Percentiles can't be averaged; histograms can be added. |
| Check partitions | Monthly | Daily, created a week ahead by a job | Precise 30-day retention and no "insert failed on the 1st" surprise. |
| Paused state | A status value | A separate `is_paused` flag | Pausing no longer erases the last known status. |
| Stale results | Not handled | `claim_id` on each claimed check; results for edited or re-claimed monitors are discarded | No wrong alerts after an edit mid-check. |
| False alarms from our own network | Not handled | An engine health gate using canary checks | If Watchdog's own internet breaks, it must not tell every user their site is down. |
| SSRF ranges | Main private ranges | Full special-purpose list (CGNAT, benchmarking, NAT64, 6to4, Teredo and more), IPv6 only from global unicast | Closes gaps attackers use. |
| Regex and JSON paths | Not specified | RE2 for user regexes, an own dot-path resolver for JSON | No catastrophic backtracking, no `eval`. |
| Redis, BullMQ, RabbitMQ | Planned phases | Deferred behind measurable triggers (section 20) | Postgres covers the launch scale; add tools when numbers say so. |

---

## 3. Category and Sub-category

| Level | Value |
|---|---|
| Domain | Developer tools and IT operations (DevOps) |
| Category | Software as a Service (SaaS), multi-tenant web application |
| Sub-category | Observability → Synthetic monitoring (uptime, API and certificate monitoring, alerting, status pages) |
| Also covers | Distributed scheduling (database-backed job leasing), network programming (DNS, TCP, TLS, HTTP), web security (SSRF, multi-tenant isolation), time-series data (partitioning, rollups, percentiles), reliability engineering (state machines, outbox, chaos testing), full-stack product work |
| Project type | Full-stack PERN application: a React web app, an Express API, a background worker, PostgreSQL |
| Real-world equivalents | UptimeRobot, Better Stack, Pingdom, Checkly, Healthchecks.io (heartbeats), Uptime Kuma (open source, self-hosted) |

**Why this category is worth your time**

- It is a real product people use, which makes it a strong portfolio piece and a credible service for web-development clients.
- It touches almost every backend topic interviewers probe: scheduling, concurrency, networking, security, data modelling, performance and reliability.
- "Design a monitoring or alerting system" and "design a job scheduler" are common system design questions. You will have built both.

---

## 4. The Product and Its Use Cases

### 4.1 What Watchdog does

- **Checks** websites and APIs on a schedule: up or down, status code, response time broken into phases, expected text, JSON fields, redirects and the HTTPS certificate.
- **Decides carefully** whether something is really down: a single failed check never alerts. It retries quickly and needs several failures in a row.
- **Opens an incident** when a monitor is confirmed down and closes it on recovery, recording the true start and end.
- **Alerts** through verified channels (email, Telegram, Discord, Slack, signed webhooks), with recovery notices, reminders, rate limits and visible delivery health.
- **Reports** uptime, latency percentiles, Apdex, incident history and certificate expiry on a live dashboard.
- **Publishes** optional public status pages and uptime badges.
- **Watches scheduled jobs** through heartbeats (post-launch, M13).
- **Protects itself** from abuse: plans and quotas, minimum intervals, per-target rate caps, SSRF protection, admin controls.

### 4.2 Who uses it

| User | What they want | Features they use |
|---|---|---|
| A freelancer or agency (you) and your clients | Know before the client does when a site breaks; prove reliability | HTTP and keyword monitors, Telegram or email alerts, monthly uptime numbers, status pages |
| A small business owner | "Tell me on my phone if my shop goes down" | One-URL setup, Telegram or email, plain-language alerts |
| A developer with an API | Catch broken responses, not just downtime | Method, headers, body, JSON assertions, latency breakdown, webhooks |
| A team running cron jobs | Know when the nightly backup didn't run | Heartbeat monitors (M13) |
| A site's visitors | "Is it down for everyone?" | Public status page |
| The owner (admin) | Keep the service healthy, cheap and abuse-free | Admin panel, quotas, system health |

**User flow**

```text
Landing page -> Sign up -> Verify email -> Dashboard
             -> Add monitor (just a URL is enough) -> "Test now" -> Save
             -> Add and verify an alert channel
             -> Get alerts, watch uptime and response times, share a status page
```

### 4.3 What Watchdog is not

- **Not server monitoring.** CPU, memory, disk, logs and database load can't be seen from a URL (section 21).
- **Not real-user analytics.** It measures from its own server, not from visitors' browsers.
- **Not multi-region at launch.** All checks come from one location. The UI says where, for example "measured from Bangalore".
- **Not a browser.** It reads the raw HTML; text drawn later by JavaScript is invisible to keyword checks.
- **Not a load-testing tool.** One request per check, minimum intervals, and per-target caps keep it from being used against anyone.

### 4.4 Worked example: follow one outage

Monitor "Shop homepage" checks `https://shop.example.in` every **5 minutes** with a **10-second** timeout. It is DOWN after **3** failures in a row, re-checks **30 seconds** after a failure, and is UP again after **2** successes in a row. Alerts go to Telegram and email.

| Time (IST) | What happens | Counters | Status |
|---|---|---|---|
| 10:00:00 | Check: 200 OK in 420 ms | successes 1 | UP |
| 10:05:00 | Check: no response for 10 s → `timeout` | failures 1, first failure 10:05:00 | UP (no alert yet) |
| 10:05:40 | Quick re-check (10:05:10 + 30 s): connection refused | failures 2 | UP |
| 10:06:10 | Quick re-check: connection refused | failures 3 → threshold reached | **DOWN** |
| 10:06:10 | Same transaction: incident opened (started 10:05:00, confirmed 10:06:10); one alert event and two deliveries written | | |
| 10:06:12 | Telegram message sent | | |
| 10:06:13 | Email sent | | |
| 10:11:10 | Check: refused | | DOWN |
| 10:16:10 | Check: 200 OK | successes 1, first success 10:16:10 | DOWN (one success is not enough) |
| 10:16:40 | Quick re-check: 200 OK | successes 2 → threshold reached | **UP** |
| 10:16:40 | Incident resolved at 10:16:10; "recovered" alerts written | | |

**What the numbers say**

- **Outage duration:** 10:05:00 → 10:16:10 = **11 min 10 s**. If the incident started at the confirmation time (10:06:10), it would wrongly read 10 min.
- **Time to detect:** the site actually failed somewhere between 10:00:00 and 10:05:00. The first alert left at 10:06:12, so detection took between 1 min 12 s and 6 min 12 s.
- **Worst-case detection, from the formula in section 8.3:** 300 + 2 × (30 + 10) + 10 = **390 s ≈ 6.5 min**. The monitor form shows this as "you'll know within about 7 minutes".
- **Uptime that day:** 1 − 11.17 ÷ 1,440 minutes = **99.22%**.
- **Alert latency:** confirmed 10:06:10 → sent 10:06:12 = **2 s** for Telegram.

Every guarantee in section 9.6 is visible here: one incident, one "down" alert per channel, one "recovered" alert per channel, and a start time taken from the first failure.

---

## 5. Glossary

| Term | Meaning in plain words | Where it shows up |
|---|---|---|
| Monitor | One thing being watched: a URL, an API endpoint, a TCP port or a heartbeat. | `monitors` table |
| Check | One attempt to reach a monitor's target, with its result. | `checks` table |
| Probe | The code that performs a check safely and measures it. | `packages/probe` |
| Target | The host and port a check connects to. | Monitor URL |
| Interval | Time between scheduled checks. | `interval_seconds` |
| Timeout | The longest a single check may take before it fails. | `timeout_ms` |
| Failure reason | Why a check failed: `dns`, `refused`, `timeout`, `tls`, `status`, `keyword` and so on. | `checks.failure_reason` |
| Threshold | How many failures (or successes) in a row change the status. | `failure_threshold`, `recovery_threshold` |
| Hysteresis | Requiring several results in a row before changing state, so the status doesn't flip on every blip. | State machine |
| Quick retry | A re-check soon after a failure, instead of waiting a full interval. | `retry_delay_seconds` |
| Status | PENDING (not yet known), UP or DOWN. Pausing is a separate flag. | `monitors.status` |
| Incident | One confirmed outage, from first failure to recovery. | `incidents` table |
| Confirmed at | When the failure threshold was reached and the alert went out. | `incidents.confirmed_at` |
| Time to detect (TTD) | Time from a real failure to the first alert. | Monitor form, section 8.3 |
| MTTR | Mean time to recovery: average incident length. | Stats |
| MTBF | Mean time between failures: up-time divided by the number of incidents. | Stats |
| Uptime | Share of observed time a monitor was not in an incident. | Stats, status pages |
| SLA, SLO | A promised (SLA) or targeted (SLO) uptime, such as 99.9%. | Stats |
| Error budget | Downtime allowed by an SLO: 99.9% over 30 days allows 43.2 minutes. | Stats |
| Latency, response time | How long a check takes, end to end. | `total_ms` |
| TTFB | Time to first byte: from start until the response headers arrive. | Section 8.2 |
| Server wait | Time between sending the request and receiving headers: the server's thinking time. | `server_ms` |
| Percentile (p50, p95, p99) | p95 = 300 ms means 95% of checks were faster than 300 ms. | Stats |
| Histogram | Counts of checks per latency range ("bucket"). Can be added together, unlike percentiles. | `latency_hist` |
| Apdex | A 0 to 1 score of how satisfying response times were for a threshold T. | Stats |
| Slow, degraded | A successful check slower than the user's limit. | `checks.slow`, `monitors.degraded` |
| Certificate (TLS) | The file that proves a site's identity for HTTPS. It expires. | SSL checks |
| SNI | The hostname the client sends during the TLS handshake so the server picks the right certificate. | Probe |
| SAN | Subject Alternative Names: the hostnames a certificate is valid for. | SSL details |
| Heartbeat | A ping a user's job sends to Watchdog; silence means trouble. Also called a dead man's switch. | M13 |
| Grace period | Extra time allowed after a heartbeat is due before it counts as missed. | M13 |
| Alert channel | A destination for alerts: an email address, a Telegram chat, a webhook. | `alert_channels` |
| Alert event | "Monitor X went down" (or recovered, or a reminder). | `alert_events` |
| Delivery | One alert event sent to one channel, with its attempts and result. | `alert_deliveries` |
| Transactional outbox | Writing what must be sent into a table in the same transaction as the change that caused it, then sending separately. | Alert pipeline |
| At-least-once | A message may be sent more than once, but never zero times. | Notifier |
| Backoff and jitter | Waiting longer after each failed attempt, with randomness so retries don't line up. | Notifier |
| SSRF | Server-side request forgery: tricking a server into requesting internal addresses. | Probe |
| DNS rebinding | A hostname that resolves to a safe address when checked and an internal one when connecting. | Probe |
| IP literal | A URL whose host is an address, such as `http://127.0.0.1/`. | Probe |
| CIDR | Notation for an address range, such as `10.0.0.0/8`. | SSRF blocklist |
| Metadata endpoint | `169.254.169.254`, where cloud servers expose their credentials. A classic SSRF target. | SSRF blocklist |
| Claim, lease | Taking a due monitor and pushing its next check time forward so no one else takes it; if the worker dies, the lease expires and it becomes due again. | Scheduler |
| `SKIP LOCKED` | A PostgreSQL option that skips rows another transaction has locked. Makes a table usable as a queue. | Scheduler, notifier |
| Schedule lag | How late a check started compared with when it was due. | Engine metric |
| Canary | A check against a known-good target, used to test Watchdog's own network. | Engine health gate |
| Partition | One slice of a big table (one day of checks), which can be dropped instantly. | `checks` |
| Rollup | A pre-computed summary (hourly, daily) of raw checks. | `check_rollups_*` |
| Retention | How long data is kept. | Jobs |
| Watermark | The latest point up to which a job has finished, such as "rolled up to 14:00 UTC". | `job_state` |
| SSE | Server-Sent Events: a one-way live stream from server to browser over HTTP. | Live dashboard |
| LISTEN/NOTIFY | PostgreSQL's built-in publish and subscribe. | Live updates, notifier wake-ups |
| Advisory lock | A named lock in PostgreSQL that isn't tied to a row; used so only one worker runs a job. | Jobs |
| Maintenance window | A planned period where alerts are silenced and downtime isn't counted. | M10 |
| Status page | A public page showing a set of monitors' health and history. | M10 |
| IDOR | Insecure direct object reference: reaching another user's data by changing an ID. | Authorization |
| CSRF | Cross-site request forgery: another site making a logged-in browser send requests. | Origin check |
| SameSite | A cookie setting that limits when browsers send cookies on cross-site requests. | Sessions |
| HMAC | A keyed hash that proves who sent a message and that it wasn't changed. | Webhook signatures, signed links |
| AES-256-GCM | Authenticated encryption used to store secrets. | Channel configs, secret headers |
| SPF, DKIM, DMARC | DNS records that prove your emails are really from your domain. | Email alerts |
| RDAP | The modern, JSON-based replacement for WHOIS. | Domain expiry (M13) |

---

## 6. Concepts to Learn Before Starting

For each concept: what you need to know, and a self-check question. You don't need all of them on day one; each milestone lists the concepts it uses. Links are in section 23.

### A. JavaScript, TypeScript and Node.js

**1. Promises and async/await**
- Know: `await`, `Promise.all` (fails fast), `Promise.allSettled` (waits for all), and that an unhandled rejection crashes a modern Node process.
- Self-check: what happens if one of ten checks in `Promise.all` throws?

**2. The event loop and the libuv thread pool**
- Know: JavaScript runs on one thread. Network I/O is asynchronous, but `dns.lookup`, file I/O, `zlib` and some `crypto` run on a small thread pool (4 threads by default).
- Self-check: why could 300 checks at once report inflated DNS times if they all use `dns.lookup`?

**3. Streams and backpressure**
- Know: readable streams, `for await` over a stream, `pipeline`, destroying a stream to stop reading.
- Self-check: how do you stop downloading a 2 GB response after 1 MB?

**4. The `node:http` request lifecycle**
- Know: `http.request` options (`agent`, `lookup`, `signal`), the `socket` event, socket `connect` and `secureConnect`, request `finish`, response `response`, `data` and `end`.
- Self-check: which event marks "response headers received"?

**5. Timers, `AbortController` and deadlines**
- Know: `setTimeout`, `clearTimeout`, `AbortSignal.timeout`, `req.destroy(error)`, and the difference between an idle timeout and a total deadline.
- Self-check: a server sends one byte every 9 seconds. Does a 10-second idle timeout ever fire?

**6. TypeScript in strict mode**
- Know: `strict`, `noUncheckedIndexedAccess`, `unknown` instead of `any`, discriminated unions, `satisfies`, type narrowing.
- Self-check: how do you model "a check either succeeded with timings or failed with a reason" so the compiler forces you to handle both?

**7. ES modules and pnpm workspaces**
- Know: `import`/`export`, `"type": "module"`, workspace packages (`workspace:*`), running scripts across packages.
- Self-check: how does `apps/api` import `packages/shared` without publishing it?

### B. Networking

**8. DNS**
- Know: A and AAAA records, CNAME chains, TTL, resolvers, `NXDOMAIN` versus temporary failures, why one name can return several addresses.
- Self-check: why is "the DNS name doesn't exist" a different failure from "DNS timed out"?

**9. TCP and TLS**
- Know: the TCP handshake; the TLS handshake; certificate chains, SNI, SAN, validity dates; why `rejectUnauthorized: false` is dangerous.
- Self-check: a certificate is valid but for `www.example.com`, and the URL is `example.com`. What fails?

**10. HTTP semantics**
- Know: methods, status classes, redirects (301, 302, 303 change POST to GET; 307 and 308 keep the method), `Location`, `Content-Encoding`, `Content-Type` and charset, HEAD.
- Self-check: after a redirect to a different host, should you still send the user's `Authorization` header?

**11. IP addressing and CIDR**
- Know: IPv4 and IPv6 notation, CIDR ranges, private and special-purpose ranges, IPv4-mapped IPv6 (`::ffff:1.2.3.4`).
- Self-check: is `100.64.1.1` a public address?

**12. SSRF and DNS rebinding**
- Know: why a URL fetcher must resolve names itself, check every address, connect to the checked address, and re-check every redirect hop.
- Self-check: why is checking the hostname string against a list of "bad names" not enough?

### C. Backend web

**13. Express 5**
- Know: middleware order, routers, error-handling middleware, that rejected promises in handlers reach the error handler automatically, the new route syntax (`/*splat`, `{/:optional}`).
- Self-check: why must Better Auth's handler be mounted before `express.json()`?

**14. Cookies, sessions, CSRF and Origin checks**
- Know: `HttpOnly`, `Secure`, `SameSite=Lax`, session cookies versus tokens, and checking the `Origin` header on state-changing requests.
- Self-check: what does `SameSite=Lax` stop, and what does it not stop?

**15. Validation with Zod**
- Know: schemas, `safeParse`, transforms, discriminated unions, sharing schemas between browser and server.
- Self-check: why validate on the server even if the form already validated?

**16. Authorization and multi-tenancy**
- Know: every query on user data includes `user_id`; return 404 for other users' resources.
- Self-check: a route loads a monitor by ID and checks the owner afterwards. What's a safer pattern?

**17. Rate limiting**
- Know: fixed and sliding windows, token buckets, limiting by user and by IP, what to return (429 with `Retry-After`).
- Self-check: why should the heartbeat endpoint be rate-limited per token, not only per IP?

**18. Server-Sent Events**
- Know: `text/event-stream`, event format, automatic reconnection, keep-alive comments, proxies that buffer.
- Self-check: why is SSE enough here, instead of WebSockets?

### D. PostgreSQL

**19. Transactions, isolation and row locks**
- Know: READ COMMITTED, `SELECT ... FOR UPDATE`, lost updates, short transactions.
- Self-check: why must "insert the incident" and "write the alert" be in the same transaction?

**20. PostgreSQL as a queue**
- Know: `FOR UPDATE SKIP LOCKED`, claiming rows with `UPDATE ... RETURNING`, leases that expire.
- Self-check: two workers claim due monitors at the same moment. Why don't they get the same ones?

**21. LISTEN/NOTIFY**
- Know: `NOTIFY` inside a transaction is delivered only on commit; payloads are small; notifications are not stored (a disconnected listener misses them).
- Self-check: why use NOTIFY to wake the notifier but never as the only record of an alert?

**22. Advisory locks**
- Know: `pg_try_advisory_xact_lock(key)` lets one process run a job while others skip it.
- Self-check: what happens to a transaction-level advisory lock if the process crashes?

**23. Table partitioning and retention**
- Know: range partitioning by time, creating partitions ahead, dropping old ones, why the primary key must include the partition column.
- Self-check: why is `DROP TABLE checks_20260901` far cheaper than `DELETE FROM checks WHERE ...`?

**24. Time-series SQL**
- Know: `count(*) FILTER (WHERE ...)`, `percentile_cont`, `width_bucket`, `date_trunc(..., 'UTC')`, `generate_series`, `AT TIME ZONE`.
- Self-check: India is UTC+5:30. Does an hour that starts at 10:00 UTC start on the hour in IST?

**25. Indexes and EXPLAIN**
- Know: B-tree and partial indexes, composite index order, `EXPLAIN ANALYZE`.
- Self-check: which index serves "the latest 100 checks of monitor X"?

**26. Migrations**
- Know: versioned schema changes applied in order and never edited afterwards.
- Self-check: how do you fix a mistake in a migration that already ran in production?

### E. Reliability

**27. State machines and hysteresis**
- Know: states, transitions, guards; pure functions that are easy to test.
- Self-check: what stops a flapping site from sending an alert every five minutes?

**28. Transactional outbox, at-least-once delivery and deduplication**
- Know: the dual-write problem, outbox rows, unique constraints as a safety net, delivery IDs receivers can use to ignore duplicates.
- Self-check: the worker sends a Telegram message and crashes before marking it sent. What happens next?

**29. Retries, exponential backoff and jitter**
- Know: which errors are retryable (timeouts, 5xx, 429) and which are permanent (most 4xx); honouring `Retry-After`.
- Self-check: why add jitter to retry delays?

**30. Percentiles, histograms, SLOs, error budgets and Apdex**
- Know: why averages hide outliers, why percentiles can't be averaged, how fixed-bucket histograms fix that.
- Self-check: hour A has p95 = 200 ms and hour B has p95 = 2,000 ms. Is the two-hour p95 1,100 ms?

**31. Graceful shutdown**
- Know: `SIGTERM`, stop taking new work, finish in-flight work with a time limit, close pools, exit.
- Self-check: what happens to a claimed check if the worker is killed with `SIGKILL`?

### F. Frontend

**32. React fundamentals**
- Know: components, props, state, hooks, effects and their cleanup, lists and keys, controlled forms.
- Self-check: why is fetching data inside `useEffect` usually the wrong tool?

**33. Server state with TanStack Query**
- Know: queries, query keys, mutations, invalidation, polling with `refetchInterval`.
- Self-check: an SSE event says monitor X changed. Which queries do you invalidate?

**34. React Router framework mode**
- Know: route modules, `ssr: false`, `prerender` for selected paths, the SPA fallback file.
- Self-check: which pages should be pre-rendered, and which should be SPA-only?

**35. Accessible UI basics**
- Know: semantic HTML, labels, focus order, contrast, never colour alone for status.
- Self-check: how does a colour-blind user tell UP from DOWN on your dashboard?

### G. Security and operations

**36. Encryption at rest and signatures**
- Know: AES-256-GCM (random IV, auth tag, associated data), key IDs for rotation, HMAC-SHA256 with timestamps, constant-time comparison.
- Self-check: why must a GCM IV never repeat with the same key?

**37. Email deliverability**
- Know: SPF, DKIM, DMARC, separate sending subdomains, bounces and complaints.
- Self-check: why might your alert emails land in spam even though sending "worked"?

**38. Docker, Docker Compose and Caddy**
- Know: images, multi-stage builds, volumes, networks, health checks, reverse proxying, automatic HTTPS.
- Self-check: why serve the web app and the API from the same domain?

### H. Testing

**39. Vitest, Supertest and Testcontainers**
- Know: unit tests, fake timers, HTTP tests against an Express app, a real PostgreSQL in Docker for integration tests.
- Self-check: why test SSRF rules against a real local server rather than mocking `http.request`?

**40. Load testing and chaos engineering**
- Know: open versus closed load models, percentiles, a written hypothesis, one fault at a time.
- Self-check: what is Watchdog's "steady state" during a chaos experiment?

---

## 7. Features

"Confidence" is how sure we are that the result is right in real-world use, not just that it can be built. Section 8 explains how each measurement works.

### 7.1 Built in this plan

**Availability**

| Feature | What it tells the user | Confidence | Milestone |
|---|---|---|---|
| Up or down by HTTP status | Is the site answering correctly? Expected codes as a list or ranges (`200`, `2xx`). | ~99% | M5 |
| Failure reasons | Why it failed: DNS, refused, timeout, TLS, status, keyword, JSON and so on, in plain language. | ~99% | M1, M5 |
| Quick retries and thresholds | Few false alarms: several failures in a row before DOWN. | ~99% | M6 |
| Incidents | When it broke, when it recovered, how long, why. | ~99% | M6 |
| Failure snapshot | What the failing response looked like: status, headers, first 2 KB of the body. | ~95% | M6 |
| Uptime and error budget | "99.95% this month, 22 of 43 minutes of budget used." | ~98% | M8 |
| MTTR and MTBF | How fast problems get fixed and how often they happen. | ~98% | M8 |
| Time to detect | "You'll know within about 7 minutes", shown while editing a monitor. | Exact formula | M0, M9 |

**Performance**

| Feature | What it tells the user | Confidence | Milestone |
|---|---|---|---|
| Response time | Total time per check, measured from our server's location. | ~99% | M5 |
| Latency breakdown | DNS, connect, TLS, server wait and download per check: where the time goes. | ~95% | M1, M5 |
| Percentiles | p50, p95, p99 over any range. | ~95% (needs enough samples) | M8 |
| Apdex | One 0 to 1 satisfaction score for a chosen threshold. | ~95% | M8 |
| Slow alerts | "Slower than 2 s for 3 checks in a row." | ~95% | M6 |
| Response size | Bytes received; sudden drops often mean an error page. | ~98% | M5 |

**Content and API correctness**

| Feature | What it tells the user | Confidence | Milestone |
|---|---|---|---|
| Method, headers, body | Checks APIs properly: GET, HEAD, POST, PUT, PATCH, DELETE; secret headers encrypted. | ~99% | M4, M5 |
| Keyword present or absent | "Add to cart" is on the page; "Fatal error" isn't. Raw HTML only. | ~97% | M5 |
| JSON field assertions | `data.status` equals `"ok"`, `items` has a length above 0. | ~97% | M5 |
| Redirect checks | Follow up to N hops, record the chain, assert the final URL (for example http to https). | ~97% | M5 |
| HEAD fallback | Retry with GET once if a server rejects HEAD, and remember. | ~98% | M5 |
| JSON Schema validation | The whole response matches a schema. | ~90% | M13 |
| Header assertions | `content-type` contains `application/json`, a header equals a value. | ~97% | M13 |
| Regex match | Pattern on the body, using a safe regex engine. | ~95% | M13 |

**Security and trust**

| Feature | What it tells the user | Confidence | Milestone |
|---|---|---|---|
| Certificate validity | Expired, wrong host, untrusted chain: the check fails with the reason. | ~99% | M1, M5 |
| Certificate expiry alerts | Warnings at 14, 7, 3 and 1 days (30 optional), once per threshold. | ~98% | M6 |
| Certificate details | Issuer, valid dates, hostnames, TLS version. | ~98% | M5 |
| Security headers grade | A to F for HSTS, CSP, nosniff, frame protection, referrer and permissions policies, cookie flags. | ~90% (grading is opinionated) | M13 |
| Domain expiry | Registration expiry date from RDAP. | ~65% (some country domains lack RDAP) | M13 |

**Jobs, network and alerts**

| Feature | What it tells the user | Confidence | Milestone |
|---|---|---|---|
| Heartbeats | "The nightly backup didn't ping us." Start and fail pings, duration, grace. | ~95% | M13 |
| TCP port check | A port accepts connections, and how fast. | ~90% | M13 |
| Email, Telegram, Discord, Slack, signed webhook | Alerts where the user already is. | ~95% (email needs SPF, DKIM, DMARC) | M7 |
| Channel verification and health | Every channel proven by a test message; failing channels flagged loudly. | ~99% | M7 |
| Reminders and acknowledge | Repeat while down until acknowledged. | ~99% | M6, M7 |
| Summaries and rate limits | One summary instead of fifty messages when a hosting provider fails. | ~95% | M7 |
| "Was this alert useful?" | Signed one-click feedback to tune false alarms. | n/a | M7 |
| Web push (installable web app) | Phone notifications without a native app. | ~90% (iOS needs the app added to the home screen) | M13 |

**Product**

| Feature | What it does | Milestone |
|---|---|---|
| Plans and quotas | Monitor limits, minimum interval, channel types per plan, stored in the database. | M3, M4 |
| Test now | Run a check before saving and see the full result. | M4, M9 |
| Live dashboard | Status changes appear instantly without refreshing. | M9 |
| Monitor detail | Charts for response time, phase breakdown, uptime bars, incidents, check log, certificate. | M9 |
| Maintenance windows | Silence alerts and exclude planned downtime. | M10 |
| Status pages and badges | Public uptime page per user; SVG badges for READMEs. | M10 |
| Landing, pricing, services, bot info, legal pages | Pre-rendered pages that sell the services and explain the bot. | M10 |
| Admin panel | Users, plans, disabling accounts, system health, feedback. | M11 |
| Self-monitoring | Watchdog is watched from outside and alerts its owner. | M11 |

### 7.2 Later (section 20)

Multi-region confirmation, DNS record monitoring, content change detection, multi-step API flows, Core Web Vitals, browser checks, malware and blocklist checks, mail server checks, WebSocket and gRPC checks, a real-user monitoring snippet, a server agent, teams, a public API with keys, a paid plan with billing, WhatsApp and SMS alerts, status page subscriptions and custom domains, a native mobile app, anomaly alerts.

---

## 8. How Each Measurement Works

### 8.1 Two clocks

- **Durations** (DNS time, total time) use `performance.now()`. It is monotonic: it never jumps when the system clock is corrected, so a duration can't come out negative or wildly wrong.
- **Timestamps** (when a check ran, when an incident started) use the wall clock (`new Date()`), stored as `TIMESTAMPTZ` in UTC.
- Every number is **measured from the server's location**. A server in Bangalore sees an Indian site faster than a visitor in London would. The UI says "measured from Bangalore" (or wherever the server is).

### 8.2 Latency, phase by phase

The probe (M1) records a timestamp at each point of a request:

| Mark | Recorded when |
|---|---|
| `start` | Just before the request is created |
| `dnsStart`, `dnsEnd` | Around the DNS lookup, inside the probe's own lookup function |
| `connect` | The socket's `connect` event: TCP handshake done |
| `tls` | The socket's `secureConnect` event: TLS handshake done (HTTPS only) |
| `sent` | The request's `finish` event: headers and body handed to the operating system |
| `headers` | The request's `response` event: status line and headers received |
| `end` | The response body finished (or the size cap was reached) |

| Phase | Formula | What it means |
|---|---|---|
| DNS | `dnsEnd − dnsStart` | Looking up the name. Zero for IP-address URLs. |
| Connect | `connect − dnsEnd` (or `− start` without DNS) | TCP handshake: roughly one network round trip. |
| TLS | `tls − connect` | Certificate exchange and key agreement. |
| Server wait | `headers − sent` | The server's thinking time. Usually the most useful number for users. |
| TTFB | `headers − start` | Everything until the first response byte. |
| Download | `end − headers` | Transferring the body. |
| Total | `end − start` | What the user sees as "response time". |

**Rules that keep the numbers honest**

1. **A new connection every check.** `agent: false` and `Connection: close`, so every check pays DNS, TCP and TLS like a first-time visitor. With reused connections, the phases read zero and totals jump around.
2. **DNS through c-ares, not the thread pool.** Node's default `dns.lookup` runs on libuv's small thread pool. With hundreds of checks in flight, lookups queue there and DNS times look worse than they are. The probe uses `dns.promises.Resolver` (asynchronous, no thread pool). Note that the operating system or Docker's DNS server may still cache answers.
3. **One deadline for the whole check, across all redirect hops.** A server trickling one byte every few seconds can't keep a check alive forever.
4. **Redirects are followed by hand**, one request per hop, so each hop is timed and security-checked. The stored breakdown is for the final hop; `total_ms` covers all hops.
5. **Bodies are capped** (1 MB after decompression). Download time then covers only what was read; the check records that the body was truncated.
6. **HTTP/1.1 only.** `node:http` doesn't speak HTTP/2. Every server still supports HTTP/1.1, so results are valid, but timings can differ slightly from a browser using HTTP/2.
7. **Don't measure while overloaded.** If the worker's CPU or event loop is saturated, every timing is inflated. The worker reports event-loop delay (M11), and load tests (M14) find the safe concurrency.

### 8.3 Time to detect

How long, at worst, between a site failing and the first alert:

```text
worst case ≈ interval + (failure_threshold − 1) × (retry_delay + timeout) + timeout + alert delivery time
```

With the defaults (300 s interval, threshold 3, 30 s retry delay, 10 s timeout): 300 + 2 × 40 + 10 = **390 s ≈ 6.5 minutes**, plus a few seconds to deliver. The best case is when the site fails just before a check: about 90 seconds.

This lives in `packages/shared` as `worstCaseDetectSeconds()` and is shown live in the monitor form: lowering the threshold or the interval makes the number drop, which explains the trade-off between speed and false alarms better than any help text.

### 8.4 Uptime and error budget

Uptime is **time-based**, computed from incidents, not from counting checks:

```text
observed time = the chosen window, starting no earlier than the monitor's creation,
                minus paused periods, minus maintenance windows
downtime      = the parts of incidents (start → end, or → now if still open) inside observed time
uptime        = 1 − downtime ÷ observed time
```

Counting checks ("288 of 290 checks passed") is wrong in both directions: quick retries add extra failed checks, and a long outage still produces only one check per interval.

Error budget is the downtime an uptime target allows:

| Target over 30 days | Allowed downtime |
|---|---|
| 99% | 432 min (7.2 h) |
| 99.5% | 216 min (3.6 h) |
| 99.9% | 43.2 min |
| 99.95% | 21.6 min |
| 99.99% | 4.3 min |

The dashboard shows, for example, "12 of 43 minutes used this month" for a 99.9% target the user picks.

**Time zones:** a "day" is a day in the viewer's time zone. Uptime is computed from exact incident timestamps, so it works for IST (UTC+5:30) and any other zone.

### 8.5 Percentiles

- **Up to 30 days:** computed exactly from raw checks with PostgreSQL's `percentile_cont`, using successful checks only (failed checks are often timeouts and would distort latency).
- **Longer ranges:** raw checks are gone, so each hourly rollup stores a **latency histogram**: counts of successful checks per bucket. Histograms from many hours add up; percentiles don't.

Bucket upper bounds in milliseconds (14 buckets, the last one open-ended):

```text
50, 100, 200, 300, 500, 750, 1000, 1500, 2000, 3000, 5000, 10000, 30000, ∞
```

To read p95 from a histogram: walk the buckets adding counts until the running total reaches 95% of all counts, then interpolate inside that bucket. Example: 1,000 checks, 930 at or below 300 ms, 40 in the 300 to 500 ms bucket. The 950th check falls (950 − 930) ÷ 40 = 50% of the way into that bucket: 300 + 0.5 × 200 = **400 ms**. The answer is an estimate whose accuracy depends on the bucket width.

**Enough data:** at a 5-minute interval a day has only 288 checks, so p99 rests on about 3 checks. Show p99 only for windows with at least 1,000 samples, and p95 with at least 100.

### 8.6 Apdex

The user picks a threshold T (default 500 ms):

| Result | Counts as |
|---|---|
| Successful, at most T | Satisfied |
| Successful, above T and at most 4T | Tolerating |
| Slower than 4T, or failed | Frustrated |

```text
Apdex = (satisfied + tolerating ÷ 2) ÷ total
```

Example with T = 500 ms over 1,000 checks: 900 satisfied, 60 tolerating, 40 frustrated → (900 + 30) ÷ 1,000 = **0.93**. Conventional ratings: 0.94 and above excellent, 0.85 to 0.93 good, 0.70 to 0.84 fair, 0.50 to 0.69 poor, below 0.50 unacceptable.

### 8.7 MTTR and MTBF

```text
MTTR = average of (resolved_at − started_at) over resolved incidents in the window
MTBF = (observed time − downtime) ÷ number of incidents in the window
```

Hide MTBF when there are fewer than two incidents; one number from one event means little.

### 8.8 Certificates

- Read from the TLS handshake on every HTTPS check: valid-from and valid-to dates, issuer, hostnames (SAN), TLS version, SHA-256 fingerprint.
- **Invalid certificates fail the check** (reason `tls`), because the probe always verifies certificates. Node's error codes give the detail: `CERT_HAS_EXPIRED`, `ERR_TLS_CERT_ALTNAME_INVALID` (wrong hostname), `DEPTH_ZERO_SELF_SIGNED_CERT`, `UNABLE_TO_VERIFY_LEAF_SIGNATURE` (missing intermediate certificate) and others.
- **Expiry alerts:** days left = whole days until valid-to. Alerts fire once when crossing each threshold at or below the user's warning setting (default 14): 14, 7, 3, 1 (and 30 if the setting is 30). When the certificate is renewed and days left jumps back up, the thresholds reset.

### 8.9 Slow and degraded

A check is **slow** when it succeeded but `total_ms` is above the monitor's slow threshold. After N slow checks in a row (default 3), the monitor is marked **degraded** and, if the user enabled it, one "slow" alert is sent. The next fast success clears the flag. Slow checks are still successes: they never open a DOWN incident.

### 8.10 Keyword and JSON checks

**Keyword**
- The body (first 1 MB after decompression) is decoded using the charset from `Content-Type` (UTF-8 if missing or unknown).
- Case-insensitive substring by default, with an option for exact case.
- Modes: must be present, or must be absent ("Fatal error" must not appear).
- Text added by JavaScript after the page loads isn't in the raw HTML. The UI says so.

**JSON assertions**
- The body must parse as JSON, otherwise the check fails with reason `json`.
- Paths use dot and bracket syntax: `data.items[0].status`. A small resolver walks the parsed value using only the object's own keys. No `eval`, no library that evaluates expressions.
- Operators: `eq`, `neq`, `gt`, `gte`, `lt`, `lte` (numbers), `exists`, `not_exists`, `contains` (string or array), `type` (string, number, boolean, null, array, object), `length_gt` (strings and arrays).

### 8.11 Failure reasons

| Reason | What happened | How it is detected | What the user reads |
|---|---|---|---|
| `blocked_target` | Scheme, port or address not allowed | SSRF guard | "This address isn't allowed (private, local or reserved network)." |
| `dns` | Name not found, or DNS failed | `ENOTFOUND`, `ENODATA`, `ESERVFAIL`, `ETIMEOUT` | "The domain name couldn't be resolved." |
| `refused` | Nothing listening on the port | `ECONNREFUSED` | "The server refused the connection." |
| `unreachable` | No network route | `EHOSTUNREACH`, `ENETUNREACH` | "The server couldn't be reached." |
| `connect_timeout` | No TCP or TLS connection before the deadline | Deadline hit before `connect`, or `ETIMEDOUT` | "Connecting to the server timed out." |
| `timeout` | Connected, but the response didn't complete in time | Deadline hit after `connect` | "The server didn't respond within 10 seconds." |
| `reset` | Connection dropped mid-way | `ECONNRESET`, `EPIPE` | "The server dropped the connection." |
| `tls` | Certificate or handshake problem | TLS error codes (section 8.8) | "The HTTPS certificate isn't valid: it expired on 12 Oct." |
| `protocol` | Malformed HTTP or broken compression | `HPE_*` codes, decompression errors | "The server sent an invalid response." |
| `too_many_redirects`, `redirect_loop` | Redirect limit hit, or a URL repeated | Redirect follower | "Too many redirects (more than 5)." |
| `status` | Unexpected status code | Rules | "Expected 2xx, got 503 Service Unavailable." |
| `keyword` | Text missing (or present when it must not be) | Rules | "The text 'Add to cart' wasn't found." |
| `json` | Not JSON, or an assertion failed | Rules | "data.status was 'degraded', expected 'ok'." |
| `assertion` | Final URL or header assertion failed | Rules | "Ended at http://shop.example.in, expected https://shop.example.in." |
| `heartbeat_missed` | No ping before the deadline (M13) | Engine | "No ping received since 02:00." |
| `heartbeat_failed` | The job reported failure through `/fail` (M13) | Heartbeat endpoint | "The job reported a failure: disk full." |
| `engine_network` | Watchdog's own network failed (canaries) | Health gate | Not counted against the user's monitor. |
| `unknown` | Anything else | Fallback | "The check failed: <short message>." |

### 8.12 Watchdog's own numbers

| Metric | Definition | Target to start with |
|---|---|---|
| Schedule lag | Actual check start − time it was due | p95 under 5 s |
| Alert latency | Delivery sent − incident confirmed | p95 under 10 s |
| Event-loop delay | How late the worker's timers fire | p99 under 100 ms |
| Outbox backlog | Deliveries pending or sending | Near 0; oldest under 1 min |
| Delivery success rate | Sent ÷ attempted, per channel type | Above 99% |
| Stale results | Results discarded because the claim changed | Low; spikes mean slow checks or edits |
| Canary health | Share of canary checks succeeding | 100% |

Section 15 (M11 and M14) builds and measures these.

---

## 9. Architecture

### 9.1 Components

```text
                Browser: React app, status pages, badges in READMEs
                                     |
                                   HTTPS
                                     v
+----------------------------------------------------------------------+
| Caddy: automatic HTTPS, static files, reverse proxy                   |
|   /            -> pre-rendered pages and the SPA (apps/web build)      |
|   /api/*, /hb/*, /badge/*  -> api:3000                                 |
+-----------------------------------+----------------------------------+
                                    |
                                    v
+-----------------------------------------------+    LISTEN monitor_events
| API: Express 5 (apps/api)                      |<------------------------+
| auth, monitors, channels, stats, live events,  |                         |
| status pages, heartbeat pings, admin           |                         |
| Never requests user-supplied URLs.             |                         |
+-----------------------+------------------------+                         |
                        | SQL                                              |
                        v                                                  |
+-----------------------------------------------+   NOTIFY (on commit)    |
| PostgreSQL                                     |-------------------------+
| users, monitors (also the schedule), checks    |
| (daily partitions), incidents, alert outbox,   |
| rollups, test runs, status pages               |
+-----------------------+------------------------+
                        ^ claim with SKIP LOCKED, write results and alerts
                        |
+-----------------------+----------------------------------------------+
| Worker (apps/worker): one process, three roles                        |
|  engine:   scheduler -> probe -> rules -> state machine -> outbox      |
|  notifier: outbox -> email, Telegram, Discord, Slack, webhooks         |
|  jobs:     partitions, rollups, retention, reminders, doctor           |
+-------------+-----------------------------------+--------------------+
              | through the probe only            | SMTP, provider APIs
              v                                   v
      Target sites and APIs                Email provider, Telegram,
      (the public internet)                Discord, Slack, user webhooks
```

| Process | What it does | How it scales later |
|---|---|---|
| Caddy | HTTPS, serves the web build, forwards API paths | One is plenty |
| API | Auth, CRUD, stats, SSE, public pages' data, heartbeat pings | More instances once rate limits and SSE fan-out move to shared storage (section 20) |
| Worker, engine role | Claims due monitors, runs checks and test runs, applies results | More instances: `SKIP LOCKED` keeps them from taking the same work |
| Worker, notifier role | Sends alert deliveries and channel tests, links Telegram chats | More instances: `SKIP LOCKED`; the Telegram poller runs on one leader |
| Worker, jobs role | Scheduled maintenance jobs | Any number: an advisory lock lets one run each job |
| PostgreSQL | Source of truth, schedule, queue, outbox, pub/sub | Bigger machine, then read replicas, then section 20 |

The worker starts the roles listed in `WORKER_ROLES` (default `engine,notifier,jobs`), so the same image can later run as separate containers.

### 9.2 Life of a check

```text
Engine                                  PostgreSQL                         Target
  |-- claim due monitors (SKIP LOCKED) -->| next_check_at = now + lease,
  |<-- monitors, due_at, claim_id --------|   claim_id = new random id
  |
  |-- probe: resolve name, verify every address, connect, TLS, request ------->|
  |<------------------------------------------ status, headers, body, timings --|
  |-- rules: status, keyword, JSON, slow  -> outcome
  |
  |-- BEGIN ------------------------------>|
  |-- lock monitor WHERE claim_id = ours ->| no row: edited or re-claimed -> ROLLBACK, discard
  |-- insert check row ------------------->|
  |-- transition(state, outcome)  (pure function, no I/O)
  |-- open or resolve incident ----------->|
  |-- insert alert event + deliveries ---->|  (the outbox)
  |-- update counters, status, next_check_at, claim_id = NULL
  |-- NOTIFY monitor_events, NOTIFY alerts |
  |-- COMMIT ----------------------------->|  notifications are delivered now
```

### 9.3 Life of an alert

```text
Notifier                                 PostgreSQL                  Provider
  |<-- woken by NOTIFY alerts (or a 5 s poll)
  |-- claim due deliveries (SKIP LOCKED) ->| status 'sending', locked_until = now + 60 s
  |-- group by channel, decrypt config, apply rate limit, build summary if many
  |-- send ------------------------------------------------------------------->|
  |<----------------------------------------------------------------- 200 OK ---|
  |-- mark sent, record latency ---------->|
  |   retryable error (timeout, 5xx, 429) -> back to 'pending', next_attempt_at = now + backoff
  |   permanent error (most 4xx)          -> 'failed'; channel failure count + 1
  |   3 failures in a row                 -> channel 'broken', owner told by email and banner
```

If the notifier dies after sending but before marking, the lock expires and the delivery is retried: the message may arrive twice. That window is tiny, and webhooks carry a delivery ID so receivers can drop duplicates. This is at-least-once delivery, by design.

### 9.4 Monitor states

```text
                 first success
   +---------+ ------------------> +----+
   | PENDING |                     | UP | <-------------------------+
   +---------+                     +----+                           |
        |                            | failures in a row             | successes in a row
        | failures in a row          | >= failure_threshold          | >= recovery_threshold
        | >= failure_threshold       v                               |
        +----------------------> +------+                            |
                                 | DOWN | ---------------------------+
                                 +------+
   Flags beside the state (not states): is_paused, degraded (slow), suspended (by admin or plan)
```

Rules:

- One failure never changes the state. It increments the failure counter, remembers when the streak started, and schedules a **quick retry**.
- DOWN when failures in a row reach `failure_threshold`. The incident's start is the **first** failure of the streak.
- While DOWN, a success schedules a quick retry too, to confirm recovery fast.
- UP again when successes in a row reach `recovery_threshold`. The incident's end is the **first** success of that streak.
- Pausing stops checks and alerts but keeps the last status. Resuming resets the counters and checks immediately.
- Editing a monitor's target or rules resets the counters and checks immediately; any in-flight result is discarded.
- PENDING goes straight to UP on the first success.

### 9.5 Guarantees

These must always hold. Tests prove them, and the doctor job (M11) checks them in production.

1. **Only the worker's probe requests user-supplied addresses,** and every request and redirect hop passes the SSRF guard.
2. **A monitor has at most one open incident.** Enforced by a partial unique index.
3. **An incident has at most one "down" and one "recovered" event, and an event has at most one delivery per channel.** Enforced by unique indexes.
4. **A status change, its incident change and its alert rows commit together,** or not at all.
5. **Only the current claim may apply a result.** Results for edited, paused or re-claimed monitors are discarded.
6. **"Recovered" is sent only for incidents whose "down" was sent.**
7. **Paused and maintenance time never count as downtime;** maintenance also silences alerts.
8. **Incidents start at the first failed check and end at the first good check of the recovery streak.**
9. **Rollups are idempotent,** and a day of raw checks is dropped only after all its hours are rolled up.
10. **Secrets are encrypted at rest, never returned in full, never logged.**
11. **A channel that keeps failing is marked broken,** and its owner is told through another route.
12. **When Watchdog's own network is unhealthy, network-type failures don't count toward thresholds.**

### 9.6 Key design decisions

| Decision | Why | Alternative considered |
|---|---|---|
| PostgreSQL is the source of truth, the schedule and the queue | One system to run and back up; claims, results and alerts can share one transaction | pg-boss or BullMQ: an extra write per check (pg-boss) or an extra service (Redis) with no benefit at launch scale |
| A worker separate from the API | A slow or hung check can never slow the dashboard; the worker can sit on a restricted network | Checks inside the API process |
| Only the worker fetches user URLs, including "Test now" | One code path to secure, test and isolate | Letting the API run test checks directly |
| State changes, not raw checks, trigger alerts | No alert per failed check | Alerting on each failure |
| Alerts through an outbox in the same transaction | A state change and its alert can never disagree | Sending from the engine directly (lost alerts on crash) |
| Claims with a lease and a `claim_id` | Crashed workers' checks come back automatically; stale results are recognised | Locking the row for the whole check (long transactions) |
| `transition()` is a pure function | Every rule is unit-testable without a database | Logic spread across SQL updates |
| Daily partitions, hourly and daily rollups, histograms | Fast retention, cheap long-range charts, correct percentiles | One big table with `DELETE` |
| SSE fed by LISTEN/NOTIFY | Live updates without Redis or WebSockets | Polling every few seconds; WebSockets |
| Same-origin deployment behind Caddy | First-party cookies, no CORS, automatic HTTPS | Static site on a CDN and API on another domain |
| Better Auth | Email verification, reset, OAuth and session storage done well, on our own Postgres | Hand-rolled auth; hosted auth services |
| Kysely with SQL migrations | Typed queries, readable SQL for partitions and time series | An ORM that hides SQL |
| Plans stored in a table | Limits change without a redeploy | Hard-coded constants |
| Engine health gate (canaries) | Watchdog's own outage doesn't become thousands of false alerts | Trusting every failure |

### 9.7 Security boundaries

- **Untrusted input:** every URL, header, body, regex, JSON path, webhook URL and status page text from users.
- **Outbound requests to user-controlled addresses:** only `packages/probe`, only from the worker. An ESLint rule stops other packages importing it.
- **Network isolation (production):** the worker runs in its own Docker network that can reach the database and the internet but not other internal services, and the server has no cloud metadata service exposed (or, on AWS, IMDSv2 with a hop limit of 1).
- **Secrets:** channel configs and secret headers are encrypted with AES-256-GCM; keys come from environment variables and are backed up separately from database backups.
- **Tenancy:** every query on user data includes the user ID; other users' resources return 404.

---

## 10. Data Model

### 10.1 Overview

```text
"user" (Better Auth) 1---1 profiles *---1 plans
   |
   +---* monitors 1---* checks (daily partitions, no foreign key)
   |        |    1---* check_rollups_hourly, check_rollups_daily
   |        |    1---* incidents 1---* alert_events 1---* alert_deliveries *---1 alert_channels
   |        |    *---* alert_channels (through monitor_channels)
   |        |    1---* monitor_pauses
   |        +---* status_page_monitors *---1 status_pages
   +---* alert_channels
   +---* test_runs
   +---* maintenance_windows

standalone: job_state, audit_log, feedback, blocked_hosts, contact_messages,
            telegram_link_codes, heartbeat_pings, domain_status, security_scans
```

Naming: tables and columns in `snake_case`. Better Auth's own tables use its default names (`"user"`, `session`, `account`, `verification`) with camelCase columns such as `"userId"`. `user` is a reserved word in PostgreSQL, so it always needs double quotes in SQL.

### 10.2 How migrations work here

Migrations live in `packages/db/src/migrations/` as TypeScript files that run plain SQL through Kysely, one file per milestone. A small index file lists them so the migration runner can be bundled:

```ts
// packages/db/src/migrations/0001_plans_and_job_state.ts
import { sql, type Kysely } from 'kysely';

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    CREATE TABLE plans ( ... );
  `.execute(db);
}
```

```ts
// packages/db/src/migrations/index.ts
import type { Migration } from 'kysely';
import * as m0001 from './0001_plans_and_job_state';
import * as m0002 from './0002_auth';
// ...one line per migration, in order

export const migrations: Record<string, Migration> = {
  '0001_plans_and_job_state': m0001,
  '0002_auth': m0002,
};
```

Rules: never edit a migration after it has run anywhere; fix things with a new one. Every file below goes in its own migration. Only the SQL is shown.

### 10.3 `0001_plans_and_job_state` (M2)

```sql
CREATE TABLE plans (
  id                    TEXT PRIMARY KEY,
  name                  TEXT NOT NULL,
  max_monitors          INT  NOT NULL CHECK (max_monitors >= 0),
  min_interval_seconds  INT  NOT NULL CHECK (min_interval_seconds >= 30),
  max_status_pages      INT  NOT NULL CHECK (max_status_pages >= 0),
  channel_types         TEXT[] NOT NULL,
  raw_retention_days    INT  NOT NULL,
  rollup_retention_days INT  NOT NULL,
  updated_at            TIMESTAMPTZ NOT NULL DEFAULT now()
);

INSERT INTO plans (id, name, max_monitors, min_interval_seconds, max_status_pages,
                   channel_types, raw_retention_days, rollup_retention_days)
VALUES ('free', 'Free', 20, 300, 1,
        ARRAY['email', 'telegram', 'discord', 'slack', 'webhook', 'push'], 30, 365);

-- Small key-value store for jobs: rollup watermarks, last run times.
CREATE TABLE job_state (
  name       TEXT PRIMARY KEY,
  value      JSONB NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
```

The free plan launches with 20 monitors at a 5-minute minimum. Raise it after load tests (M14) by updating one row.

### 10.4 `0002_auth` (M3)

Generated by Better Auth's CLI (`generate` command), reviewed, then pasted into this migration. Expect these tables: `"user"` (id, name, email, "emailVerified", image, "createdAt", "updatedAt"), `session`, `account` (also holds the password hash for email sign-ins), `verification`, and `"rateLimit"` if database-backed rate limiting is enabled. IDs are text.

### 10.5 `0003_profiles_and_audit` (M3)

```sql
CREATE TABLE profiles (
  user_id         TEXT PRIMARY KEY REFERENCES "user" (id) ON DELETE CASCADE,
  plan_id         TEXT NOT NULL DEFAULT 'free' REFERENCES plans (id),
  role            TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('user', 'admin')),
  timezone        TEXT NOT NULL DEFAULT 'UTC',
  disabled_at     TIMESTAMPTZ,
  disabled_reason TEXT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE audit_log (
  id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  actor_id    TEXT,
  action      TEXT NOT NULL,
  target_type TEXT NOT NULL,
  target_id   TEXT NOT NULL,
  request_id  TEXT,
  details     JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX audit_log_target_idx ON audit_log (target_type, target_id);
CREATE INDEX audit_log_created_idx ON audit_log (created_at DESC);
```

The time zone is set from the browser (`Intl.DateTimeFormat().resolvedOptions().timeZone`) on first login.

### 10.6 `0004_monitors_and_test_runs` (M4)

```sql
CREATE TABLE monitors (
  id                    UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id               TEXT NOT NULL REFERENCES "user" (id) ON DELETE CASCADE,
  name                  TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 100),
  type                  TEXT NOT NULL CHECK (type IN ('http', 'tcp', 'heartbeat')),
  url                   TEXT,
  target_host           TEXT,                 -- lower-case host, for per-target caps
  config                JSONB NOT NULL DEFAULT '{}'::jsonb,   -- type-specific, validated by Zod
  secrets_encrypted     TEXT,                 -- encrypted JSON of secret header values

  -- schedule and tolerance
  interval_seconds      INT NOT NULL CHECK (interval_seconds >= 30),
  timeout_ms            INT NOT NULL DEFAULT 10000 CHECK (timeout_ms BETWEEN 1000 AND 30000),
  failure_threshold     INT NOT NULL DEFAULT 3 CHECK (failure_threshold BETWEEN 1 AND 10),
  recovery_threshold    INT NOT NULL DEFAULT 2 CHECK (recovery_threshold BETWEEN 1 AND 10),
  retry_delay_seconds   INT NOT NULL DEFAULT 30 CHECK (retry_delay_seconds BETWEEN 10 AND 300),
  reminder_minutes      INT CHECK (reminder_minutes IN (30, 60, 360, 1440)),
  slow_threshold_ms     INT CHECK (slow_threshold_ms > 0),
  slow_alerts           BOOLEAN NOT NULL DEFAULT FALSE,
  apdex_t_ms            INT NOT NULL DEFAULT 500 CHECK (apdex_t_ms > 0),
  ssl_warn_days         INT NOT NULL DEFAULT 14 CHECK (ssl_warn_days IN (0, 7, 14, 30)),

  -- state, written by the engine
  status                TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'up', 'down')),
  is_paused             BOOLEAN NOT NULL DEFAULT FALSE,
  suspended_reason      TEXT,                 -- set by admin or plan changes; stops checks
  degraded              BOOLEAN NOT NULL DEFAULT FALSE,
  consecutive_failures  INT NOT NULL DEFAULT 0,
  consecutive_successes INT NOT NULL DEFAULT 0,
  consecutive_slow      INT NOT NULL DEFAULT 0,
  first_failure_at      TIMESTAMPTZ,
  first_success_at      TIMESTAMPTZ,
  last_checked_at       TIMESTAMPTZ,
  last_status_change_at TIMESTAMPTZ,
  last_check_summary    JSONB,                -- latest status code, total_ms, reason: for list views
  current_incident_id   UUID,
  ssl_info              JSONB,                -- latest certificate details
  ssl_expires_at        TIMESTAMPTZ,
  ssl_alerted_days      INT,
  next_check_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  claim_id              UUID,
  created_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at            TIMESTAMPTZ NOT NULL DEFAULT now(),

  CONSTRAINT monitors_target_rule CHECK (
       (type = 'http'      AND url IS NOT NULL AND target_host IS NOT NULL)
    OR (type = 'tcp'       AND url IS NULL AND target_host IS NOT NULL)
    OR (type = 'heartbeat' AND url IS NULL)
  )
);
CREATE INDEX monitors_due_idx ON monitors (next_check_at)
  WHERE NOT is_paused AND suspended_reason IS NULL;
CREATE INDEX monitors_user_idx ON monitors (user_id, created_at);
CREATE INDEX monitors_target_host_idx ON monitors (target_host) WHERE NOT is_paused;

CREATE TABLE monitor_pauses (
  id         BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  monitor_id UUID NOT NULL REFERENCES monitors (id) ON DELETE CASCADE,
  paused_at  TIMESTAMPTZ NOT NULL,
  resumed_at TIMESTAMPTZ,
  CHECK (resumed_at IS NULL OR resumed_at >= paused_at)
);
CREATE UNIQUE INDEX monitor_pauses_one_open_uq ON monitor_pauses (monitor_id) WHERE resumed_at IS NULL;

CREATE TABLE test_runs (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     TEXT NOT NULL REFERENCES "user" (id) ON DELETE CASCADE,
  kind        TEXT NOT NULL CHECK (kind IN ('monitor', 'channel')),
  input       JSONB NOT NULL,                 -- secret values encrypted inside
  status      TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'done', 'error')),
  result      JSONB,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  started_at  TIMESTAMPTZ,
  finished_at TIMESTAMPTZ
);
CREATE INDEX test_runs_queued_idx ON test_runs (created_at) WHERE status = 'queued';
CREATE INDEX test_runs_user_idx ON test_runs (user_id, created_at DESC);
```

The `config` column for an HTTP monitor, validated by the shared Zod schema (M4):

```json
{
  "method": "GET",
  "headers": [{ "name": "Accept", "value": "application/json" }],
  "secretHeaderNames": ["Authorization"],
  "body": null,
  "expectedStatus": ["2xx"],
  "followRedirects": true,
  "maxRedirects": 5,
  "expectFinalUrl": null,
  "keyword": { "text": "Add to cart", "mode": "present", "caseSensitive": false },
  "jsonAssertions": [{ "path": "data.status", "op": "eq", "value": "ok" }],
  "headFallback": false
}
```

Secret header values (named in `secretHeaderNames`) never sit in `config`; they live encrypted in `secrets_encrypted`.

### 10.7 `0005_checks` (M5)

```sql
CREATE TABLE checks (
  monitor_id     UUID NOT NULL,              -- no foreign key: rows age out with their partition
  checked_at     TIMESTAMPTZ NOT NULL,
  ok             BOOLEAN NOT NULL,
  slow           BOOLEAN NOT NULL DEFAULT FALSE,
  failure_reason TEXT,
  status_code    SMALLINT,
  total_ms       INT,
  dns_ms         INT,
  connect_ms     INT,
  tls_ms         INT,
  server_ms      INT,
  download_ms    INT,
  response_bytes INT,
  redirect_count SMALLINT,
  resolved_ip    INET,
  tls_version    TEXT,
  error_message  TEXT CHECK (length(error_message) <= 500),
  region         TEXT NOT NULL DEFAULT 'primary',
  PRIMARY KEY (monitor_id, checked_at)
) PARTITION BY RANGE (checked_at);

-- Creates the partition for one UTC day if it doesn't exist.
CREATE FUNCTION ensure_checks_partition(day DATE) RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  part_name TEXT := format('checks_%s', to_char(day, 'YYYYMMDD'));
BEGIN
  EXECUTE format(
    'CREATE TABLE IF NOT EXISTS %I PARTITION OF checks FOR VALUES FROM (%L) TO (%L)',
    part_name,
    (day::timestamp AT TIME ZONE 'UTC'),
    ((day + 1)::timestamp AT TIME ZONE 'UTC'));
END $$;

SELECT ensure_checks_partition(d::date)
FROM generate_series((now() AT TIME ZONE 'UTC')::date - 1,
                     (now() AT TIME ZONE 'UTC')::date + 7,
                     interval '1 day') AS d;
```

- The primary key `(monitor_id, checked_at)` also serves "latest checks for monitor X" by scanning backwards. No extra index is needed.
- `day::timestamp AT TIME ZONE 'UTC'` makes partition boundaries UTC midnight whatever the session's time zone is. `day::timestamptz` would silently use the session's zone.
- There is deliberately no default partition: a missing partition makes inserts fail loudly, and a job (M5) keeps a week of partitions ready, with an alert if fewer than three exist (M11).

### 10.8 `0006_incidents_and_alerts` (M6)

```sql
CREATE TABLE incidents (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  monitor_id       UUID NOT NULL REFERENCES monitors (id) ON DELETE CASCADE,
  user_id          TEXT NOT NULL,
  started_at       TIMESTAMPTZ NOT NULL,     -- first failed check
  confirmed_at     TIMESTAMPTZ NOT NULL,     -- threshold reached
  resolved_at      TIMESTAMPTZ,              -- first good check of the recovery streak
  cause            TEXT NOT NULL,            -- failure reason of the first failure
  last_error       TEXT,
  snapshot         JSONB,                    -- failing response details; cleared after 30 days
  in_maintenance   BOOLEAN NOT NULL DEFAULT FALSE,
  acknowledged_at  TIMESTAMPTZ,
  acknowledged_by  TEXT,
  last_reminder_at TIMESTAMPTZ,
  CHECK (confirmed_at >= started_at),
  CHECK (resolved_at IS NULL OR resolved_at >= started_at)
);
CREATE UNIQUE INDEX incidents_one_open_per_monitor_uq ON incidents (monitor_id) WHERE resolved_at IS NULL;
CREATE INDEX incidents_monitor_idx ON incidents (monitor_id, started_at DESC);
CREATE INDEX incidents_user_idx ON incidents (user_id, started_at DESC);

CREATE TABLE alert_channels (
  id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id              TEXT NOT NULL REFERENCES "user" (id) ON DELETE CASCADE,
  type                 TEXT NOT NULL CHECK (type IN ('email', 'telegram', 'discord', 'slack', 'webhook', 'push')),
  label                TEXT NOT NULL CHECK (length(label) BETWEEN 1 AND 60),
  config_encrypted     TEXT NOT NULL,        -- whole config, encrypted
  display              TEXT NOT NULL,        -- masked, safe to show: "Discord …/a91f"
  verified_at          TIMESTAMPTZ,
  enabled              BOOLEAN NOT NULL DEFAULT TRUE,
  health               TEXT NOT NULL DEFAULT 'ok' CHECK (health IN ('ok', 'broken')),
  consecutive_failures INT NOT NULL DEFAULT 0,
  last_error           TEXT,
  created_at           TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX alert_channels_user_idx ON alert_channels (user_id);

CREATE TABLE monitor_channels (
  monitor_id UUID NOT NULL REFERENCES monitors (id) ON DELETE CASCADE,
  channel_id UUID NOT NULL REFERENCES alert_channels (id) ON DELETE CASCADE,
  PRIMARY KEY (monitor_id, channel_id)
);

CREATE TABLE alert_events (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     TEXT NOT NULL,
  monitor_id  UUID NOT NULL REFERENCES monitors (id) ON DELETE CASCADE,
  incident_id UUID REFERENCES incidents (id) ON DELETE CASCADE,
  kind        TEXT NOT NULL CHECK (kind IN ('down', 'recovered', 'reminder', 'ssl_expiring', 'slow')),
  payload     JSONB NOT NULL,              -- facts for rendering: names, reason, times
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX alert_events_once_per_incident_uq ON alert_events (incident_id, kind)
  WHERE kind IN ('down', 'recovered');
CREATE INDEX alert_events_created_idx ON alert_events (created_at);

CREATE TABLE alert_deliveries (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id        UUID NOT NULL REFERENCES alert_events (id) ON DELETE CASCADE,
  channel_id      UUID NOT NULL REFERENCES alert_channels (id) ON DELETE CASCADE,
  status          TEXT NOT NULL DEFAULT 'pending'
                  CHECK (status IN ('pending', 'sending', 'sent', 'failed', 'skipped')),
  attempts        INT NOT NULL DEFAULT 0,
  next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  locked_until    TIMESTAMPTZ,
  last_error      TEXT,
  sent_at         TIMESTAMPTZ,
  latency_ms      INT,                      -- event created -> sent
  useful          BOOLEAN,                  -- "was this alert useful?"
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (event_id, channel_id)
);
CREATE INDEX alert_deliveries_due_idx ON alert_deliveries (next_attempt_at)
  WHERE status IN ('pending', 'sending');
```

### 10.9 `0007_telegram_links` (M7)

```sql
CREATE TABLE telegram_link_codes (
  code       TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES "user" (id) ON DELETE CASCADE,
  label      TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  used_at    TIMESTAMPTZ
);

-- Serves "how many messages did this channel send in the last hour?"
CREATE INDEX alert_deliveries_channel_sent_idx ON alert_deliveries (channel_id, sent_at DESC)
  WHERE status = 'sent';
```

### 10.10 `0008_rollups` (M8)

```sql
CREATE TABLE check_rollups_hourly (
  monitor_id       UUID NOT NULL REFERENCES monitors (id) ON DELETE CASCADE,
  hour             TIMESTAMPTZ NOT NULL,     -- start of the UTC hour
  total            INT NOT NULL,
  failed           INT NOT NULL,
  slow             INT NOT NULL,
  sum_ms           BIGINT NOT NULL,          -- successful checks only
  min_ms           INT,
  max_ms           INT,
  latency_hist     INT[] NOT NULL,           -- 14 bucket counts (section 8.5)
  apdex_satisfied  INT NOT NULL,
  apdex_tolerating INT NOT NULL,
  PRIMARY KEY (monitor_id, hour)
);

CREATE TABLE check_rollups_daily (
  monitor_id       UUID NOT NULL REFERENCES monitors (id) ON DELETE CASCADE,
  day              DATE NOT NULL,            -- UTC day
  total            INT NOT NULL,
  failed           INT NOT NULL,
  slow             INT NOT NULL,
  sum_ms           BIGINT NOT NULL,
  min_ms           INT,
  max_ms           INT,
  latency_hist     INT[] NOT NULL,
  apdex_satisfied  INT NOT NULL,
  apdex_tolerating INT NOT NULL,
  PRIMARY KEY (monitor_id, day)
);
```

### 10.11 `0009_public` (M10)

```sql
CREATE TABLE maintenance_windows (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    TEXT NOT NULL REFERENCES "user" (id) ON DELETE CASCADE,
  monitor_id UUID REFERENCES monitors (id) ON DELETE CASCADE,   -- NULL = all of the user's monitors
  starts_at  TIMESTAMPTZ NOT NULL,
  ends_at    TIMESTAMPTZ NOT NULL,
  reason     TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (ends_at > starts_at)
);
CREATE INDEX maintenance_windows_user_idx ON maintenance_windows (user_id, ends_at);

CREATE TABLE status_pages (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     TEXT NOT NULL REFERENCES "user" (id) ON DELETE CASCADE,
  slug        TEXT NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9](?:[a-z0-9-]{1,38}[a-z0-9])$'),
  title       TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 80),
  description TEXT CHECK (length(description) <= 500),
  timezone    TEXT NOT NULL DEFAULT 'UTC',
  published   BOOLEAN NOT NULL DEFAULT FALSE,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE status_page_monitors (
  status_page_id UUID NOT NULL REFERENCES status_pages (id) ON DELETE CASCADE,
  monitor_id     UUID NOT NULL REFERENCES monitors (id) ON DELETE CASCADE,
  display_name   TEXT NOT NULL,
  position       INT NOT NULL,
  PRIMARY KEY (status_page_id, monitor_id)
);

ALTER TABLE monitors ADD COLUMN public_id TEXT UNIQUE;   -- random; for badges, never the UUID

CREATE TABLE contact_messages (
  id         BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name       TEXT NOT NULL,
  email      TEXT NOT NULL,
  message    TEXT NOT NULL CHECK (length(message) <= 5000),
  ip         INET,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
```

### 10.12 `0010_admin_and_feedback` (M11)

```sql
CREATE TABLE feedback (
  id         BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id    TEXT REFERENCES "user" (id) ON DELETE SET NULL,
  kind       TEXT NOT NULL CHECK (kind IN ('bug', 'idea', 'other')),
  message    TEXT NOT NULL CHECK (length(message) <= 5000),
  page       TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Hosts nobody may monitor (abuse, or the site owner asked)
CREATE TABLE blocked_hosts (
  host       TEXT PRIMARY KEY,
  reason     TEXT NOT NULL,
  created_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
```

### 10.13 `0011_more_checks` (M13)

```sql
ALTER TABLE monitors
  ADD COLUMN heartbeat_token          TEXT UNIQUE,
  ADD COLUMN heartbeat_period_seconds INT CHECK (heartbeat_period_seconds >= 60),
  ADD COLUMN heartbeat_grace_seconds  INT CHECK (heartbeat_grace_seconds >= 0),
  ADD COLUMN cron_expression          TEXT,
  ADD COLUMN cron_timezone            TEXT,
  ADD COLUMN last_ping_at             TIMESTAMPTZ,
  ADD COLUMN last_start_at            TIMESTAMPTZ,
  ADD COLUMN registrable_domain       TEXT,
  ADD COLUMN domain_alerted_days      INT;

-- New alert kind for domain expiry (the inline CHECK from 0006 is named alert_events_kind_check)
ALTER TABLE alert_events
  DROP CONSTRAINT alert_events_kind_check,
  ADD CONSTRAINT alert_events_kind_check
    CHECK (kind IN ('down', 'recovered', 'reminder', 'ssl_expiring', 'slow', 'domain_expiring'));

CREATE TABLE heartbeat_pings (
  id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  monitor_id  UUID NOT NULL REFERENCES monitors (id) ON DELETE CASCADE,
  kind        TEXT NOT NULL CHECK (kind IN ('success', 'start', 'fail')),
  received_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  duration_ms INT,
  source_ip   INET,
  body        TEXT CHECK (length(body) <= 10000)
);
CREATE INDEX heartbeat_pings_monitor_idx ON heartbeat_pings (monitor_id, received_at DESC);

CREATE TABLE domain_status (
  domain      TEXT PRIMARY KEY,            -- shared by all users monitoring it
  expires_at  TIMESTAMPTZ,
  registrar   TEXT,
  rdap_server TEXT,
  status      TEXT NOT NULL CHECK (status IN ('ok', 'unsupported', 'error')),
  checked_at  TIMESTAMPTZ NOT NULL
);

CREATE TABLE security_scans (
  monitor_id UUID NOT NULL REFERENCES monitors (id) ON DELETE CASCADE,
  scanned_at TIMESTAMPTZ NOT NULL,
  grade      TEXT NOT NULL CHECK (grade IN ('A', 'B', 'C', 'D', 'F')),
  score      INT NOT NULL CHECK (score BETWEEN 0 AND 100),
  findings   JSONB NOT NULL,
  PRIMARY KEY (monitor_id, scanned_at)
);
```

### 10.14 Retention and storage

| Data | Kept for | How |
|---|---|---|
| Raw checks | 30 days | Daily partitions dropped by a job, only after rollup |
| Hourly rollups | 90 days | Daily `DELETE` (small table) |
| Daily rollups | Plan's `rollup_retention_days` (365 on Free) | Daily `DELETE` |
| Incidents | While the monitor exists | Cascade on monitor delete; `snapshot` cleared after 30 days |
| Alert events and deliveries | 90 days | Daily `DELETE` in batches |
| Test runs | 24 hours | Hourly `DELETE` |
| Heartbeat pings | 30 days | Daily `DELETE` in batches |
| Audit log | 1 year | Daily `DELETE` |
| Deleted accounts | Removed at once (cascade); raw check rows age out within 30 days | Say so in the privacy policy |

**Storage estimate** (measure your own with `pg_total_relation_size`): a check row plus its index is roughly 150 to 200 bytes. 100 users × 20 monitors at 5 minutes = 576,000 checks a day ≈ 100 MB a day ≈ **3 GB for 30 days**. 100 users × 50 monitors ≈ 7.5 GB. CPU is not the constraint (about 7 to 17 checks per second); disk and backups are.

---

## 11. API Design

### 11.1 Conventions

- **Base path:** `/api/v1` for the app's API; `/api/auth/*` belongs to Better Auth; short public paths `/hb/*` (heartbeats) and `/badge/*`.
- **Auth:** Better Auth's session cookie (`HttpOnly`, `Secure`, `SameSite=Lax`). The web app and API share one origin, so no CORS is needed.
- **CSRF protection:** every `POST`, `PUT`, `PATCH` and `DELETE` must carry an `Origin` header equal to `APP_URL`; otherwise 403 `BAD_ORIGIN`. Public endpoints that other sites call on purpose (heartbeats) are exempt.
- **JSON:** camelCase fields; timestamps as ISO-8601 in UTC (`2026-10-22T04:36:10.000Z`); IDs as UUIDs.
- **Validation:** every body, query and path parameter goes through a Zod schema from `packages/shared`.
- **Lists:** cursor pagination: `?cursor=<opaque>&limit=50` (maximum 200), responses carry `nextCursor` (`null` on the last page).
- **Request IDs:** `X-Request-Id` is accepted if it looks safe, otherwise generated, and always returned.
- **Other users' resources:** 404, never 403, so IDs can't be probed.
- **Quotas:** `GET /api/v1/me` returns the plan and current usage so the UI can show "12 of 20 monitors".
- **Rate limits:** per user for the app API, per IP for public endpoints, per token for heartbeats; 429 with `Retry-After`.

### 11.2 Endpoints

| Method | Path | Who | What | Milestone |
|---|---|---|---|---|
| GET | `/api/health` | Anyone | Process is alive | M2 |
| GET | `/api/ready` | Anyone | Database reachable | M2 |
| ALL | `/api/auth/*` | Anyone | Better Auth: sign-up, sign-in, sign-out, email verification, password reset, OAuth | M3 |
| GET | `/api/v1/me` | User | Profile, plan, usage | M3 |
| PATCH | `/api/v1/me` | User | Name, time zone | M3 |
| DELETE | `/api/v1/me` | User | Delete account and data | M3 |
| GET | `/api/v1/monitors` | User | Own monitors with status and last check | M4 |
| POST | `/api/v1/monitors` | User | Create (quota, interval, target rules) | M4 |
| GET | `/api/v1/monitors/:id` | Owner | Detail, secret values masked | M4 |
| PATCH | `/api/v1/monitors/:id` | Owner | Update; resets state and checks now | M4 |
| DELETE | `/api/v1/monitors/:id` | Owner | Delete | M4 |
| POST | `/api/v1/monitors/:id/pause` | Owner | Pause | M4 |
| POST | `/api/v1/monitors/:id/resume` | Owner | Resume and check now | M4 |
| POST | `/api/v1/test-runs` | User | Queue a one-off check (M4) or channel test (M7); returns 202 | M4, M7 |
| GET | `/api/v1/test-runs/:id` | Owner | Status and result | M4 |
| GET | `/api/v1/monitors/:id/checks` | Owner | Recent checks, newest first | M5 |
| GET | `/api/v1/monitors/:id/incidents` | Owner | Incidents of one monitor | M6 |
| GET | `/api/v1/incidents` | User | All own incidents | M6 |
| GET | `/api/v1/incidents/:id` | Owner | Incident with snapshot and deliveries | M6 |
| POST | `/api/v1/incidents/:id/acknowledge` | Owner | Stop reminders | M6 |
| GET | `/api/v1/channels` | User | Own channels, masked | M7 |
| POST | `/api/v1/channels` | User | Create email, Discord, Slack or webhook channel | M7 |
| PATCH | `/api/v1/channels/:id` | Owner | Rename, enable, disable | M7 |
| DELETE | `/api/v1/channels/:id` | Owner | Delete | M7 |
| POST | `/api/v1/channels/telegram/link` | User | Create a link code; returns the `t.me` link | M7 |
| PUT | `/api/v1/monitors/:id/channels` | Owner | Choose which channels alert for this monitor | M7 |
| GET | `/api/v1/alerts/feedback` | Signed link | "Was this alert useful?" | M7 |
| GET | `/api/v1/monitors/:id/stats` | Owner | Uptime, percentiles, Apdex, series, phase breakdown | M8 |
| GET | `/api/v1/events` | User | Live updates (SSE) | M9 |
| GET, POST, PATCH, DELETE | `/api/v1/maintenance-windows` | User | Maintenance windows | M10 |
| GET, POST, PATCH, DELETE | `/api/v1/status-pages` | User | Own status pages | M10 |
| GET | `/api/v1/public/status/:slug` | Anyone | Status page data, cached 30 s | M10 |
| GET | `/badge/:publicId.svg` | Anyone | Uptime or status badge | M10 |
| POST | `/api/v1/contact` | Anyone | Services contact form | M10 |
| POST | `/api/v1/feedback` | User | In-app feedback | M11 |
| GET, POST | `/api/v1/admin/*` | Admin | Users, disable, plans, system health, audit, feedback | M11 |
| GET, POST | `/hb/:token`, `/hb/:token/start`, `/hb/:token/fail` | Token holder | Heartbeat pings | M13 |
| POST, DELETE | `/api/v1/push-subscriptions` | User | Browser push registration | M13 |

### 11.3 Example: create a monitor

```http
POST /api/v1/monitors
Origin: https://watchdog.example.in
Content-Type: application/json
Cookie: <session cookie>

{
  "name": "Shop homepage",
  "type": "http",
  "url": "https://shop.example.in",
  "intervalSeconds": 300,
  "config": {
    "method": "GET",
    "expectedStatus": ["2xx"],
    "keyword": { "text": "Add to cart", "mode": "present", "caseSensitive": false }
  },
  "channelIds": ["9b2f6c1e-4a7d-4f3b-8c55-1d0e2a3b4c5d"]
}
```

Response `201 Created` (defaults filled in):

```json
{
  "id": "3c1d2e4f-5a6b-4c7d-8e9f-0a1b2c3d4e5f",
  "name": "Shop homepage",
  "type": "http",
  "url": "https://shop.example.in",
  "intervalSeconds": 300,
  "timeoutMs": 10000,
  "failureThreshold": 3,
  "recoveryThreshold": 2,
  "retryDelaySeconds": 30,
  "worstCaseDetectSeconds": 390,
  "status": "pending",
  "isPaused": false,
  "config": { "method": "GET", "expectedStatus": ["2xx"], "followRedirects": true, "maxRedirects": 5,
              "keyword": { "text": "Add to cart", "mode": "present", "caseSensitive": false } },
  "secretHeaders": [],
  "createdAt": "2026-10-22T04:30:00.000Z"
}
```

Secret headers come back as names with masked values: `[{ "name": "Authorization", "value": "••••4f2a" }]`.

### 11.4 Example: "Test now"

```text
1. POST /api/v1/test-runs   { "kind": "monitor", "monitor": { ...same shape as create... } }
   -> 202 Accepted          { "id": "7e…", "status": "queued" }
2. The worker picks it up within about a second (NOTIFY test_runs, with a 2 s poll as backup).
3. The browser polls GET /api/v1/test-runs/7e… every 500 ms (TanStack Query refetchInterval)
   -> { "status": "done", "result": { "ok": true, "statusCode": 200, "timings": { ... }, "tls": { ... },
        "redirects": [ ... ], "assertions": [ ... ], "bodyPreview": "<!doctype html>…" } }
```

Test runs are rate-limited (10 per minute per user) and never stored as checks.

### 11.5 Errors

```json
{
  "error": {
    "code": "QUOTA_EXCEEDED",
    "message": "Your plan allows 20 monitors.",
    "fields": null,
    "requestId": "5f1c0a9e2b7d"
  }
}
```

| Code | HTTP | When |
|---|---|---|
| `VALIDATION_FAILED` | 400 | Invalid body, query or path; `fields` maps field paths to messages |
| `UNAUTHENTICATED` | 401 | No valid session |
| `BAD_ORIGIN` | 403 | State-changing request without the app's `Origin` |
| `ACCOUNT_DISABLED` | 403 | Account disabled by an admin |
| `FORBIDDEN` | 403 | Admin route, non-admin user |
| `NOT_FOUND` | 404 | No such resource, or not yours |
| `PAYLOAD_TOO_LARGE` | 413 | Request body over the limit (100 KB) |
| `QUOTA_EXCEEDED` | 422 | Plan's monitor or status page limit reached |
| `INTERVAL_TOO_SHORT` | 422 | Below the plan's minimum interval |
| `TARGET_NOT_ALLOWED` | 422 | URL fails the SSRF rules or targets Watchdog itself |
| `TARGET_RATE_LIMIT` | 422 | Too many checks per minute against one host across all users |
| `CHANNEL_NOT_VERIFIED` | 422 | Attaching a channel that hasn't passed its test |
| `CHANNEL_TYPE_NOT_IN_PLAN` | 422 | Channel type not included in the plan |
| `LINK_CODE_EXPIRED` | 422 | Telegram link code expired or used |
| `RATE_LIMITED` | 429 | Too many requests; see `Retry-After` |
| `SERVICE_UNAVAILABLE` | 503 | Database unreachable |
| `INTERNAL_ERROR` | 500 | Anything unexpected; no stack trace |

### 11.6 Live events (SSE)

```text
GET /api/v1/events      (Accept: text/event-stream)

: connected

event: monitor
data: {"monitorId":"3c1d…","status":"down","degraded":false,"incidentId":"a41e…","at":"2026-10-22T04:36:10.000Z"}

: ping
```

A comment line (`: ping`) every 25 seconds keeps proxies from closing the connection. Events carry IDs and states only, never secrets. The browser refetches details after each event.

### 11.7 Webhook alerts

```http
POST https://hooks.customer.example/watchdog
Content-Type: application/json
User-Agent: WatchdogBot/1.0 (+https://watchdog.example.in/bot)
X-Watchdog-Event: monitor.down
X-Watchdog-Delivery: 0b7c2d4e-1f3a-4b5c-9d8e-7f6a5b4c3d2e
X-Watchdog-Timestamp: 1792644970
X-Watchdog-Signature: v1=6f0e2b…

{
  "event": "monitor.down",
  "deliveryId": "0b7c2d4e-1f3a-4b5c-9d8e-7f6a5b4c3d2e",
  "occurredAt": "2026-10-22T04:36:10.000Z",
  "monitor": { "id": "3c1d…", "name": "Shop homepage", "url": "https://shop.example.in" },
  "incident": { "id": "a41e…", "startedAt": "2026-10-22T04:35:00.000Z", "cause": "timeout",
                "message": "The server didn't respond within 10 seconds." }
}
```

The signature is `HMAC-SHA256(channel secret, "<timestamp>.<raw body>")` in hex. Publish this verification example on the docs page:

```ts
import { createHmac, timingSafeEqual } from 'node:crypto';

export function verifyWatchdogSignature(rawBody: string, headers: Record<string, string>, secret: string): boolean {
  const timestamp = Number(headers['x-watchdog-timestamp']);
  if (!Number.isFinite(timestamp) || Math.abs(Date.now() / 1000 - timestamp) > 300) return false;
  const expected = createHmac('sha256', secret).update(`${timestamp}.${rawBody}`).digest('hex');
  const given = (headers['x-watchdog-signature'] ?? '').replace(/^v1=/, '');
  const a = Buffer.from(expected, 'hex');
  const b = Buffer.from(given, 'hex');
  return a.length === b.length && timingSafeEqual(a, b);
}
```

Receivers should also ignore a `deliveryId` they have already processed, since delivery is at-least-once.

---

## 12. Tech Stack and Setup

### 12.1 Stack

| Layer | Choice | Why |
|---|---|---|
| Runtime | Node.js 24 LTS. Node 26 enters LTS in October 2026; move to it once it has | Long-term support, built-in `fetch`, `performance`, `net.BlockList` |
| Language | TypeScript, strict mode, everywhere | One language for web, API, worker and shared rules |
| Package manager | pnpm 10 or newer, with workspaces | Fast, strict, good for a monorepo |
| API | Express 5 | The "E" in PERN; async errors handled natively |
| Auth | Better Auth | Email and password, verification, reset, OAuth, Postgres sessions |
| Validation | Zod 4, shared by browser and server | One schema for forms, API and stored config |
| Database | PostgreSQL 17 | Transactions, `SKIP LOCKED`, partitions, LISTEN/NOTIFY |
| Queries | Kysely with the `pg` driver; `kysely-codegen` for types | Typed SQL without hiding it |
| Migrations | Kysely's migrator running SQL files | Plain SQL, bundled with the app |
| Frontend | React 19, React Router 7 (framework mode, `ssr: false` plus pre-rendering), Vite | SPA for the app, static HTML for marketing pages |
| Styling | Tailwind CSS 4 | Fast, consistent design tokens, dark mode |
| Server state | TanStack Query 5 | Caching, polling, invalidation |
| Forms | React Hook Form with a Zod resolver | Shared validation, good UX |
| Charts | Recharts | Response-time, breakdown and uptime charts |
| Email | Nodemailer over SMTP: Mailpit locally, a transactional provider (Resend, Postmark or Amazon SES) in production | One code path everywhere |
| Cron jobs | `croner` plus PostgreSQL advisory locks | Cron syntax with time zones; one runner per job |
| Logging | pino and pino-http | Fast structured JSON logs |
| Metrics | prom-client | Prometheus format |
| Later libraries | `re2` (safe regex), Ajv (JSON Schema), `tldts` (domain parsing), `web-push` (browser push) | Added in M13 |
| Testing | Vitest, Supertest, Testcontainers (`@testcontainers/postgresql`), Playwright, k6, Toxiproxy | Real databases, real sockets, real browsers |
| Dev runner and builds | `tsx` in development; esbuild bundles the API and worker; Vite builds the web app | No compile step while developing |
| Lint and format | ESLint with typescript-eslint, Prettier | Consistency enforced in CI |
| Containers and proxy | Docker, Docker Compose, Caddy 2 | Same setup everywhere; automatic HTTPS |
| Local email | Mailpit | Catches all emails at http://localhost:8025 |
| CI | GitHub Actions | Lint, type-check, test, build on every push |

### 12.2 Install these tools

| Tool | Check with |
|---|---|
| Node.js 24 LTS (use a version manager such as fnm or nvm) | `node -v` |
| pnpm 10+ (`npm install -g pnpm`) | `pnpm -v` |
| Docker Desktop or Docker Engine with Compose | `docker compose version` |
| Git and a GitHub account | `git --version` |
| VS Code (with ESLint, Prettier, Tailwind CSS IntelliSense) or another editor | |
| k6 (from M14) | `k6 version` |
| curl and jq | `jq --version` |

### 12.3 Create the project

1. Create the folder and workspace:

    ```bash
    mkdir watchdog && cd watchdog && git init
    pnpm init
    mkdir -p apps packages tools docs/decisions
    ```

2. `pnpm-workspace.yaml`:

    ```yaml
    packages:
      - apps/*
      - packages/*
      - tools/*
    ```

3. Root `package.json` (set `"packageManager"` to your exact pnpm version, for example `"pnpm@10.18.0"`):

    ```json
    {
      "name": "watchdog",
      "private": true,
      "type": "module",
      "scripts": {
        "dev": "pnpm --parallel --filter \"./apps/*\" --filter \"./tools/mock-target\" dev",
        "build": "pnpm -r build",
        "typecheck": "pnpm -r typecheck",
        "lint": "eslint .",
        "format": "prettier --write .",
        "test": "vitest run",
        "db:migrate": "pnpm --filter @watchdog/db migrate",
        "db:types": "pnpm --filter @watchdog/db codegen"
      }
    }
    ```

4. `tsconfig.base.json`, extended by every package:

    ```json
    {
      "compilerOptions": {
        "target": "ES2023",
        "lib": ["ES2023"],
        "module": "ESNext",
        "moduleResolution": "Bundler",
        "strict": true,
        "noUncheckedIndexedAccess": true,
        "noImplicitOverride": true,
        "verbatimModuleSyntax": true,
        "isolatedModules": true,
        "resolveJsonModule": true,
        "skipLibCheck": true,
        "types": ["node"]
      }
    }
    ```

    `Bundler` resolution fits because nothing runs TypeScript directly in production: `tsx` runs it in development, esbuild and Vite bundle it for production. Relative imports therefore need no file extensions.

5. **Internal packages** export their TypeScript source directly. Example `packages/shared/package.json`:

    ```json
    {
      "name": "@watchdog/shared",
      "version": "0.0.0",
      "private": true,
      "type": "module",
      "exports": { ".": "./src/index.ts" },
      "scripts": { "typecheck": "tsc --noEmit -p ." },
      "dependencies": { "zod": "^4.0.0" }
    }
    ```

    Create `packages/shared`, `packages/db`, `packages/core` and `packages/probe` this way. Apps depend on them with `"@watchdog/shared": "workspace:*"`.

6. **The web app** with the official template, then switch it to SPA mode with pre-rendering:

    ```bash
    pnpm create react-router@latest apps/web
    ```

    ```ts
    // apps/web/react-router.config.ts
    import type { Config } from '@react-router/dev/config';

    export default {
      ssr: false,
      prerender: ['/', '/features', '/pricing', '/services', '/bot', '/legal/terms', '/legal/privacy', '/legal/acceptable-use'],
    } satisfies Config;
    ```

    Because `/` is pre-rendered, the build writes the SPA fallback to `build/client/__spa-fallback.html`; the server must serve it for every other path (M12).

7. **The API and worker** are plain packages (`apps/api`, `apps/worker`) with `src/main.ts`, a `dev` script (`tsx watch src/main.ts`), a `build` script (`node build.mjs`, M12) and a `typecheck` script.

8. **Lint and format:** install `eslint`, `@eslint/js`, `typescript-eslint` and `prettier` at the root. The important custom rule is the probe fence:

    ```js
    // eslint.config.js
    import js from '@eslint/js';
    import tseslint from 'typescript-eslint';

    export default tseslint.config(
      { ignores: ['**/dist/**', '**/build/**', '**/.react-router/**'] },
      js.configs.recommended,
      ...tseslint.configs.recommended,
      {
        files: ['apps/api/**', 'apps/web/**', 'packages/shared/**', 'packages/core/**', 'packages/db/**'],
        rules: {
          'no-restricted-imports': ['error', {
            paths: [{ name: '@watchdog/probe', message: 'Only the worker may request user-supplied URLs.' }],
          }],
        },
      },
    );
    ```

9. **pnpm build scripts:** pnpm 10 doesn't run dependencies' install scripts unless you approve them. If it warns that build scripts were ignored, run `pnpm approve-builds` and approve only packages you recognise (for example `esbuild`, later `re2`).

### 12.4 Project structure

```text
watchdog/
├─ package.json, pnpm-workspace.yaml, tsconfig.base.json, eslint.config.js, .prettierrc
├─ .env.example                 every variable, with safe development values
├─ compose.yaml                 dev services, plus profiles for the full stack, observability and chaos
├─ Caddyfile                    M12
├─ vitest.config.ts, vitest.global-setup.ts
├─ apps/
│  ├─ web/                      React Router app
│  │  ├─ react-router.config.ts, vite.config.ts
│  │  └─ app/
│  │     ├─ root.tsx, routes.ts, app.css
│  │     ├─ routes/             marketing/, auth/, app/, status/
│  │     ├─ components/
│  │     └─ lib/                api client, auth client, query keys, live-events hook, formatters
│  ├─ api/
│  │  ├─ build.mjs
│  │  └─ src/
│  │     ├─ main.ts             start, graceful shutdown
│  │     ├─ app.ts              createApp(deps): used by main.ts and by tests
│  │     ├─ env.ts              validated environment
│  │     ├─ auth.ts             Better Auth instance
│  │     ├─ middleware/         request-id, require-user, require-admin, origin-check,
│  │     │                      rate-limit, validate, error-handler
│  │     ├─ routes/             me, monitors, test-runs, checks, incidents, channels, stats,
│  │     │                      events, maintenance, status-pages, public, badges,
│  │     │                      heartbeats, admin, feedback, contact, health
│  │     └─ live/events-hub.ts  LISTEN -> SSE fan-out
│  └─ worker/
│     ├─ build.mjs
│     └─ src/
│        ├─ main.ts             start roles, health server, graceful shutdown
│        ├─ env.ts
│        ├─ engine/             scheduler, run-check, apply-result, host-limiter, canary, test-runner
│        ├─ notifier/           notifier, render, channels/, telegram-linker
│        ├─ jobs/               cron, partitions, rollups, retention, reminders, doctor,
│        │                      domains, security-scan
│        └─ metrics.ts
├─ packages/
│  ├─ shared/                   Zod schemas, error codes, failure reasons, plan types,
│  │                            worstCaseDetectSeconds, formatters (browser-safe only)
│  ├─ db/                       createDb, generated types, migrations, migrate script, test helpers
│  ├─ core/                     business logic shared by api and worker:
│  │                            target rules, transition, rules, json-path, uptime, percentiles,
│  │                            apdex, secrets, signing, monitor service, alert enqueueing
│  └─ probe/                    safe DNS lookup, HTTP and TCP probes, timing, error classification
├─ tools/
│  ├─ mock-target/              fake websites and fake alert providers
│  └─ seed/                     data for load tests
├─ load-tests/                  k6 scripts
├─ chaos/                       experiment scripts and results
├─ observability/               prometheus.yml, Grafana dashboard JSON
├─ docs/                        decisions/, benchmarks.md, chaos-report.md, runbook.md
└─ .github/workflows/ci.yml
```

**Package rules:** `shared` must run in the browser (no Node imports). `core` may use Node and the database but never makes network calls to targets. `probe` is imported only by the worker. `db` is imported by `core`, `api` and `worker`, never by `web`.

### 12.5 `compose.yaml` (starting version)

```yaml
services:
  postgres:
    image: postgres:17
    container_name: watchdog-postgres
    environment:
      POSTGRES_DB: watchdog
      POSTGRES_USER: watchdog
      POSTGRES_PASSWORD: watchdog
    ports:
      - "5432:5432"
    volumes:
      - pgdata:/var/lib/postgresql/data
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U watchdog -d watchdog"]
      interval: 5s
      timeout: 3s
      retries: 10

  mailpit:
    image: axllent/mailpit
    container_name: watchdog-mailpit
    ports:
      - "1025:1025"   # SMTP
      - "8025:8025"   # web inbox

volumes:
  pgdata:
```

Later milestones add Prometheus and Grafana (M11, profile `observability`), the production-like stack with Caddy (M12, profile `full`) and Toxiproxy (M15, profile `chaos`). The mock target runs with `pnpm dev` during development.

### 12.6 Environment variables

`.env.example` (copy to `.env`; never commit `.env`):

```bash
NODE_ENV=development
APP_URL=http://localhost:5173              # the browser's origin; the Vite dev server proxies /api
DATABASE_URL=postgres://watchdog:watchdog@localhost:5432/watchdog

BETTER_AUTH_SECRET=                        # openssl rand -base64 32
BETTER_AUTH_URL=http://localhost:5173
GOOGLE_CLIENT_ID=
GOOGLE_CLIENT_SECRET=
GITHUB_CLIENT_ID=
GITHUB_CLIENT_SECRET=

ENCRYPTION_KEYS=v1:REPLACE_WITH_BASE64_32_BYTES   # key ring "id:key,id:key"; openssl rand -base64 32
ENCRYPTION_KEY_CURRENT=v1
SIGNING_SECRET=                            # signed links; openssl rand -base64 32

SMTP_URL=smtp://localhost:1025
EMAIL_FROM_ACCOUNT="Watchdog <account@mail.example.in>"
EMAIL_FROM_ALERTS="Watchdog Alerts <alerts@notify.example.in>"

TELEGRAM_BOT_TOKEN=
TELEGRAM_BOT_USERNAME=
TELEGRAM_API_BASE=https://api.telegram.org  # tests point this at the mock target

WORKER_ROLES=engine,notifier,jobs
ENGINE_CONCURRENCY=100
ENGINE_REGION=bangalore
CANARY_URLS=https://www.google.com/generate_204,https://www.cloudflare.com/cdn-cgi/trace
PROBE_USER_AGENT="WatchdogBot/1.0 (+https://watchdog.example.in/bot)"
ALLOW_PRIVATE_TARGETS=true                 # development and tests only; refused in production

EXTERNAL_HEARTBEAT_URL=                    # M11
VAPID_PUBLIC_KEY=                          # M13
VAPID_PRIVATE_KEY=
VAPID_SUBJECT=mailto:you@example.in
LOG_LEVEL=info
```

Each app validates its environment at startup and refuses to start if anything is wrong:

```ts
// apps/worker/src/env.ts
import { z } from 'zod';

const Env = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']),
    DATABASE_URL: z.url(),
    WORKER_ROLES: z.string().transform((s) => s.split(',').map((r) => r.trim())),
    ENGINE_CONCURRENCY: z.coerce.number().int().min(1).max(1000).default(100),
    ALLOW_PRIVATE_TARGETS: z.stringbool().default(false),
    CANARY_URLS: z.string().transform((s) => s.split(',').filter(Boolean)),
    // ...the rest
  })
  .refine((e) => !(e.NODE_ENV === 'production' && e.ALLOW_PRIVATE_TARGETS), {
    message: 'ALLOW_PRIVATE_TARGETS must never be true in production',
  });

export const env = Env.parse(process.env);
export type Env = z.infer<typeof Env>;
```

Load `.env` in development with Node's built-in flag: `tsx watch --env-file=../../.env src/main.ts`.

### 12.7 Vite dev server

```ts
// apps/web/vite.config.ts
import { reactRouter } from '@react-router/dev/vite';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [tailwindcss(), reactRouter()],
  server: {
    proxy: {
      '/api': 'http://localhost:3000',
      '/hb': 'http://localhost:3000',
      '/badge': 'http://localhost:3000',
    },
  },
});
```

The browser only ever talks to `http://localhost:5173`, just as in production it only talks to your domain. Cookies and `Origin` checks behave the same in both.

### 12.8 Everyday commands

| Command | What it does |
|---|---|
| `docker compose up -d` | Start PostgreSQL and Mailpit |
| `pnpm install` | Install all workspace dependencies |
| `pnpm db:migrate` | Apply migrations to the development database |
| `pnpm db:types` | Regenerate Kysely types from the database |
| `pnpm dev` | Run web (5173), API (3000), worker and mock target together |
| `pnpm test` | All tests (needs Docker running) |
| `pnpm lint && pnpm typecheck` | What CI checks first |
| `pnpm format` | Format everything |
| `docker compose down -v` | Stop and delete the local database (fresh start) |
| `docker exec -it watchdog-postgres psql -U watchdog -d watchdog` | SQL prompt |
| Open http://localhost:8025 | See every email the app sent |

---

## 13. Code Style and Conventions

These rules apply everywhere. Milestones add their own notes.

### 13.1 TypeScript

- **Strict mode on, `any` off.** Data from outside (requests, database JSON, provider responses, environment) is `unknown` until a Zod schema parses it.
- **Model outcomes as discriminated unions**, so the compiler forces every case to be handled:

    ```ts
    export type ProbeResult =
      | { ok: true; statusCode: number; timings: Timings; tls: TlsInfo | null; body: BodySample; redirects: Hop[] }
      | { ok: false; reason: FailureReason; message: string; timings: Partial<Timings>; redirects: Hop[] };
    ```

- **No TypeScript `enum`s.** Use `as const` arrays and derived unions; the same arrays feed Zod schemas and match the database `CHECK` lists:

    ```ts
    export const MONITOR_STATUSES = ['pending', 'up', 'down'] as const;
    export type MonitorStatus = (typeof MONITOR_STATUSES)[number];
    ```

- **Functions first.** Classes only for errors and long-lived objects with state (a concurrency limiter, the events hub).
- **`async`/`await` everywhere.** No floating promises: every promise is awaited, returned, or explicitly handled with `void` plus a `.catch` that logs.
- **Named exports only.** No default exports except where a framework requires them (React Router route modules, config files).
- **Imports:** Node built-ins with the `node:` prefix (`node:http`), workspace packages by name (`@watchdog/core`), relative paths inside a package.

| Thing | Style | Example |
|---|---|---|
| Files | kebab-case | `apply-result.ts`, `monitor-card.tsx` |
| Types | PascalCase | `MonitorState`, `ProbeResult` |
| Functions | camelCase verbs | `claimDueMonitors`, `renderAlert` |
| React components | PascalCase | `MonitorCard` |
| Constants | UPPER_SNAKE | `LATENCY_BUCKETS_MS` |
| Database | snake_case | `next_check_at` |
| JSON over HTTP | camelCase | `nextCheckAt` |
| Environment variables | UPPER_SNAKE | `ENGINE_CONCURRENCY` |

### 13.2 Architecture rules

- **Functional core, imperative shell.** Decisions are pure functions in `packages/core` with no I/O: `transition()`, `evaluateRules()`, `getPath()`, `computeUptime()`, `percentileFromHistogram()`, `apdex()`, `worstCaseDetectSeconds()`. Services around them do the reading and writing. Pure functions get exhaustive unit tests.
- **Route handlers are thin:** parse input → call one service → map to a response DTO. No SQL in route files.
- **Every query on user data filters by user ID.** Use helpers such as `findOwnedMonitor(db, userId, monitorId)`, which return `undefined` for someone else's monitor (and the route answers 404).
- **Database rows never leave services.** Map them to DTOs (`toMonitorDto(row)`), which also masks secrets.
- **Ownership of columns:** the engine writes monitor state columns; the API writes configuration columns and resets state through one helper, `resetMonitorState()`.
- **Only `packages/core/src/alerts` writes alert events and deliveries.** Only the worker imports `packages/probe`.
- **No network calls inside database transactions.** Probe first, then open a short transaction to record the result.

### 13.3 Errors

- API errors are thrown as `new AppError(code, message, fields?)` and turned into the error format of section 11.5 by one error-handling middleware. Unknown errors become `INTERNAL_ERROR` and are logged with the request ID.
- Worker loops catch errors **per item** (one bad monitor never stops the scheduler), log them with IDs, and carry on.
- The process logs and exits on `unhandledRejection` and `uncaughtException`; Docker restarts it. Don't try to keep a corrupted process alive.

### 13.4 Time

- Durations: `performance.now()`. Timestamps: `Date`, stored as `TIMESTAMPTZ`, always UTC.
- Database connections set `TimeZone` to `UTC`, and SQL that buckets by time says `'UTC'` explicitly.
- Convert to a user's time zone only when displaying, with `Intl.DateTimeFormat(locale, { timeZone })`.
- Code that depends on "now" takes a `now: Date` argument or a `Clock` (`() => Date`), so tests control time.

### 13.5 SQL and Kysely

- Kysely's builder for ordinary queries; the `sql` template tag for complex SQL. Values are always bound parameters; never build SQL by joining strings with user input.
- Generated row types are snake_case. Map to camelCase DTOs explicitly; don't use a camel-case plugin (Better Auth's tables are already camelCase, and mixing both styles through a plugin causes confusing bugs).
- Constraint names `<table>_<rule>`, indexes `<table>_<columns>_idx`, unique indexes `<table>_<rule>_uq`.
- Keep transactions short. Lock rows in a consistent order if a transaction touches several.

### 13.6 Logging

- pino JSON logs with consistent fields: `requestId`, `userId`, `monitorId`, `jobId`, `durationMs`, `outcome`.
- Redact `authorization`, `cookie`, `set-cookie`, passwords, tokens, secret headers and channel configs. Never log response bodies of checks.
- Levels: `error` needs a human; `warn` is unexpected but handled; `info` is one line per meaningful event (state change, alert sent, job finished); `debug` is for investigations. Never log one line per successful check at `info`; use metrics for volume.

### 13.7 React

- Server data lives in TanStack Query. Query keys come from one factory (`queryKeys.monitor(id)`); mutations invalidate the keys they affect. No fetching in `useEffect`.
- Forms use React Hook Form with the same Zod schemas the API uses.
- Components are small and named for what they show (`UptimeBars`, `PhaseBreakdown`). Pages compose them.
- Status is never colour alone: icon plus text ("Down"), with sufficient contrast in light and dark themes.
- Format times with the user's time zone from `/api/v1/me`, and always show the zone on incident times.
- Never put secrets in client code or in `VITE_`-prefixed variables; everything in the browser bundle is public.

### 13.8 Tests

- Test names read as sentences: `it('opens an incident at the first failure, not at confirmation')`.
- Arrange, act, assert, separated by blank lines.
- Integration tests use a real PostgreSQL (Testcontainers) and real sockets (the mock target). Don't mock `http.request` or the database.
- No real sleeps to wait for something: use fake timers for pure time logic and polling helpers with timeouts for asynchronous work.

### 13.9 Git and reviews

- `main` always passes CI. One branch per milestone; small commits in Conventional Commit style (`feat(engine): claim due monitors with SKIP LOCKED`).
- Self-review checklist before merging:
    - [ ] Lint, type-check and tests pass.
    - [ ] Every query on user data filters by user ID.
    - [ ] No secrets in logs, responses or the browser bundle.
    - [ ] The probe is untouched, or the SSRF suite was extended and passes.
    - [ ] Migrations are new files; none was edited after running.
    - [ ] Decision records written for non-obvious choices.

---

## 14. Testing Strategy

### 14.1 Test types

| Type | Tools | What it proves | First appears |
|---|---|---|---|
| Unit | Vitest | Pure logic: state transitions, rules, JSON paths, uptime, percentiles, Apdex, detection time, encryption round trips, signature checks | M1 |
| Probe integration | Vitest, mock target | Timings, redirects, size caps, decompression, TLS errors and failure reasons against real sockets | M1 |
| SSRF suite | Vitest, mock target | Every blocked address form, rebinding, redirect to private, ports, schemes | M1 |
| API integration | Supertest, Testcontainers | Status codes, validation, auth, quotas, user scoping, error format | M2 |
| Engine integration | Testcontainers, mock target | Claims, leases, stale results, state changes, incidents, outbox rows | M5 |
| Alerting sequences | Testcontainers, fake providers | Exactly one down and one recovered per incident and channel; retries; broken channels; summaries | M6, M7 |
| Front-end components (optional) | Vitest, Testing Library | Forms and tricky components | M9 |
| End to end | Playwright | Sign up, add a monitor, mock outage, alert arrives, recovery | M9 |
| Load | k6, seed scripts | Engine throughput, schedule lag, dashboard latency | M14 |
| Chaos | Docker, Toxiproxy | No lost or duplicate alerts, no false alarms during faults | M15 |

### 14.2 A real database per test file

One PostgreSQL container starts for the whole test run. Migrations run once into it, and each test file gets its own copy made from that database as a template, which takes milliseconds and lets test files run in parallel.

```ts
// vitest.global-setup.ts
import { PostgreSqlContainer } from '@testcontainers/postgresql';
import type { TestProject } from 'vitest/node';
import { migrateToLatest } from '@watchdog/db';

export default async function setup(project: TestProject) {
  const container = await new PostgreSqlContainer('postgres:17').start();
  const templateUrl = container.getConnectionUri();
  await migrateToLatest(templateUrl);
  project.provide('templateDatabaseUrl', templateUrl);
  return async () => {
    await container.stop();
  };
}

declare module 'vitest' {
  export interface ProvidedContext {
    templateDatabaseUrl: string;
  }
}
```

```ts
// packages/db/src/testing.ts
import { randomUUID } from 'node:crypto';
import pg from 'pg';

export async function createTestDatabase(templateUrl: string) {
  const template = new URL(templateUrl);
  const templateName = template.pathname.slice(1);
  const name = `t_${randomUUID().replaceAll('-', '')}`;   // generated, never user input

  const adminUrl = new URL(templateUrl);
  adminUrl.pathname = '/postgres';
  const admin = new pg.Client({ connectionString: adminUrl.toString() });
  await admin.connect();
  try {
    await admin.query('SELECT pg_advisory_lock(4242)');     // one copy at a time from the template
    await admin.query(`CREATE DATABASE ${name} TEMPLATE ${templateName}`);
  } finally {
    await admin.query('SELECT pg_advisory_unlock(4242)');
    await admin.end();
  }

  const url = new URL(templateUrl);
  url.pathname = `/${name}`;
  return {
    url: url.toString(),
    async drop() {
      const c = new pg.Client({ connectionString: adminUrl.toString() });
      await c.connect();
      await c.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
      await c.end();
    },
  };
}
```

```ts
// in a test file
import { inject } from 'vitest';

let testDb: Awaited<ReturnType<typeof createTestDatabase>>;
beforeAll(async () => { testDb = await createTestDatabase(inject('templateDatabaseUrl')); });
afterAll(async () => { await testDb.drop(); });
```

### 14.3 The mock target

`tools/mock-target` is a small Node server that behaves like good and bad websites and like the alert providers. It makes every network test deterministic and never touches the real internet.

| Route or port | Behaviour |
|---|---|
| `GET /ok` | 200 with a short body |
| `GET /status/:code` | Responds with that status |
| `GET /slow/:ms` | Waits, then 200 |
| `GET /hang` | Accepts the connection and never responds |
| `GET /trickle` | Sends one byte every 2 seconds, forever |
| `GET /redirect/:n` | A chain of `n` redirects ending at `/ok` |
| `GET /redirect-loop` | Redirects to itself |
| `GET /redirect-to?url=` | 302 to any URL (tests redirect-to-private) |
| `GET /redirect-cross-origin` | Redirects to a second port, to test header stripping |
| `GET /headers` | Echoes the request headers as JSON |
| `GET /big/:mb` | Streams that many megabytes |
| `GET /gzip-bomb` | A small gzip body that expands to about 1 GB |
| `GET /keyword?text=` | HTML containing the text; `?charset=windows-1252` for encoding tests |
| `GET /json/:name` | JSON fixtures; `/json/invalid` returns broken JSON |
| `GET /flaky?every=3` | Fails every third request |
| `GET /site/:name` and `POST /control/site/:name` | A named site you switch up or down from tests or demos |
| `GET /latency?median=&p99=` | Random latency for load tests |
| HTTPS port 4443 | Certificate from a test CA, valid for `localhost` and `127.0.0.1` |
| HTTPS ports 4444, 4445, 4446 | Expired, wrong hostname, self-signed |
| `POST /fake/telegram/bot:token/:method` | Fake Telegram Bot API (`sendMessage`, `getUpdates`) |
| `POST /fake/discord/*`, `/fake/slack/*`, `/fake/webhook/*` | Fake providers that record what they receive |
| `GET /fake/inbox`, `POST /control/provider/:name` | Read recorded messages; make a provider return 500, 429 or hang |

Generate the test certificates with a script using `node-forge`, which can set any validity dates (needed for the expired certificate). The probe accepts the test CA only when tests pass it in explicitly.

### 14.4 Rules for every test

- Each test creates its own users and monitors.
- Tests pass alone and in any order.
- Assert on outcomes users care about: status codes, incidents, alert rows, messages received by the fake providers.
- A test that fails sometimes is a bug, in the code or in the test. Fix it at once.

---

## 15. Build Plan

Sixteen milestones, in order. Every milestone uses the same layout:

| Part | What it tells you |
|---|---|
| **Goal** | What exists when you finish |
| **Why it matters** | The real problem it solves |
| **Concepts used** | Numbers from section 6 to read first |
| **Build checklist** | Everything to create |
| **How to build it** | Steps with the key code |
| **Code style notes** | Rules for this milestone, on top of section 13 |
| **Tests you must write** | The proof that it works |
| **Try it yourself** | Commands to see it working |
| **Definition of done** | Don't merge until every item is true |
| **Beware** | Traps for this milestone (section 16 has them all) |
| **Interview questions** | What this milestone prepares you to answer |

---

### M0: Project Setup and Tooling

**Goal:** a monorepo where web, API and worker start, lint, type-check and test locally and in CI, with PostgreSQL and Mailpit running in Docker.

**Why it matters:** sixteen milestones of work rest on this feedback loop. Fixing workspace and CI problems now is cheap; later they block everything.

**Concepts used:** 6, 7, 38, 39.

**Build checklist**

- [ ] Workspace, root config and packages from section 12.3.
- [ ] `compose.yaml` with PostgreSQL and Mailpit; both healthy.
- [ ] `apps/web` from the React Router template, switched to `ssr: false` with pre-rendering.
- [ ] `apps/api` answering `GET /api/health`.
- [ ] `apps/worker` starting, logging its roles, stopping cleanly on Ctrl+C.
- [ ] `packages/shared` with `worstCaseDetectSeconds()` and its first unit test.
- [ ] Vitest with separate unit and integration projects.
- [ ] ESLint with the probe fence, Prettier, `.gitignore`, `.env.example`.
- [ ] GitHub Actions workflow.
- [ ] README stub and the first decision record.

**How to build it**

1. Follow section 12.3 to create the workspace, packages and config files.
2. Start the services: `docker compose up -d`, then `docker compose ps` should show both healthy.
3. A first API:

    ```ts
    // apps/api/src/main.ts
    import express from 'express';

    const app = express();
    app.get('/api/health', (_req, res) => {
      res.json({ status: 'ok' });
    });

    const server = app.listen(3000, () => console.log('api listening on :3000'));
    process.on('SIGTERM', () => server.close());
    process.on('SIGINT', () => server.close());
    ```

4. A first worker that shuts down properly:

    ```ts
    // apps/worker/src/main.ts
    const roles = (process.env.WORKER_ROLES ?? 'engine,notifier,jobs').split(',');
    console.log(`worker starting roles: ${roles.join(', ')}`);

    const timer = setInterval(() => {}, 60_000);   // keeps the process alive until real loops exist

    function stop(signal: string) {
      console.log(`received ${signal}, shutting down`);
      clearInterval(timer);
    }
    process.on('SIGTERM', () => stop('SIGTERM'));
    process.on('SIGINT', () => stop('SIGINT'));
    ```

5. The first piece of shared logic:

    ```ts
    // packages/shared/src/detect-time.ts
    export type DetectionSettings = {
      intervalSeconds: number;
      failureThreshold: number;
      retryDelaySeconds: number;
      timeoutMs: number;
    };

    /** Worst-case seconds from a real failure to the confirming check (section 8.3). */
    export function worstCaseDetectSeconds(s: DetectionSettings): number {
      const timeout = s.timeoutMs / 1000;
      return Math.round(s.intervalSeconds + (s.failureThreshold - 1) * (s.retryDelaySeconds + timeout) + timeout);
    }
    ```

6. Vitest with two projects: fast unit tests that never need Docker, and integration tests that do:

    ```ts
    // vitest.config.ts
    import { defineConfig } from 'vitest/config';

    export default defineConfig({
      test: {
        projects: [
          {
            extends: true,
            test: {
              name: 'unit',
              include: ['{apps,packages,tools}/*/src/**/*.test.ts'],
              exclude: ['**/*.int.test.ts', '**/node_modules/**'],
            },
          },
          {
            extends: true,
            test: {
              name: 'integration',
              include: ['{apps,packages,tools}/*/src/**/*.int.test.ts'],
              globalSetup: ['./vitest.global-setup.ts'],
              testTimeout: 30_000,
              hookTimeout: 60_000,
            },
          },
        ],
      },
    });
    ```

    Run one project with `pnpm vitest run --project unit`. The global setup from section 14.2 can start empty and gain the database in M2.

7. CI:

    ```yaml
    # .github/workflows/ci.yml
    name: ci
    on: [push, pull_request]
    jobs:
      check:
        runs-on: ubuntu-latest
        steps:
          - uses: actions/checkout@v4
          - uses: pnpm/action-setup@v4          # reads "packageManager" from package.json
          - uses: actions/setup-node@v4
            with:
              node-version: 24
              cache: pnpm
          - run: pnpm install --frozen-lockfile
          - run: pnpm lint
          - run: pnpm typecheck
          - run: pnpm test
          - run: pnpm build
    ```

    GitHub's Ubuntu runners include Docker, so Testcontainers works there.

8. Write `docs/decisions/0001-pern-monorepo-with-postgres-as-queue.md` using the template in section 22.

**Code style notes:** every package has a `typecheck` script; the root runs them all. Keep `main.ts` files tiny: they wire things together and handle signals, nothing else.

**Tests you must write**

- `worstCaseDetectSeconds`: the defaults give 390; threshold 1 gives `interval + timeout`; a higher threshold increases the result by `retry + timeout` per step.

**Try it yourself**

```bash
docker compose up -d
pnpm install
pnpm dev                                   # web on :5173, api on :3000, worker logs its roles
curl -s localhost:3000/api/health | jq     # {"status":"ok"}
pnpm lint && pnpm typecheck && pnpm test
```

**Definition of done**

- [ ] `pnpm dev` starts everything; the template page loads at http://localhost:5173.
- [ ] CI is green on GitHub.
- [ ] A fresh clone runs with only the README's instructions.

**Beware**

- Docker not running makes integration tests fail with "Could not find a working container runtime".
- pnpm silently skipping dependency build scripts: read its warnings and run `pnpm approve-builds`.
- Don't commit `.env`, `node_modules`, `dist` or `build`.

**Interview questions**

- How is the repository organised, and what is each package allowed to import?
- What does CI check, and why does each step matter?

---

### M1: The Safe Probe and the Mock Target

**Goal:** `packages/probe` performs HTTP and HTTPS requests to user-supplied URLs safely and measures them: it blocks private and reserved addresses at every hop, times every phase, follows redirects by hand, caps and decompresses bodies safely, verifies certificates, and returns either a result or a classified failure. A mock target makes all of this testable offline.

**Why it matters:** this is the riskiest code in the product. A mistake here lets a stranger read your cloud credentials or probe your internal network, or lets a hostile server exhaust your worker's memory. Every later milestone trusts it.

**Concepts used:** 2, 3, 4, 5, 8, 9, 10, 11, 12, 39.

**Build checklist**

- [ ] `tools/mock-target` with the routes and ports in section 14.3, and a certificate script.
- [ ] `packages/core/src/targets/address.ts`: public-address rules (pure, no network; the API reuses them in M4).
- [ ] `packages/core/src/targets/target.ts`: URL parsing and validation, throwing `TargetNotAllowedError`.
- [ ] `packages/probe/src/lookup.ts`: DNS resolution that checks every address.
- [ ] `packages/probe/src/http-request.ts`: one timed request.
- [ ] `packages/probe/src/body.ts`: decompression, size cap.
- [ ] `packages/probe/src/http-probe.ts`: redirects, deadline, the public `probeHttp()`.
- [ ] `packages/probe/src/classify.ts`: error codes to failure reasons.
- [ ] Failure reasons in `packages/shared` (section 8.11).
- [ ] Unit tests, integration tests and the SSRF suite.
- [ ] A small script to try the probe from the terminal.
- [ ] Decision record on the SSRF approach.

**How to build it**

1. **The mock target.** A plain Express app on port 4000 plus HTTPS servers on 4443 to 4446 with generated certificates. The tricky routes:

    ```ts
    app.get('/hang', (_req, _res) => {
      // Never respond. The socket stays open until the client gives up.
    });

    app.get('/trickle', (_req, res) => {
      res.writeHead(200, { 'content-type': 'text/plain' });
      const timer = setInterval(() => res.write('.'), 2000);
      res.on('close', () => clearInterval(timer));
    });

    const bomb = zlib.gzipSync(Buffer.alloc(1024 * 1024 * 1024));   // about 1 MB compressed; build once at startup
    app.get('/gzip-bomb', (_req, res) => {
      res.writeHead(200, { 'content-type': 'text/html', 'content-encoding': 'gzip' });
      res.end(bomb);
    });
    ```

2. **Public-address rules.** Node's `net.BlockList` matches addresses against CIDR ranges:

    ```ts
    // packages/core/src/targets/address.ts
    import net from 'node:net';

    const BLOCKED_V4: Array<[string, number]> = [
      ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
      ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24],
      ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24],
      ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
    ];
    const BLOCKED_V6: Array<[string, number]> = [
      ['64:ff9b::', 96], ['64:ff9b:1::', 48], ['100::', 64], ['2001::', 32],
      ['2001:db8::', 32], ['2002::', 16],
    ];

    const blockedV4 = new net.BlockList();
    for (const [address, prefix] of BLOCKED_V4) blockedV4.addSubnet(address, prefix, 'ipv4');

    const globalUnicastV6 = new net.BlockList();
    globalUnicastV6.addSubnet('2000::', 3, 'ipv6');

    const blockedV6 = new net.BlockList();
    for (const [address, prefix] of BLOCKED_V6) blockedV6.addSubnet(address, prefix, 'ipv6');

    /** True only for addresses on the public internet. */
    export function isPublicAddress(address: string): boolean {
      switch (net.isIP(address)) {
        case 4:
          return !blockedV4.check(address, 'ipv4');
        case 6:
          // Only global unicast (2000::/3), minus translation and documentation ranges.
          // This also rejects ::1, fc00::/7, fe80::/10, multicast and IPv4-mapped (::ffff:a.b.c.d).
          return globalUnicastV6.check(address, 'ipv6') && !blockedV6.check(address, 'ipv6');
        default:
          return false;
      }
    }
    ```

    Allowing IPv6 only from `2000::/3` is an allowlist, which is safer than trying to list every bad range. IPv4-mapped IPv6 addresses (`::ffff:127.0.0.1`) are rejected outright; real sites never need them.

3. **Validate the URL before anything else:**

    ```ts
    // packages/core/src/targets/target.ts
    import net from 'node:net';
    import { isPublicAddress } from './address';

    const ALLOWED_PORTS = new Set([80, 443, 8080, 8443]);
    const BLOCKED_SUFFIXES = ['.localhost', '.local', '.internal', '.home.arpa'];

    export class TargetNotAllowedError extends Error {}

    export type TargetPolicy = { allowPrivateTargets: boolean; allowAnyPort: boolean; blockedHosts: Set<string> };

    export function parseTarget(raw: string, policy: TargetPolicy): URL {
      let url: URL;
      try {
        url = new URL(raw);
      } catch {
        throw new TargetNotAllowedError('Not a valid URL');
      }
      if (url.protocol !== 'http:' && url.protocol !== 'https:') {
        throw new TargetNotAllowedError('Only http and https URLs are allowed');
      }
      if (url.username || url.password) {
        throw new TargetNotAllowedError('Put credentials in headers, not in the URL');
      }
      const port = url.port ? Number(url.port) : url.protocol === 'https:' ? 443 : 80;
      if (!policy.allowAnyPort && !ALLOWED_PORTS.has(port)) {
        throw new TargetNotAllowedError(`Port ${port} is not allowed`);
      }
      const host = hostOf(url);
      if (policy.blockedHosts.has(host) || host === 'localhost' || BLOCKED_SUFFIXES.some((s) => host.endsWith(s))) {
        throw new TargetNotAllowedError('This host is not allowed');
      }
      if (net.isIP(host) && !policy.allowPrivateTargets && !isPublicAddress(host)) {
        throw new TargetNotAllowedError('Private, local and reserved addresses are not allowed');
      }
      return url;
    }

    /** URL.hostname keeps brackets around IPv6 addresses; strip them. */
    export function hostOf(url: URL): string {
      const h = url.hostname.toLowerCase();
      return h.startsWith('[') ? h.slice(1, -1) : h;
    }
    ```

    The WHATWG URL parser already normalises tricky IPv4 forms: `http://2130706433/`, `http://0x7f.1/` and `http://127.1/` all become `127.0.0.1` before the check runs. That's why the code checks the parsed `hostname`, never the raw string.

    IP-literal URLs need this explicit check because Node skips the `lookup` function when the host is already an address.

4. **Resolve names safely.** The probe passes its own `lookup` function to `http.request`. It resolves with c-ares (no thread pool), rejects the request if **any** address is non-public, records DNS timing, and supports Node's `all: true` mode (used by Happy Eyeballs, which tries IPv6 and IPv4):

    ```ts
    // packages/probe/src/lookup.ts
    import type { LookupFunction } from 'node:net';
    import { isPublicAddress } from '@watchdog/core';
    import { ProbeError } from './errors';

    export type Resolver = {
      resolve4(host: string): Promise<string[]>;
      resolve6(host: string): Promise<string[]>;
    };

    type Address = { address: string; family: 4 | 6 };

    export function createSafeLookup(resolver: Resolver, allowPrivate: boolean, marks: Marks): LookupFunction {
      return (hostname, options, callback) => {
        marks.dnsStart ??= performance.now();
        resolveAll(resolver, hostname).then(
          (all) => {
            marks.dnsEnd = performance.now();
            const wanted = options.family === 4 || options.family === 6
              ? all.filter((a) => a.family === options.family)
              : all;
            if (wanted.length === 0) {
              callback(Object.assign(new Error(`No address for ${hostname}`), { code: 'ENOTFOUND' }), '', 4);
              return;
            }
            if (!allowPrivate && wanted.some((a) => !isPublicAddress(a.address))) {
              callback(new ProbeError('blocked_target', `${hostname} resolves to a private or reserved address`), '', 4);
              return;
            }
            if (options.all) callback(null, wanted);
            else callback(null, wanted[0]!.address, wanted[0]!.family);
          },
          (error: unknown) => {
            marks.dnsEnd = performance.now();
            callback(error as NodeJS.ErrnoException, '', 4);
          },
        );
      };
    }

    async function resolveAll(resolver: Resolver, host: string): Promise<Address[]> {
      const [v4, v6] = await Promise.allSettled([resolver.resolve4(host), resolver.resolve6(host)]);
      const addresses: Address[] = [
        ...(v4.status === 'fulfilled' ? v4.value.map((address) => ({ address, family: 4 as const })) : []),
        ...(v6.status === 'fulfilled' ? v6.value.map((address) => ({ address, family: 6 as const })) : []),
      ];
      if (addresses.length === 0) {
        throw v4.status === 'rejected' ? v4.reason : new Error(`No address for ${host}`);
      }
      return addresses;
    }
    ```

    In production the resolver is `new dns.promises.Resolver({ timeout: 3000, tries: 2 })`. Tests inject a fake resolver to simulate private answers, mixed answers and rebinding. Because the socket connects to exactly the address this function returned, a second, different DNS answer can't sneak in: that is what defeats DNS rebinding.

5. **One timed request.** Each request records the marks from section 8.2 and enforces the shared deadline:

    ```ts
    // packages/probe/src/http-request.ts (core of it)
    export function sendOnce(input: OnceInput, deps: ProbeDeps): Promise<OnceResult> {
      return new Promise((resolve, reject) => {
        const marks: Marks = { start: performance.now() };
        const remaining = input.deadline - marks.start;
        if (remaining <= 0) {
          reject(new ProbeError('timeout', 'No time left before the deadline', marks));
          return;
        }
        const transport = input.url.protocol === 'https:' ? https : http;
        const req = transport.request(input.url, {
          method: input.method,
          headers: { 'user-agent': deps.userAgent, 'accept-encoding': 'gzip, deflate, br', connection: 'close', ...input.headers },
          agent: false,                       // a fresh connection every time
          lookup: createSafeLookup(deps.resolver, deps.policy.allowPrivateTargets, marks),
          ca: deps.extraCa,                   // tests only; undefined in production
          rejectUnauthorized: true,           // never turn this off
          maxHeaderSize: 32 * 1024,
        });

        const timer = setTimeout(() => {
          const reason = marks.connect === undefined ? 'connect_timeout' : 'timeout';
          req.destroy(new ProbeError(reason, `No complete response within ${Math.round(input.totalTimeoutMs)} ms`, marks));
        }, remaining);

        req.on('socket', (socket) => {
          socket.once('connect', () => {
            marks.connect = performance.now();
            marks.remoteAddress = socket.remoteAddress;
          });
          socket.once('secureConnect', () => {
            marks.tls = performance.now();
            marks.tlsInfo = readTlsInfo(socket as tls.TLSSocket);
          });
        });
        req.once('finish', () => { marks.sent = performance.now(); });
        req.once('response', (res) => {
          marks.headers = performance.now();
          readBody(res, deps.maxBodyBytes).then(
            (body) => {
              marks.end = performance.now();
              clearTimeout(timer);
              resolve({ statusCode: res.statusCode ?? 0, headers: res.headers, httpVersion: res.httpVersion, body, marks });
            },
            (error: unknown) => {
              clearTimeout(timer);
              reject(classify(error, marks));
            },
          );
        });
        req.once('error', (error) => {
          clearTimeout(timer);
          reject(classify(error, marks));
        });
        req.end(input.body);
      });
    }
    ```

    `readTlsInfo` uses `socket.getPeerCertificate()` (`valid_from`, `valid_to`, `issuer`, `subjectaltname`, `fingerprint256`) and `socket.getProtocol()` (for example `TLSv1.3`).

6. **Read the body safely.** Decompress according to `Content-Encoding`, count bytes **after** decompression, and stop at the cap:

    ```ts
    // packages/probe/src/body.ts
    import { pipeline, type Readable } from 'node:stream';
    import zlib from 'node:zlib';

    export async function readBody(res: IncomingMessage, maxBytes: number): Promise<BodySample> {
      let wireBytes = 0;
      res.on('data', (chunk: Buffer) => { wireBytes += chunk.length; });

      const decoder = decompressorFor(String(res.headers['content-encoding'] ?? '').toLowerCase());
      const source: Readable = decoder ?? res;
      if (decoder) pipeline(res, decoder, () => {});   // errors surface through the loop below

      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of source as AsyncIterable<Buffer>) {
        const room = maxBytes - size;
        if (chunk.length >= room) {
          chunks.push(chunk.subarray(0, room));
          res.destroy();                                  // stop downloading
          return { bytes: Buffer.concat(chunks), truncated: true, wireBytes };
        }
        chunks.push(chunk);
        size += chunk.length;
      }
      return { bytes: Buffer.concat(chunks), truncated: false, wireBytes };
    }

    function decompressorFor(encoding: string) {
      if (encoding === 'gzip' || encoding === 'x-gzip') return zlib.createGunzip();
      if (encoding === 'br') return zlib.createBrotliDecompress();
      if (encoding === 'deflate') return zlib.createInflate();
      return null;
    }
    ```

    Truncation is not a failure: keyword and JSON checks work on the first 1 MB, and the result records `truncated: true`.

7. **Redirects by hand,** inside one deadline:

    ```ts
    // packages/probe/src/http-probe.ts (the loop)
    const deadline = performance.now() + request.timeoutMs;
    const seen = new Set<string>();
    let url = parseTarget(request.url, deps.policy);
    let method = request.method;
    let body = request.body;
    let headers = request.headers;
    const hops: Hop[] = [];

    for (;;) {
      seen.add(url.href);
      const once = await sendOnce({ url, method, headers, body, deadline, totalTimeoutMs: request.timeoutMs }, deps);
      hops.push(toHop(url, once));
      const location = once.headers.location;
      if (!request.followRedirects || !isRedirect(once.statusCode) || !location) return success(once, hops);

      if (hops.length > request.maxRedirects) throw new ProbeError('too_many_redirects', `More than ${request.maxRedirects} redirects`);
      const next = parseTarget(new URL(location, url).href, deps.policy);   // full validation on every hop
      if (seen.has(next.href)) throw new ProbeError('redirect_loop', `Redirect loop at ${next.href}`);
      if (next.origin !== url.origin) headers = withoutCredentials(headers);  // drop Authorization and Cookie
      if (once.statusCode === 303 || ((once.statusCode === 301 || once.statusCode === 302) && method === 'POST')) {
        method = 'GET';
        body = undefined;
      }
      url = next;
    }
    ```

    `probeHttp()` wraps this in `try`/`catch` and returns the discriminated `ProbeResult` from section 13.1, so callers never deal with exceptions.

8. **Classify errors** into the failure reasons of section 8.11:

    ```ts
    // packages/probe/src/classify.ts
    const BY_CODE: Record<string, FailureReason> = {
      ENOTFOUND: 'dns', ENODATA: 'dns', ESERVFAIL: 'dns', ETIMEOUT: 'dns', EAI_AGAIN: 'dns',
      ECONNREFUSED: 'refused', ECONNRESET: 'reset', EPIPE: 'reset',
      EHOSTUNREACH: 'unreachable', ENETUNREACH: 'unreachable', ETIMEDOUT: 'connect_timeout',
      CERT_HAS_EXPIRED: 'tls', CERT_NOT_YET_VALID: 'tls', DEPTH_ZERO_SELF_SIGNED_CERT: 'tls',
      SELF_SIGNED_CERT_IN_CHAIN: 'tls', UNABLE_TO_VERIFY_LEAF_SIGNATURE: 'tls',
      UNABLE_TO_GET_ISSUER_CERT_LOCALLY: 'tls', ERR_TLS_CERT_ALTNAME_INVALID: 'tls',
    };

    export function classify(error: unknown, marks: Marks): ProbeError {
      if (error instanceof ProbeError) return error;
      if (error instanceof TargetNotAllowedError) return new ProbeError('blocked_target', error.message, marks);
      const code = (error as NodeJS.ErrnoException)?.code ?? '';
      const reason =
        BY_CODE[code] ??
        (code.startsWith('ERR_SSL_') || code.startsWith('ERR_TLS_') ? 'tls'
          : code.startsWith('HPE_') || code.startsWith('Z_') ? 'protocol'
          : 'unknown');
      return new ProbeError(reason, shortMessage(error), marks, code);
    }
    ```

    Note the two similar codes: `ETIMEOUT` comes from the DNS resolver, `ETIMEDOUT` from a socket.

9. **A terminal script** (`packages/probe/scripts/try.ts`) that prints the result of probing a URL, so you can compare against `curl -w` timings.

**Code style notes**

- Nothing outside `packages/probe` calls `http.request`, `https.request`, `fetch` or `net.connect` with user data. The lint rule enforces the import; reviews enforce the rest.
- The probe returns facts (status, headers, bytes, timings). Deciding whether a result is "good" belongs to the rules in `packages/core` (M5).
- Every policy relaxation (`allowPrivateTargets`, `allowAnyPort`, `extraCa`) is an explicit option, defaulting to the safe value.

**Tests you must write**

- `address.test.ts` (unit, table-driven): one address from every blocked IPv4 range is rejected; `8.8.8.8`, `1.1.1.1` and `93.184.215.14` are accepted; `::1`, `fe80::1`, `fd00::1`, `::ffff:127.0.0.1`, `64:ff9b::7f00:1`, `2002:7f00:1::1` and `2001:db8::1` are rejected; `2606:4700:4700::1111` is accepted.
- `target.test.ts` (unit): `ftp:` and `file:` rejected; `http://user:pass@x` rejected; port 22 rejected; `http://2130706433/`, `http://0x7f.1/`, `http://127.1/`, `http://[::1]/`, `http://localhost/` and `http://printer.local/` rejected; `https://example.com:443/` accepted.
- `lookup.test.ts` (unit, fake resolver): a name resolving only to `10.0.0.5` is blocked; a name with one public and one private address is blocked; `all: true` returns every address; DNS failures carry their code.
- `probe.int.test.ts` (mock target, with `allowPrivateTargets` and `allowAnyPort`):
    - `/ok` returns 200, all phase timings present, and the phases add up to roughly the total;
    - two checks in a row both show a non-zero connect time (no connection reuse);
    - `/redirect/3` records three hops; `/redirect-loop` gives `redirect_loop`; `/redirect/9` with a limit of 5 gives `too_many_redirects`;
    - `/redirect-cross-origin` to `/headers` on the other port shows no `Authorization` header;
    - a 303 after a POST is followed with a GET;
    - `/big/5` stops at 1 MB with `truncated: true`; `/gzip-bomb` stops at 1 MB and the process memory stays flat;
    - `/hang` fails with `timeout` within the deadline plus 300 ms; `/trickle` fails with `timeout` too;
    - a closed port gives `refused`;
    - ports 4444, 4445 and 4446 give `tls` with the codes `CERT_HAS_EXPIRED`, `ERR_TLS_CERT_ALTNAME_INVALID` and a self-signed code; port 4443 with the test CA succeeds with certificate details.
- `ssrf.int.test.ts` (mock target, `allowPrivateTargets: false`, `allowAnyPort: true`):
    - every URL form pointing at the mock target's address is blocked before any connection (assert the mock target received nothing);
    - `/redirect-to?url=http://127.0.0.1:4000/ok` from an allowed starting point is blocked at the second hop;
    - a fake resolver that answers public first and private on the second call can't produce a connection to the private address.

**Try it yourself**

```bash
pnpm --filter @watchdog/probe try https://example.com
pnpm --filter @watchdog/probe try http://169.254.169.254/latest/meta-data/   # blocked_target
curl -s -o /dev/null -w 'dns %{time_namelookup} connect %{time_connect} tls %{time_appconnect} ttfb %{time_starttransfer} total %{time_total}\n' https://example.com
```

`curl` reports cumulative times; subtract consecutive values to compare with the probe's phases.

**Definition of done**

- [ ] All tests pass, including the SSRF suite, 10 runs in a row.
- [ ] The probe never crashes the process, whatever the target does.
- [ ] Decision record `0002-ssrf-guard-design.md` lists the blocked ranges and why IPv6 uses an allowlist.

**Beware**

- **Checking the URL string instead of the resolved address** misses every hostname that points at a private IP.
- **Resolving once to check and letting the socket resolve again** reopens the door to DNS rebinding. Connect to what you checked.
- **Forgetting IP literals:** Node doesn't call `lookup` for them.
- **Forgetting `options.all`:** with Happy Eyeballs on, Node asks for every address; returning one string breaks connections or skips the check.
- **Counting compressed bytes:** a 1 MB gzip body can be 1 GB uncompressed. Count after decompression.
- **Relying on an idle timeout:** a trickling server never goes idle. Use one total deadline.
- **`rejectUnauthorized: false`** would send users' secret headers to anyone in the middle. Never.
- **Forwarding `Authorization` to another host on redirect** leaks users' API keys.

**Interview questions**

- What is SSRF, and how does your probe prevent it, including DNS rebinding?
- How do you measure DNS, connect, TLS and server time separately in Node?
- What can a hostile server do to your checker, and what stops each attack?

---

### M2: API Foundation and Database

**Goal:** an Express 5 API with request IDs, structured logs, one error format, Zod validation, health and readiness endpoints and graceful shutdown; a Kysely database package with a migration runner, the first migration and generated types; integration tests against a real database.

**Why it matters:** every endpoint after this inherits these patterns. Getting errors, logging and database access right once saves fixing them in thirty places.

**Concepts used:** 13, 15, 19, 26, 39.

**Build checklist**

- [ ] `packages/db`: `createDb()`, migration index, `migrateToLatest()`, `migrate` and `codegen` scripts, `createTestDatabase()`.
- [ ] Migration `0001_plans_and_job_state` (section 10.3).
- [ ] `apps/api/src/app.ts` with `createApp(deps)`; `main.ts` with graceful shutdown.
- [ ] Middleware: request ID, pino-http logging, JSON body limit, error handler, not-found handler.
- [ ] `AppError`, error codes in `packages/shared`, `parse()` validation helper.
- [ ] `GET /api/health` and `GET /api/ready`.
- [ ] Global test setup with Testcontainers (section 14.2).

**How to build it**

1. **Connecting to PostgreSQL:**

    ```ts
    // packages/db/src/create-db.ts (src/index.ts re-exports this and migrateToLatest)
    import { Kysely, PostgresDialect } from 'kysely';
    import pg from 'pg';
    import type { DB } from './schema.generated';

    // BIGINT and COUNT(*) arrive as strings by default; our values fit safely in a JS number.
    pg.types.setTypeParser(pg.types.builtins.INT8, (value) => Number(value));

    export function createDb(connectionString: string, options: { max?: number; statementTimeoutMs?: number } = {}) {
      const pool = new pg.Pool({
        connectionString,
        max: options.max ?? 10,
        options: `-c TimeZone=UTC -c statement_timeout=${options.statementTimeoutMs ?? 15000}`,
      });
      const db = new Kysely<DB>({ dialect: new PostgresDialect({ pool }) });
      return { db, pool };
    }

    export type Db = Kysely<DB>;
    ```

2. **Running migrations** with a provider that returns the bundled list (section 10.2):

    ```ts
    // packages/db/src/migrate.ts
    import { Migrator } from 'kysely';
    import { createDb } from './create-db';
    import { migrations } from './migrations';

    export async function migrateToLatest(connectionString: string): Promise<void> {
      const { db } = createDb(connectionString, { max: 1, statementTimeoutMs: 0 });
      const migrator = new Migrator({ db, provider: { getMigrations: async () => migrations } });
      const { error, results } = await migrator.migrateToLatest();
      for (const r of results ?? []) console.log(`${r.status}: ${r.migrationName}`);
      await db.destroy();
      if (error) throw error;
    }
    ```

    Kysely runs PostgreSQL migrations inside a transaction and takes a lock, so two processes can't migrate at once. Add the `migrate` script (`tsx --env-file=../../.env src/cli/migrate.ts`) and a `codegen` script running `kysely-codegen` against `DATABASE_URL`, writing `src/schema.generated.ts`. When partitions exist (M5), use its exclude-pattern option so the daily `checks_*` tables aren't generated as separate types.

3. **Errors.** One error class and one list of codes, shared with the web app:

    ```ts
    // packages/shared/src/errors.ts
    export const ERROR_STATUS = {
      VALIDATION_FAILED: 400, UNAUTHENTICATED: 401, BAD_ORIGIN: 403, ACCOUNT_DISABLED: 403,
      FORBIDDEN: 403, NOT_FOUND: 404, PAYLOAD_TOO_LARGE: 413, QUOTA_EXCEEDED: 422,
      INTERVAL_TOO_SHORT: 422, TARGET_NOT_ALLOWED: 422, TARGET_RATE_LIMIT: 422,
      CHANNEL_NOT_VERIFIED: 422, CHANNEL_TYPE_NOT_IN_PLAN: 422, LINK_CODE_EXPIRED: 422,
      RATE_LIMITED: 429, INTERNAL_ERROR: 500, SERVICE_UNAVAILABLE: 503,
    } as const;
    export type ErrorCode = keyof typeof ERROR_STATUS;

    export class AppError extends Error {
      readonly code: ErrorCode;
      readonly fields: Record<string, string[]> | null;
      constructor(code: ErrorCode, message: string, fields: Record<string, string[]> | null = null) {
        super(message);
        this.code = code;
        this.fields = fields;
      }
    }
    ```

    ```ts
    // apps/api/src/middleware/validate.ts
    import { z } from 'zod';
    import { AppError } from '@watchdog/shared';

    export function parse<T>(schema: z.ZodType<T>, value: unknown): T {
      const result = schema.safeParse(value);
      if (!result.success) {
        const fields = z.flattenError(result.error).fieldErrors as Record<string, string[]>;
        throw new AppError('VALIDATION_FAILED', 'Some fields are invalid', fields);
      }
      return result.data;
    }
    ```

    ```ts
    // apps/api/src/middleware/error-handler.ts
    export function errorHandler(logger: Logger): ErrorRequestHandler {
      return (err, req, res, _next) => {
        const appError = toAppError(err);
        if (appError.code === 'INTERNAL_ERROR' || appError.code === 'SERVICE_UNAVAILABLE') {
          logger.error({ err, requestId: req.id }, 'request failed');
        }
        res.status(ERROR_STATUS[appError.code]).json({
          error: { code: appError.code, message: appError.message, fields: appError.fields, requestId: req.id },
        });
      };
    }

    function toAppError(err: unknown): AppError {
      if (err instanceof AppError) return err;
      const e = err as { type?: string; code?: string };
      if (e.type === 'entity.parse.failed') return new AppError('VALIDATION_FAILED', 'The body is not valid JSON');
      if (e.type === 'entity.too.large') return new AppError('PAYLOAD_TOO_LARGE', 'The body is too large');
      if (e.code === 'ECONNREFUSED' || e.code === '57P01' || e.code === '57P03') {
        return new AppError('SERVICE_UNAVAILABLE', 'Temporarily unavailable, please retry');
      }
      return new AppError('INTERNAL_ERROR', 'Something went wrong');
    }
    ```

4. **The app factory.** Dependencies are passed in, so tests can build an app against a test database:

    ```ts
    // apps/api/src/app.ts
    export type AppDeps = { db: Db; env: Env; logger: Logger };

    export function createApp(deps: AppDeps): Express {
      const app = express();
      app.disable('x-powered-by');
      app.set('trust proxy', 1);           // exactly one proxy (Caddy) in front; see Beware
      app.use(pinoHttp({
        logger: deps.logger,
        genReqId: (req, res) => {
          const incoming = req.headers['x-request-id'];
          const id = typeof incoming === 'string' && /^[A-Za-z0-9-]{1,64}$/.test(incoming) ? incoming : randomUUID();
          res.setHeader('x-request-id', id);
          return id;
        },
      }));
      // M3 mounts Better Auth here, before express.json()
      app.use(express.json({ limit: '100kb' }));
      app.use('/api', healthRouter(deps));
      app.use((_req, _res, next) => next(new AppError('NOT_FOUND', 'Not found')));
      app.use(errorHandler(deps.logger));
      return app;
    }
    ```

    ```ts
    // apps/api/src/routes/health.ts
    export function healthRouter({ db }: AppDeps): Router {
      const router = Router();
      router.get('/health', (_req, res) => { res.json({ status: 'ok' }); });
      router.get('/ready', async (_req, res) => {
        await sql`SELECT 1`.execute(db);   // throws -> SERVICE_UNAVAILABLE through the error handler
        res.json({ status: 'ready' });
      });
      return router;
    }
    ```

5. **Graceful shutdown** in `main.ts`: on `SIGTERM`, stop accepting connections (`server.close()`), force-close lingering ones after 10 seconds (`server.closeAllConnections()`), then `db.destroy()` and exit.

6. **Logger:** `pino({ level: env.LOG_LEVEL, redact: ['req.headers.authorization', 'req.headers.cookie', 'res.headers["set-cookie"]'] })`. In development, pipe through `pino-pretty` for readable output.

**Code style notes**

- `app.ts` never reads `process.env` or opens connections; `main.ts` does, then passes them in.
- Every route file exports a function that takes dependencies and returns a `Router`.
- Never `res.status(500).json(...)` by hand: throw `AppError` and let the handler format it.

**Tests you must write**

- `migrations.int.test.ts`: all migrations apply to an empty database; running again applies nothing; the free plan exists.
- `health.int.test.ts` (Supertest): `/api/health` 200; `/api/ready` 200 with the database; 503 `SERVICE_UNAVAILABLE` when the app's pool points at a closed port.
- `errors.int.test.ts`: unknown route → 404 in the standard shape with a `requestId`; invalid JSON → 400 `VALIDATION_FAILED`; a 200 KB body → 413; a thrown non-`AppError` → 500 with no stack trace or internal message in the body.
- `request-id.int.test.ts`: a safe incoming `X-Request-Id` is echoed; an unsafe one is replaced.

**Try it yourself**

```bash
pnpm db:migrate
pnpm db:types
pnpm dev
curl -si localhost:3000/api/ready
curl -si localhost:3000/api/nope -H 'X-Request-Id: demo-123'
docker compose stop postgres && curl -si localhost:3000/api/ready && docker compose start postgres
```

**Definition of done**

- [ ] Every error response follows section 11.5 and includes `requestId`.
- [ ] Logs are JSON with request IDs, and redact cookies and authorization headers.
- [ ] Integration tests run against a real database created from the template.
- [ ] Decision record `0003-kysely-and-sql-migrations.md`.

**Beware**

- `CREATE INDEX CONCURRENTLY` can't run inside a transaction, and Kysely wraps migrations in one. Use plain `CREATE INDEX` while tables are small.
- `trust proxy` set to `true` lets any client fake its IP with `X-Forwarded-For`. Trust exactly the number of proxies you have.
- Express 5 leaves `req.body` undefined unless a body parser ran. Validate it like everything else.
- BIGINT values arrive as strings unless you set the type parser; mixing strings and numbers breaks maths silently (`"5" + 1 === "51"`).

**Interview questions**

- How does your API turn any error into a safe, consistent response?
- How do your integration tests get an isolated real database quickly?
- What happens to in-flight requests when the API is redeployed?

---

### M3: Authentication, Profiles and Plans

**Goal:** people can sign up, verify their email, sign in and out, and reset their password (optionally with Google or GitHub). Every API request knows the current user, their plan and role. State-changing requests are protected against CSRF, sign-in is rate-limited, and accounts can be deleted or disabled.

**Why it matters:** everything else is per user. A single mistake here (an unverified account running monitors, a missing CSRF check, a disabled user still signed in) undermines the whole product.

**Concepts used:** 13, 14, 16, 17, 37.

**Build checklist**

- [ ] Better Auth configured; its tables generated and added as migration `0002_auth`.
- [ ] Migration `0003_profiles_and_audit`.
- [ ] A mailer in `packages/core` (Nodemailer over `SMTP_URL`) with account-email templates.
- [ ] Better Auth mounted at `/api/auth/*splat` before `express.json()`.
- [ ] `requireUser` and `requireAdmin` middleware; profiles created on first request.
- [ ] Origin check on state-changing `/api/v1` requests.
- [ ] Rate limiting for the app API.
- [ ] `GET`, `PATCH`, `DELETE /api/v1/me`.
- [ ] A script to make a user admin; audit rows for sign-ups, deletions and role changes.
- [ ] Test helpers to create a signed-in user quickly.

**How to build it**

1. **Configure Better Auth:**

    ```ts
    // apps/api/src/auth.ts
    import { betterAuth } from 'better-auth';

    export function createAuth({ pool, env, mailer, logger }: AuthDeps) {
      return betterAuth({
        database: pool,
        baseURL: env.BETTER_AUTH_URL,
        secret: env.BETTER_AUTH_SECRET,
        trustedOrigins: [env.APP_URL],
        emailAndPassword: {
          enabled: true,
          requireEmailVerification: true,
          minPasswordLength: 10,
          sendResetPassword: async ({ user, url }) => {
            void mailer.sendAccountEmail(user.email, 'Reset your Watchdog password', resetPasswordEmail(url))
              .catch((err) => logger.error({ err }, 'reset email failed'));
          },
        },
        emailVerification: {
          sendOnSignUp: true,
          autoSignInAfterVerification: true,
          sendVerificationEmail: async ({ user, url }) => {
            void mailer.sendAccountEmail(user.email, 'Verify your email for Watchdog', verifyEmail(url))
              .catch((err) => logger.error({ err }, 'verification email failed'));
          },
        },
        socialProviders: {
          ...(env.GOOGLE_CLIENT_ID && { google: { clientId: env.GOOGLE_CLIENT_ID, clientSecret: env.GOOGLE_CLIENT_SECRET } }),
          ...(env.GITHUB_CLIENT_ID && { github: { clientId: env.GITHUB_CLIENT_ID, clientSecret: env.GITHUB_CLIENT_SECRET } }),
        },
        rateLimit: { enabled: true, storage: 'database' },
      });
    }
    ```

    Emails are started but not awaited: if the response waited for the email provider, response times would reveal whether an address has an account.

2. **Generate its tables** with Better Auth's CLI `generate` command (check its docs for the current package name), review the SQL, and paste it into migration `0002_auth`. Then add `0003_profiles_and_audit`, migrate, and regenerate types.

3. **Mount it before the JSON parser:**

    ```ts
    import { toNodeHandler } from 'better-auth/node';

    app.all('/api/auth/*splat', toNodeHandler(deps.auth));   // Express 5 wildcard syntax
    app.use(express.json({ limit: '100kb' }));
    ```

4. **Know who is calling:**

    ```ts
    // apps/api/src/middleware/require-user.ts
    import { fromNodeHeaders } from 'better-auth/node';

    export function requireUser({ auth, db }: AppDeps): RequestHandler {
      return async (req, _res, next) => {
        const session = await auth.api.getSession({ headers: fromNodeHeaders(req.headers) });
        if (!session) throw new AppError('UNAUTHENTICATED', 'Please sign in');

        const profile = await ensureProfile(db, session.user.id);
        if (profile.disabled_at) throw new AppError('ACCOUNT_DISABLED', 'This account has been disabled');

        req.user = {
          id: session.user.id,
          email: session.user.email,
          name: session.user.name,
          role: profile.role,
          planId: profile.plan_id,
          timezone: profile.timezone,
        };
        next();
      };
    }

    async function ensureProfile(db: Db, userId: string) {
      await db.insertInto('profiles').values({ user_id: userId }).onConflict((oc) => oc.column('user_id').doNothing()).execute();
      return db.selectFrom('profiles').selectAll().where('user_id', '=', userId).executeTakeFirstOrThrow();
    }
    ```

    Add `user?: CurrentUser` to Express's `Request` type with a `declare global` block, and a `currentUser(req)` helper that throws if it's missing. `requireAdmin` runs after `requireUser` and throws `FORBIDDEN` unless `role === 'admin'`.

5. **CSRF protection** for your own routes (Better Auth protects its routes with `trustedOrigins`):

    ```ts
    // apps/api/src/middleware/origin-check.ts
    const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

    export function originCheck(appUrl: string): RequestHandler {
      const allowed = new URL(appUrl).origin;
      return (req, _res, next) => {
        if (SAFE_METHODS.has(req.method) || req.get('origin') === allowed) return next();
        throw new AppError('BAD_ORIGIN', 'Request origin not allowed');
      };
    }
    ```

    Mount it on `/api/v1`. `SameSite=Lax` cookies already stop most cross-site requests; the Origin check closes the rest.

6. **Rate limits** with `express-rate-limit`: 300 requests per minute per user on `/api/v1`, stricter limits on test runs (M4) and the contact form (M10). Return `RATE_LIMITED` through the error handler. The in-memory store is fine for one API instance; section 20 covers more.

7. **`/me`:**
    - `GET` returns profile, plan and usage (monitors used and allowed, status pages used and allowed).
    - `PATCH` accepts `name` and `timezone`; validate time zones with `Intl.supportedValuesOf('timeZone')`.
    - `DELETE` requires `{ "confirm": "DELETE" }`, writes an audit row, then deletes the `"user"` row; cascades remove sessions, profile, monitors and channels.

8. **Admins:** a script `pnpm --filter @watchdog/api make-admin you@example.in` sets `role = 'admin'` and writes an audit row. There is no API to become admin.

9. **Test helper:** `createSignedInAgent(app, deps, { email })` creates the user through `auth.api`, marks the email verified with one SQL update, signs in through HTTP with a Supertest agent (which keeps cookies), and returns the agent plus the user ID. Use it in every later API test.

**Code style notes**

- Route handlers read the user only through `currentUser(req)`.
- Never trust a user ID from the body or query string for "who is calling".
- Better Auth's tables are camelCase and quoted (`"userId"`); keep raw SQL against them in one module.

**Tests you must write**

- `auth.int.test.ts`:
    - sign-up sends a verification email (use an in-memory mailer in tests) and signing in before verifying fails;
    - after verification, sign-in sets a cookie that is `HttpOnly` and `SameSite=Lax`;
    - repeated failed sign-ins are rate-limited;
    - the reset-password flow sends an email and the new password works.
- `require-user.int.test.ts`: no cookie → 401; a valid session creates a profile on first use; a disabled profile → 403 `ACCOUNT_DISABLED`; a non-admin on an admin route → 403 `FORBIDDEN`.
- `origin.int.test.ts`: `POST /api/v1/...` without `Origin` → 403; with another site's origin → 403; with `APP_URL` → passes; `GET` without `Origin` passes.
- `me.int.test.ts`: usage numbers; an invalid time zone → 400; deleting the account removes the user's rows and audit-logs it.

**Try it yourself**

```bash
curl -s -X POST localhost:5173/api/auth/sign-up/email -H 'Content-Type: application/json' \
  -H 'Origin: http://localhost:5173' \
  -d '{"email":"asha@example.in","password":"a-long-passphrase","name":"Asha"}' | jq
# Open http://localhost:8025, click the verification link, then:
curl -s -c cookies.txt -X POST localhost:5173/api/auth/sign-in/email -H 'Content-Type: application/json' \
  -H 'Origin: http://localhost:5173' -d '{"email":"asha@example.in","password":"a-long-passphrase"}' | jq
curl -s -b cookies.txt localhost:5173/api/v1/me | jq
```

**Definition of done**

- [ ] An unverified user can't use the app; a disabled user is rejected on the next request.
- [ ] Every state-changing `/api/v1` request is Origin-checked.
- [ ] No password, token or cookie appears in logs.
- [ ] Decision record `0004-better-auth-and-origin-checks.md`.

**Beware**

- **Mount order:** if `express.json()` runs before Better Auth's handler, its requests hang or fail.
- **Express 5 wildcards** need a name: `/api/auth/*splat`, not `/api/auth/*`.
- **`"user"` must be quoted** in SQL; unquoted `user` means the current database role.
- **Better Auth IDs are text**, so every `user_id` column is `TEXT`.
- **Awaiting emails in auth callbacks** leaks which emails exist through timing.
- **Secure cookies on plain HTTP:** browsers refuse `Secure` cookies on `http://` except for localhost. Use the Vite proxy in development and HTTPS everywhere else.

**Interview questions**

- How does a request get authenticated, and where does authorization happen?
- How do you protect cookie-based APIs from CSRF?
- What happens to an active session when an admin disables the account?

---

### M4: Monitors API, Quotas and Test Runs

**Goal:** users create, read, update, pause, resume and delete monitors through a validated API. Plans limit how many monitors they have and how often they run, targets are checked against the safety rules before saving, secret headers are encrypted, and "Test now" runs a real check through the worker without the API ever touching the target.

**Why it matters:** this is the product's core data, and its abuse surface. Quotas that race, secrets stored in plain text or an API that fetches URLs itself would each be a serious flaw.

**Concepts used:** 15, 16, 17, 19, 21, 36.

**Build checklist**

- [ ] `assertTargetAllowed(url, policy)` in `packages/core`: runs `parseTarget` from M1 and turns a `TargetNotAllowedError` into `AppError('TARGET_NOT_ALLOWED', …)`.
- [ ] Migration `0004_monitors_and_test_runs` (section 10.6).
- [ ] Zod schemas in `packages/shared`: `HttpConfig`, `CreateMonitor`, `UpdateMonitor`, `TestRunRequest`.
- [ ] `packages/core/src/crypto/secrets.ts`: AES-256-GCM with a key ring.
- [ ] `packages/core/src/monitors/`: create (quota, interval, target rules, per-target cap), update (with state reset), pause, resume, delete, `toMonitorDto`.
- [ ] Routes for monitors and test runs, all owner-scoped.
- [ ] `packages/db/src/listen.ts`: a reconnecting LISTEN client.
- [ ] Worker: database connection, the engine role's test-run runner.
- [ ] Rate limit: 10 test runs per minute per user.

**How to build it**

1. **Shared schemas.** The same schema validates the form (M9), the API and stored config:

    ```ts
    // packages/shared/src/schemas/monitor.ts
    import { z } from 'zod';

    export const HTTP_METHODS = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'] as const;
    export const JSON_OPS = ['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'exists', 'not_exists', 'contains', 'type', 'length_gt'] as const;

    const HeaderName = z.string().regex(/^[!#$%&'*+.^_`|~0-9A-Za-z-]{1,64}$/, 'Invalid header name');
    const Header = z.object({ name: HeaderName, value: z.string().max(4096) });
    const StatusMatcher = z.string().regex(/^(?:[1-5]xx|[1-5]\d\d(?:-[1-5]\d\d)?)$/, 'Use 200, 2xx or 200-299');

    export const HttpConfig = z.object({
      method: z.enum(HTTP_METHODS).default('GET'),
      headers: z.array(Header).max(20).default([]),
      body: z.string().max(10_000).nullable().default(null),
      expectedStatus: z.array(StatusMatcher).min(1).max(10).default(['2xx']),
      followRedirects: z.boolean().default(true),
      maxRedirects: z.number().int().min(0).max(10).default(5),
      expectFinalUrl: z.url().nullable().default(null),
      keyword: z.object({
        text: z.string().min(1).max(200),
        mode: z.enum(['present', 'absent']),
        caseSensitive: z.boolean().default(false),
      }).nullable().default(null),
      jsonAssertions: z.array(z.object({
        path: z.string().min(1).max(200),
        op: z.enum(JSON_OPS),
        value: z.unknown().optional(),
      })).max(10).default([]),
    });

    export const CreateMonitor = z.object({
      name: z.string().trim().min(1).max(100),
      type: z.literal('http'),                        // M13 turns this into a discriminated union
      url: z.url(),
      intervalSeconds: z.number().int().min(30).max(86_400).default(300),
      timeoutMs: z.number().int().min(1000).max(30_000).default(10_000),
      failureThreshold: z.number().int().min(1).max(10).default(3),
      recoveryThreshold: z.number().int().min(1).max(10).default(2),
      retryDelaySeconds: z.number().int().min(10).max(300).default(30),
      reminderMinutes: z.union([z.literal(30), z.literal(60), z.literal(360), z.literal(1440)]).nullable().default(null),
      slowThresholdMs: z.number().int().min(50).max(30_000).nullable().default(null),
      slowAlerts: z.boolean().default(false),
      apdexTMs: z.number().int().min(50).max(10_000).default(500),
      sslWarnDays: z.union([z.literal(0), z.literal(7), z.literal(14), z.literal(30)]).default(14),
      config: HttpConfig,
      secretHeaders: z.array(Header).max(10).default([]),   // stored encrypted, never echoed
      channelIds: z.array(z.uuid()).max(20).default([]),
    });
    ```

2. **Encrypt secrets** with a key ring, so keys can be rotated: new data uses the current key, old data stays readable.

    ```ts
    // packages/core/src/crypto/secrets.ts
    import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

    export type KeyRing = { currentId: string; keys: Map<string, Buffer> };

    export function parseKeyRing(spec: string, currentId: string): KeyRing {
      const keys = new Map<string, Buffer>();
      for (const entry of spec.split(',')) {
        const [id, b64] = entry.split(':');
        const key = Buffer.from(b64 ?? '', 'base64');
        if (!id || key.length !== 32) throw new Error(`Encryption key "${id}" must be 32 bytes`);
        keys.set(id, key);
      }
      if (!keys.has(currentId)) throw new Error(`Current key "${currentId}" is not in the ring`);
      return { currentId, keys };
    }

    /** context binds the ciphertext to one row, e.g. "monitor:<id>:secrets". */
    export function seal(ring: KeyRing, plaintext: string, context: string): string {
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', ring.keys.get(ring.currentId)!, iv);
      cipher.setAAD(Buffer.from(context));
      const data = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
      return [ring.currentId, iv, cipher.getAuthTag(), data].map((p) => (typeof p === 'string' ? p : p.toString('base64url'))).join('.');
    }

    export function open(ring: KeyRing, sealed: string, context: string): string {
      const [keyId, iv, tag, data] = sealed.split('.');
      const key = keyId ? ring.keys.get(keyId) : undefined;
      if (!key || !iv || !tag || !data) throw new Error('Unreadable secret');
      const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64url'));
      decipher.setAAD(Buffer.from(context));
      decipher.setAuthTag(Buffer.from(tag, 'base64url'));
      return Buffer.concat([decipher.update(Buffer.from(data, 'base64url')), decipher.final()]).toString('utf8');
    }
    ```

    Because the context includes the row's ID, generate monitor IDs in code (`randomUUID()`) before encrypting.

3. **Create a monitor** in one transaction that locks the user's profile row, so two parallel requests can't both slip under the quota:

    ```ts
    // packages/core/src/monitors/create-monitor.ts (outline)
    export async function createMonitor(deps: CoreDeps, user: CurrentUser, input: CreateMonitorInput) {
      const url = assertTargetAllowed(input.url, deps.targetPolicy);   // throws TARGET_NOT_ALLOWED
      const host = hostOf(url);

      return deps.db.transaction().execute(async (trx) => {
        const plan = await trx.selectFrom('profiles').innerJoin('plans', 'plans.id', 'profiles.plan_id')
          .select(['plans.max_monitors', 'plans.min_interval_seconds'])
          .where('profiles.user_id', '=', user.id).forUpdate('profiles').executeTakeFirstOrThrow();

        const { count } = await trx.selectFrom('monitors').select((eb) => eb.fn.countAll<number>().as('count'))
          .where('user_id', '=', user.id).executeTakeFirstOrThrow();
        if (count >= plan.max_monitors) throw new AppError('QUOTA_EXCEEDED', `Your plan allows ${plan.max_monitors} monitors.`);
        if (input.intervalSeconds < plan.min_interval_seconds) {
          throw new AppError('INTERVAL_TOO_SHORT', `The minimum interval on your plan is ${plan.min_interval_seconds / 60} minutes.`);
        }
        await assertTargetRate(trx, host, input.intervalSeconds);   // TARGET_RATE_LIMIT
        await assertOwnedVerifiedChannels(trx, user.id, input.channelIds);

        const id = randomUUID();
        const secrets = input.secretHeaders.length
          ? seal(deps.keys, JSON.stringify(Object.fromEntries(input.secretHeaders.map((h) => [h.name, h.value]))), `monitor:${id}:secrets`)
          : null;
        // insert monitor (config stores secretHeaderNames, not values), insert monitor_channels, write audit row
        // return toMonitorDto(row)
      });
    }
    ```

    The per-target cap protects other people's servers: the sum of `60 / interval_seconds` over all active monitors on the same host, plus the new one, must stay under a limit (start with 30 checks per minute per host). Also block Watchdog's own domain (add it to `blockedHosts`).

4. **Update** validates the merged result with the same schema. If the URL, method, headers, body, rules, interval or timeout changed, call `resetMonitorState(trx, id)`: zero the counters, clear `first_failure_at` and `first_success_at`, set `claim_id = NULL` (so an in-flight result is discarded) and `next_check_at = now()`. Renaming or changing channels doesn't reset anything. A secret header sent as `null` keeps its stored value; a string replaces it.

5. **Pause and resume:** pause sets `is_paused`, clears `claim_id` and opens a `monitor_pauses` row; resume closes it, resets state and checks now. Both are idempotent.

6. **DTOs** turn rows into API responses, compute `worstCaseDetectSeconds`, and mask secrets as `••••` plus the last four characters.

7. **Test runs, API side:**

    ```ts
    router.post('/test-runs', testRunLimiter, async (req, res) => {
      const user = currentUser(req);
      const input = parse(TestRunRequest, req.body);
      assertTargetAllowed(input.monitor.url, deps.targetPolicy);
      const id = randomUUID();
      await deps.db.insertInto('test_runs').values({
        id, user_id: user.id, kind: 'monitor', input: sealSecretsInInput(deps.keys, id, input),
      }).execute();
      await sql`SELECT pg_notify('test_runs', ${id})`.execute(deps.db);
      res.status(202).json({ id, status: 'queued' });
    });
    ```

8. **A reconnecting LISTEN client** (used by the worker now and the API in M9):

    ```ts
    // packages/db/src/listen.ts
    export function listen(url: string, channels: readonly string[], onMessage: (channel: string, payload: string) => void, logger: Logger) {
      let client: pg.Client | null = null;
      let stopped = false;

      async function connect(attempt = 0): Promise<void> {
        try {
          client = new pg.Client({ connectionString: url });
          client.on('notification', (msg) => onMessage(msg.channel, msg.payload ?? ''));
          client.on('error', (err) => { logger.warn({ err }, 'listen connection error'); void reconnect(attempt + 1); });
          await client.connect();
          for (const channel of channels) await client.query(`LISTEN ${channel}`);   // fixed names, never user input
        } catch (err) {
          logger.warn({ err }, 'listen connect failed');
          await reconnect(attempt + 1);
        }
      }
      async function reconnect(attempt: number) {
        if (stopped) return;
        await client?.end().catch(() => {});
        await setTimeout(Math.min(30_000, 500 * 2 ** attempt));   // setTimeout from 'node:timers/promises'
        if (!stopped) await connect(attempt);
      }
      void connect();
      return { stop: async () => { stopped = true; await client?.end().catch(() => {}); } };
    }
    ```

    Notifications sent while disconnected are lost, which is why every listener also polls on a timer.

9. **Test runs, worker side:** the engine role listens on `test_runs` and polls every 2 seconds. It claims queued runs with `SKIP LOCKED`, runs the probe (rules are added in M5), and saves the result including a 2 KB text preview of the body. A job marks runs stuck in `running` for over 2 minutes as `error`, and deletes runs older than 24 hours.

    ```sql
    UPDATE test_runs SET status = 'running', started_at = now()
    WHERE id IN (
      SELECT id FROM test_runs WHERE status = 'queued'
      ORDER BY created_at LIMIT 5
      FOR UPDATE SKIP LOCKED
    )
    RETURNING *;
    ```

**Code style notes**

- The API validates target syntax and policy only; it never resolves DNS or connects. Address checks after DNS happen in the worker, every time.
- Secret values exist in plain text only in memory, only in the worker, only while building a request.
- One function, `toMonitorDto`, decides what leaves the server.

**Tests you must write**

- `secrets.test.ts` (unit): round trip; the wrong context fails; a tampered ciphertext fails; data sealed with an old key opens after a new key becomes current.
- `monitors.int.test.ts`:
    - creating with only `name`, `type` and `url` fills every default and returns `worstCaseDetectSeconds: 390`;
    - invalid input returns field errors;
    - the 21st monitor on the free plan returns `QUOTA_EXCEEDED`;
    - with 15 monitors, 10 parallel creates produce exactly 5 new monitors;
    - an interval of 60 s on the free plan returns `INTERVAL_TOO_SHORT`;
    - `http://127.0.0.1`, `http://localhost`, `ftp://x`, port 22 and Watchdog's own domain return `TARGET_NOT_ALLOWED`;
    - the per-target cap triggers `TARGET_RATE_LIMIT`;
    - secret header values are not present anywhere in the stored row (search the raw JSON and text), and `GET` returns them masked;
    - another user gets 404 on `GET`, `PATCH` and `DELETE`;
    - changing the URL resets counters and clears `claim_id`; renaming doesn't;
    - pause then resume leaves one closed `monitor_pauses` row.
- `test-runs.int.test.ts`: a run goes `queued` → `done` with timings when the worker's runner processes it; a private target in production policy finishes with `blocked_target`; the 11th run in a minute returns `RATE_LIMITED`; another user's run returns 404.

**Try it yourself**

```bash
curl -s -b cookies.txt -X POST localhost:5173/api/v1/monitors -H 'Content-Type: application/json' \
  -H 'Origin: http://localhost:5173' \
  -d '{"name":"Example","type":"http","url":"https://example.com","config":{}}' | jq

RUN=$(curl -s -b cookies.txt -X POST localhost:5173/api/v1/test-runs -H 'Content-Type: application/json' \
  -H 'Origin: http://localhost:5173' \
  -d '{"kind":"monitor","monitor":{"name":"t","type":"http","url":"https://example.com","config":{}}}' | jq -r .id)
sleep 2 && curl -s -b cookies.txt localhost:5173/api/v1/test-runs/$RUN | jq '.status, .result.timings'
```

**Definition of done**

- [ ] Quotas hold under parallel requests.
- [ ] No secret value is stored, logged or returned in plain text.
- [ ] The API process never opens a connection to a monitor's target (the lint rule passes, and a test run's network activity happens in the worker).
- [ ] Decision record `0005-test-runs-through-the-worker.md`.

**Beware**

- **Count-then-insert without a lock** lets parallel requests exceed quotas.
- **Validating only in the browser:** anyone can call the API directly.
- **Reusing a GCM IV with the same key** breaks the encryption. Always a fresh random 12-byte IV.
- **Echoing secrets back** "so the form can show them" leaks them to anyone who can open the page.
- **Editing a monitor without clearing `claim_id`** lets an old in-flight result judge the new configuration.

**Interview questions**

- How do you enforce a per-user limit correctly under concurrency?
- How are secrets stored, and how would you rotate the encryption key?
- Why does "Test now" go through the worker instead of the API?

---

### M5: Check Engine: Scheduling, Rules and Results

**Goal:** the worker's engine claims due monitors, checks them with bounded concurrency and per-host politeness, evaluates the rules (status, keyword, JSON assertions, final URL, slowness), stores every result in daily partitions and schedules the next check without drifting. Crashed claims come back; stale results are discarded.

**Why it matters:** this is the heartbeat of the product. If scheduling drifts, double-checks, stalls or loses monitors, every number and alert downstream is wrong.

**Concepts used:** 1, 2, 5, 20, 22, 23, 24, 31.

**Build checklist**

- [ ] Migration `0005_checks` (section 10.7); regenerate types (exclude partition tables).
- [ ] `packages/core/src/rules/`: `matchesStatus`, `decodeBody`, `checkKeyword`, `getPath`, `checkJsonAssertions`, `evaluateHttp`.
- [ ] `packages/core/src/schedule/next-check-at.ts`.
- [ ] `apps/worker/src/engine/`: `Limiter`, `HostLimiter`, `claimDueMonitors`, `runHttpCheck`, `applyResult` (first version), `runScheduler`.
- [ ] `apps/worker/src/jobs/cron.ts` with `runExclusive()`; the partitions job.
- [ ] Rules applied to test runs too.
- [ ] `GET /api/v1/monitors/:id/checks`.

**How to build it**

1. **Claim due monitors** with a lease. `SKIP LOCKED` lets several engines claim at once without overlapping; moving `next_check_at` forward is the lease; `claim_id` identifies this claim:

    ```sql
    WITH due AS (
      SELECT id, next_check_at AS due_at
      FROM monitors
      WHERE next_check_at <= now()
        AND NOT is_paused
        AND suspended_reason IS NULL
        AND type IN ('http', 'tcp')
      ORDER BY next_check_at
      LIMIT $1
      FOR UPDATE SKIP LOCKED
    )
    UPDATE monitors AS m
    SET next_check_at = now() + interval '2 minutes',   -- lease: if we die, it is due again in 2 minutes
        claim_id = gen_random_uuid()
    FROM due
    WHERE m.id = due.id
    RETURNING m.*, due.due_at;
    ```

2. **Limit concurrency** globally and per host:

    ```ts
    // apps/worker/src/engine/limiter.ts
    export class Limiter {
      readonly max: number;
      #active = 0;
      #waiting: Array<() => void> = [];

      constructor(max: number) {
        this.max = max;
      }

      get available(): number {
        return this.max - this.#active;
      }

      async run<T>(task: () => Promise<T>): Promise<T> {
        if (this.#active >= this.max) await new Promise<void>((resolve) => this.#waiting.push(resolve));
        this.#active++;
        try {
          return await task();
        } finally {
          this.#active--;
          this.#waiting.shift()?.();
        }
      }
    }
    ```

    `HostLimiter` keeps a `Map<host, Limiter>` with a small maximum (2) and deletes idle entries, so a hundred monitors on one site never open a hundred connections to it at once.

3. **The scheduler loop:**

    ```ts
    // apps/worker/src/engine/scheduler.ts
    export async function runScheduler(deps: EngineDeps, signal: AbortSignal): Promise<void> {
      const inFlight = new Set<Promise<void>>();

      while (!signal.aborted) {
        const free = Math.min(deps.limiter.available, 50);
        let claimed: ClaimedMonitor[] = [];
        if (free > 0) {
          try {
            claimed = await claimDueMonitors(deps.db, free);
          } catch (err) {
            deps.logger.error({ err }, 'claim failed; backing off');
            await sleepUnlessAborted(5000, signal);
            continue;
          }
        }
        for (const monitor of claimed) {
          const task = deps.limiter
            .run(() => checkAndRecord(deps, monitor))
            .catch((err) => deps.logger.error({ err, monitorId: monitor.id }, 'check pipeline failed'));
          inFlight.add(task);
          void task.finally(() => inFlight.delete(task));
        }
        if (claimed.length < free) await sleepUnlessAborted(1000, signal);   // nothing else is due yet
      }

      // Graceful shutdown: let running checks finish, up to 35 seconds (setTimeout from 'node:timers/promises').
      await Promise.race([Promise.allSettled([...inFlight]), setTimeout(35_000)]);
    }
    ```

    `checkAndRecord` records schedule lag (start time minus `due_at`), runs the check, and applies the result. It never throws: probe failures are results, and database errors are logged (the lease brings the monitor back).

4. **Run the check.** Decrypt secret headers just for this request, call the probe through the host limiter, and fall back from HEAD to GET once:

    ```ts
    // apps/worker/src/engine/run-check.ts (outline)
    export async function runHttpCheck(deps: EngineDeps, m: ClaimedMonitor): Promise<CheckOutcome> {
      const startedAt = new Date();
      const secrets = m.secrets_encrypted
        ? (JSON.parse(open(deps.keys, m.secrets_encrypted, `monitor:${m.id}:secrets`)) as Record<string, string>)
        : {};
      const request = toProbeRequest(m, secrets);
      let result = await deps.hostLimiter.run(m.target_host!, () => deps.probe.http(request));
      let learnedHeadFallback = false;
      if (result.ok && request.method === 'HEAD' && (result.statusCode === 405 || result.statusCode === 501)) {
        result = await deps.hostLimiter.run(m.target_host!, () => deps.probe.http({ ...request, method: 'GET' }));
        learnedHeadFallback = true;
      }
      const verdict = evaluateHttp(result, m.config, { slowThresholdMs: m.slow_threshold_ms });
      return { startedAt, result, verdict, learnedHeadFallback };
    }
    ```

5. **Rules** are pure functions in `packages/core/src/rules/`:

    ```ts
    export function matchesStatus(code: number, matchers: readonly string[]): boolean {
      return matchers.some((m) => {
        if (/^[1-5]xx$/.test(m)) return Math.floor(code / 100) === Number(m[0]);
        const [from, to] = m.split('-').map(Number);
        return to === undefined ? code === from : code >= from! && code <= to;
      });
    }

    /** Safe dot-and-bracket path: data.items[0].status. Own keys only, no eval. */
    export function getPath(value: unknown, path: string): { found: boolean; value?: unknown } {
      const tokens = path.match(/[^.[\]]+|\[\d+\]/g) ?? [];
      let current: unknown = value;
      for (const raw of tokens) {
        if (raw.startsWith('[')) {
          const index = Number(raw.slice(1, -1));
          if (!Array.isArray(current) || index >= current.length) return { found: false };
          current = current[index];
        } else {
          if (current === null || typeof current !== 'object' || Array.isArray(current) || !Object.hasOwn(current, raw)) {
            return { found: false };
          }
          current = (current as Record<string, unknown>)[raw];
        }
      }
      return { found: true, value: current };
    }
    ```

    `evaluateHttp` runs in this order and stops at the first failure: transport failure from the probe → status → final URL (reason `assertion`) → keyword → JSON. A successful check is marked `slow` if it's above the threshold. `decodeBody` reads the charset from `Content-Type` and falls back to UTF-8 when the label is missing or unknown to `TextDecoder`.

6. **Next check time** keeps the cadence anchored to when the check was due, so intervals don't slowly drift later and later:

    ```ts
    // packages/core/src/schedule/next-check-at.ts
    export function nextCheckAt(dueAt: Date, now: Date, delaySeconds: number, mode: 'interval' | 'retry', random = Math.random): Date {
      const jitterMs = random() * Math.min(60_000, delaySeconds * 100);   // up to 10%, at most 60 s
      if (mode === 'retry') return new Date(now.getTime() + delaySeconds * 1000 + jitterMs);
      const planned = dueAt.getTime() + delaySeconds * 1000;
      return planned > now.getTime() ? new Date(planned) : new Date(now.getTime() + jitterMs);
    }
    ```

    When the engine is behind (after downtime, say), overdue monitors are spread over the next minute instead of all firing at once.

7. **Apply the result (first version).** M6 adds the state machine to this same transaction:

    ```ts
    export async function applyResult(deps: EngineDeps, claim: ClaimedMonitor, outcome: CheckOutcome) {
      await deps.db.transaction().execute(async (trx) => {
        const m = await trx.selectFrom('monitors').selectAll()
          .where('id', '=', claim.id).where('claim_id', '=', claim.claim_id!)
          .forUpdate().executeTakeFirst();
        if (!m) {
          deps.metrics.staleResults.inc();                 // edited, paused or re-claimed meanwhile
          return;
        }
        await trx.insertInto('checks').values(toCheckRow(m.id, outcome, deps.region)).execute();
        const now = new Date();
        await trx.updateTable('monitors').set({
          last_checked_at: outcome.startedAt,
          last_check_summary: summarize(outcome),
          ...certificateColumns(outcome),
          next_check_at: nextCheckAt(claim.due_at, now, m.interval_seconds, 'interval'),
          claim_id: null,
          updated_at: now,
        }).where('id', '=', m.id).execute();
      });
    }
    ```

    The probe runs **before** this transaction opens. No row is locked while waiting on the network.

8. **Jobs run once across all workers** using a transaction-level advisory lock:

    ```ts
    // apps/worker/src/jobs/cron.ts
    export async function runExclusive(db: Db, job: string, fn: (trx: Transaction<DB>) => Promise<void>): Promise<boolean> {
      return db.transaction().execute(async (trx) => {
        const { rows } = await sql<{ locked: boolean }>`SELECT pg_try_advisory_xact_lock(hashtext(${job})) AS locked`.execute(trx);
        if (!rows[0]?.locked) return false;               // another worker is running it
        await fn(trx);
        return true;
      });
    }

    export function schedule(pattern: string, job: string, deps: JobDeps, fn: JobFn): Cron {
      return new Cron(pattern, { timezone: 'UTC', protect: true }, async () => {
        const started = performance.now();
        try {
          const ran = await runExclusive(deps.db, job, (trx) => fn(trx, deps));
          if (ran) deps.logger.info({ job, durationMs: Math.round(performance.now() - started) }, 'job finished');
        } catch (err) {
          deps.logger.error({ err, job }, 'job failed');
        }
      });
    }
    ```

    The lock is released when the transaction ends, including when the process crashes. The first job: every hour (and at startup), create partitions for today plus seven days.

9. **Checks API:** newest first, cursor on `checked_at`, owner-scoped.

**Code style notes**

- `evaluateHttp` and everything it calls are pure and exhaustively unit-tested.
- Only `applyResult` writes check rows and monitor state.
- Log one line per state-relevant event, not per check; per-check volume goes to metrics (M11).

**Tests you must write**

- `rules.test.ts` (unit): `2xx`, `301`, `200-204`; keyword present, absent, case-sensitive and a windows-1252 "café"; `getPath` for nested objects, arrays, missing keys, and `__proto__` and `constructor` (both not found); every JSON operator; `evaluateHttp` order (a 500 with a missing keyword reports `status`).
- `next-check-at.test.ts` (unit): on time keeps the cadence; behind schedules within 60 s; retries add the delay plus jitter.
- `engine.int.test.ts` (mock target, test database, a `runOnce()` helper that claims and processes one batch):
    - a due monitor is checked once; its check row has timings; `next_check_at` equals due plus interval;
    - two engines claiming in parallel 50 times never claim the same monitor twice;
    - a claim that is never applied makes the monitor due again after the lease;
    - editing the monitor between claim and apply discards the result (no check row);
    - paused and suspended monitors are never claimed;
    - five monitors on `/slow/1000` of one host never have more than two requests in flight at the mock target;
    - HEAD returning 405 falls back to GET and is remembered;
    - the partitions job creates eight days and is safe to run twice; a second worker skips it while the first holds the lock.
- `checks-api.int.test.ts`: newest first; cursor pages; another user gets 404.

**Try it yourself**

```bash
pnpm dev
# create a monitor pointing at http://localhost:4000/flaky?every=3 with a 30 s interval (development allows it)
docker exec -it watchdog-postgres psql -U watchdog -d watchdog -c \
  "SELECT checked_at, ok, failure_reason, status_code, total_ms, dns_ms, connect_ms, server_ms FROM checks ORDER BY checked_at DESC LIMIT 10;"
```

**Definition of done**

- [ ] The engine runs for an hour against the mock target with no duplicate checks and no stuck monitors.
- [ ] Killing the worker mid-check and restarting it loses nothing beyond one lease period.
- [ ] Decision record `0006-postgres-claims-with-leases.md`.

**Beware**

- **Holding a transaction open while probing** pins a connection and a row lock for up to 30 seconds per check, and the pool runs dry.
- **Setting `next_check_at = now() + interval`** makes the schedule drift later on every check. Anchor to the due time.
- **No jitter after an outage** makes every overdue monitor fire in the same second.
- **The lease must outlast a check,** including time spent waiting in the host limiter; otherwise another engine re-claims it and the first result is discarded as stale. Watch the stale-results metric.
- **Missing partitions** make inserts fail. The job runs at startup and hourly, and the doctor (M11) alerts if fewer than three future days exist.

**Interview questions**

- How do multiple workers share a schedule without double-checking or losing monitors?
- What happens to a check if its worker crashes halfway?
- Why use the database as the queue here instead of Redis or a message broker?

---

### M6: Monitor State, Incidents and the Alert Outbox

**Goal:** results drive a hysteresis state machine. Confirmed failures open incidents with true start times, recoveries close them, and every alert to send is written to the outbox in the same transaction. Reminders, certificate-expiry warnings and slow alerts work the same way. If Watchdog's own network fails, it doesn't blame users' sites.

**Why it matters:** this is the difference between a trusted monitor and a noisy one. False alarms, duplicate alerts or missing recoveries are what make users leave.

**Concepts used:** 19, 21, 27, 28.

**Build checklist**

- [ ] Migration `0006_incidents_and_alerts` (section 10.8).
- [ ] `packages/core/src/state/transition.ts` (pure) with exhaustive tests.
- [ ] `packages/core/src/state/certificates.ts` and `slow.ts` (pure).
- [ ] `packages/core/src/alerts/enqueue.ts`: the only writer of alert events and deliveries.
- [ ] `applyResult` upgraded: transitions, incidents, snapshots, outbox, `NOTIFY`.
- [ ] Engine health gate with canary checks.
- [ ] Reminders job.
- [ ] A maintenance hook (`isInMaintenance`) that returns `false` until M10.
- [ ] Incidents API, including acknowledge.

**How to build it**

1. **The state machine** is a pure function:

    ```ts
    // packages/core/src/state/transition.ts
    export type MonitorState = {
      status: 'pending' | 'up' | 'down';
      consecutiveFailures: number;
      consecutiveSuccesses: number;
      firstFailureAt: Date | null;
      firstSuccessAt: Date | null;
    };
    export type Settings = { failureThreshold: number; recoveryThreshold: number; retryDelaySeconds: number; intervalSeconds: number };
    export type Outcome = { ok: boolean; at: Date; counts: boolean };   // counts=false: our own network was unhealthy

    export type Transition = {
      next: MonitorState;
      event: 'none' | 'opened' | 'resolved';
      incidentStartedAt?: Date;
      resolvedAt?: Date;
      nextCheck: { delaySeconds: number; mode: 'interval' | 'retry' };
    };

    export function transition(state: MonitorState, outcome: Outcome, s: Settings): Transition {
      const interval = { delaySeconds: s.intervalSeconds, mode: 'interval' } as const;
      const retry = { delaySeconds: s.retryDelaySeconds, mode: 'retry' } as const;

      if (!outcome.counts) return { next: state, event: 'none', nextCheck: retry };

      if (outcome.ok) {
        const successes = state.consecutiveSuccesses + 1;
        const firstSuccessAt = state.consecutiveSuccesses === 0 ? outcome.at : state.firstSuccessAt;
        const base: MonitorState = { ...state, consecutiveFailures: 0, firstFailureAt: null, consecutiveSuccesses: successes, firstSuccessAt };
        if (state.status !== 'down') return { next: { ...base, status: 'up' }, event: 'none', nextCheck: interval };
        if (successes >= s.recoveryThreshold) {
          return { next: { ...base, status: 'up' }, event: 'resolved', resolvedAt: firstSuccessAt!, nextCheck: interval };
        }
        return { next: base, event: 'none', nextCheck: retry };          // confirm recovery quickly
      }

      const failures = state.consecutiveFailures + 1;
      const firstFailureAt = state.consecutiveFailures === 0 ? outcome.at : state.firstFailureAt;
      const base: MonitorState = { ...state, consecutiveSuccesses: 0, firstSuccessAt: null, consecutiveFailures: failures, firstFailureAt };
      if (state.status === 'down') return { next: base, event: 'none', nextCheck: interval };
      if (failures >= s.failureThreshold) {
        return { next: { ...base, status: 'down' }, event: 'opened', incidentStartedAt: firstFailureAt!, nextCheck: interval };
      }
      return { next: base, event: 'none', nextCheck: retry };
    }
    ```

2. **`applyResult`, complete.** Everything happens in one transaction that only commits if all of it succeeds:

    ```ts
    export async function applyResult(deps: EngineDeps, claim: ClaimedMonitor, check: CheckOutcome) {
      await deps.db.transaction().execute(async (trx) => {
        const m = await lockClaimedMonitor(trx, claim);
        if (!m) { deps.metrics.staleResults.inc(); return; }
        await insertCheck(trx, m.id, check, deps.region);

        const now = new Date();
        const counts = check.verdict.ok || !isNetworkReason(check.verdict.reason) || deps.health.isHealthy();
        const t = transition(stateOf(m), { ok: check.verdict.ok, at: check.startedAt, counts }, settingsOf(m));
        let incidentId = m.current_incident_id;
        let alerted = false;

        if (t.event === 'opened') {
          const silenced = await isInMaintenance(trx, m, check.startedAt);
          incidentId = await openIncident(trx, m, { startedAt: t.incidentStartedAt!, confirmedAt: check.startedAt, check, silenced });
          if (!silenced) alerted = await enqueueAlert(trx, { kind: 'down', monitor: m, incidentId, check });
        }
        if (t.event === 'resolved' && incidentId) {
          await resolveIncident(trx, incidentId, t.resolvedAt!);
          if (await downWasSent(trx, incidentId)) alerted = (await enqueueAlert(trx, { kind: 'recovered', monitor: m, incidentId, check })) || alerted;
          incidentId = null;
        }
        const cert = certificateStep(m, check, now);   // may return an 'ssl_expiring' alert to enqueue
        const slow = slowStep(m, check.verdict);       // may return a 'slow' alert to enqueue
        if (cert.alert) alerted = (await enqueueAlert(trx, cert.alert)) || alerted;
        if (slow.alert) alerted = (await enqueueAlert(trx, slow.alert)) || alerted;

        await trx.updateTable('monitors').set({
          ...stateColumns(t.next),
          current_incident_id: incidentId,
          last_status_change_at: t.event === 'none' ? m.last_status_change_at : now,
          last_checked_at: check.startedAt,
          last_check_summary: summarize(check),
          ...cert.columns,
          ...slow.columns,
          next_check_at: nextCheckAt(claim.due_at, now, t.nextCheck.delaySeconds, t.nextCheck.mode),
          claim_id: null,
          updated_at: now,
        }).where('id', '=', m.id).execute();

        if (t.event !== 'none' || slow.changed) {
          await notify(trx, 'monitor_events', JSON.stringify({ userId: m.user_id, monitorId: m.id, status: t.next.status, degraded: slow.degraded, incidentId, at: now.toISOString() }));
        }
        if (alerted) await notify(trx, 'alerts', '');
      });
    }
    ```

    `NOTIFY` inside a transaction is delivered only at commit, so listeners never hear about changes that rolled back.

3. **Incidents:** `openIncident` inserts with `started_at` = first failure, `confirmed_at` = this check, `cause` = the first failure's reason (read from the check row at `first_failure_at`), and a `snapshot`: status code, response headers (without `set-cookie`), the first 2 KB of the body as text, resolved IP, timings and TLS details. `resolveIncident` sets `resolved_at`. The partial unique index guarantees there is never a second open incident.

4. **Enqueue alerts** (the outbox). One event, then one delivery per verified, enabled channel linked to the monitor:

    ```ts
    // packages/core/src/alerts/enqueue.ts
    export async function enqueueAlert(trx: Transaction<DB>, alert: AlertToSend): Promise<boolean> {
      const event = await trx.insertInto('alert_events').values({
        user_id: alert.monitor.user_id,
        monitor_id: alert.monitor.id,
        incident_id: alert.incidentId,
        kind: alert.kind,
        payload: JSON.stringify(alertPayload(alert)),
      }).returning('id').executeTakeFirstOrThrow();

      const result = await sql`
        INSERT INTO alert_deliveries (event_id, channel_id)
        SELECT ${event.id}, c.id
        FROM monitor_channels mc
        JOIN alert_channels c ON c.id = mc.channel_id
        WHERE mc.monitor_id = ${alert.monitor.id} AND c.enabled AND c.verified_at IS NOT NULL
      `.execute(trx);
      return Number(result.numAffectedRows ?? 0n) > 0;
    }
    ```

    The unique index on `(incident_id, kind)` for `down` and `recovered` is a safety net: a logic bug becomes a failed transaction, not a duplicate alert.

5. **Certificate step** (pure): compute whole days left from `valid_to`. Thresholds are `[30, 14, 7, 3, 1]` filtered to those at or below `ssl_warn_days`. Alert when days left is at or below the largest threshold not yet alerted, and store it in `ssl_alerted_days`. When days left rises above the largest threshold again (renewed), clear `ssl_alerted_days`.

6. **Slow step** (pure): a successful slow check increments `consecutive_slow`; any other result resets it. Reaching 3 sets `degraded` and, if `slow_alerts` is on, returns a `slow` alert. The next fast success clears `degraded`.

7. **Engine health gate:**

    ```ts
    // apps/worker/src/engine/canary.ts
    export function startCanaries(deps: EngineDeps, urls: string[]): HealthGate {
      const recent: boolean[] = [];                        // last two rounds of results
      async function round() {
        const results = await Promise.all(urls.map((url) =>
          deps.probe.http({ url, method: 'GET', timeoutMs: 5000, followRedirects: true, maxRedirects: 3, headers: {} })));
        recent.push(...results.map((r) => r.ok && r.statusCode < 500));
        recent.splice(0, Math.max(0, recent.length - urls.length * 2));
        deps.metrics.canaryHealthy.set(isHealthy() ? 1 : 0);
      }
      function isHealthy() {
        return recent.length === 0 || recent.filter(Boolean).length * 2 >= recent.length;
      }
      void round();
      const timer = setInterval(() => void round().catch((err) => deps.logger.warn({ err }, 'canary round failed')), 60_000);
      return { isHealthy, stop: () => clearInterval(timer) };
    }
    ```

    While unhealthy, failures whose reason is network-level (`dns`, `refused`, `unreachable`, `connect_timeout`, `timeout`, `reset`) don't count. An HTTP 500 or a missing keyword still counts: getting an answer proves the network works. Pick two or three canary URLs from different providers that are built for connectivity checks, and check them only once a minute.

8. **Reminders job** (every minute): find open incidents whose `down` alert was sent, not acknowledged, not in maintenance, on monitors that aren't paused and have `reminder_minutes`, where `coalesce(last_reminder_at, confirmed_at) + reminder_minutes <= now()`. Lock them with `FOR UPDATE SKIP LOCKED`, enqueue a `reminder`, set `last_reminder_at`.

9. **Incidents API:** list per monitor and per user (newest first), detail with snapshot and delivery statuses, and `acknowledge` (sets `acknowledged_at` and `acknowledged_by`; stops reminders).

**Code style notes**

- `transition`, `certificateStep` and `slowStep` take plain values and return plain values. No database, no clock reads, no randomness.
- `applyResult` reads like a story: lock, record, decide, act, save, announce. Keep helpers small and named for what they do.
- Nothing except `enqueueAlert` inserts into `alert_events` or `alert_deliveries`.

**Tests you must write**

- `transition.test.ts` (unit, table-driven sequences with threshold 3, recovery 2):
    - F F F opens an incident starting at the first F;
    - F S F F doesn't open (the streak broke);
    - while DOWN, S S resolves at the first S; S F S doesn't resolve;
    - PENDING then S becomes UP with no event;
    - threshold 1 opens on the first failure;
    - `counts: false` changes nothing and schedules a retry;
    - retries after failures, intervals after successes and while DOWN.
- `certificates.test.ts` and `slow.test.ts` (unit): the thresholds and resets described above.
- `alerting.int.test.ts` (engine with mock target `/site/shop`, `runOnce()`, two verified channels and one unverified):
    - the worked example of section 4.4: one incident with the right start, confirmation and end; exactly one `down` and one `recovered` event; exactly two deliveries each; none for the unverified channel;
    - ten more failures while DOWN add no events;
    - inserting a second open incident directly with SQL fails;
    - a stale claim reaching the threshold opens nothing;
    - with the maintenance hook returning `true`, the incident is marked `in_maintenance` with no events, and its recovery sends nothing;
    - with the health gate unhealthy, timeouts don't change counters, but a 500 does;
    - a listener on `monitor_events` receives exactly one message per state change, after commit.
- `reminders.int.test.ts`: a reminder after the interval; none after acknowledge; none while paused.
- `incidents-api.int.test.ts`: owner-only; acknowledge works and is idempotent.

**Try it yourself**

```bash
curl -s -X POST localhost:4000/control/site/shop -H 'Content-Type: application/json' -d '{"state":"down"}'
# wait for retries, then:
docker exec -it watchdog-postgres psql -U watchdog -d watchdog -c \
  "SELECT started_at, confirmed_at, resolved_at, cause FROM incidents ORDER BY started_at DESC LIMIT 3;"
docker exec -it watchdog-postgres psql -U watchdog -d watchdog -c \
  "SELECT e.kind, d.status FROM alert_events e JOIN alert_deliveries d ON d.event_id = e.id ORDER BY e.created_at DESC LIMIT 5;"
curl -s -X POST localhost:4000/control/site/shop -H 'Content-Type: application/json' -d '{"state":"up"}'
```

**Definition of done**

- [ ] Guarantees 2 to 8 and 12 of section 9.5 are covered by tests.
- [ ] The worked example of section 4.4 is reproduced by a test.
- [ ] Decision records `0007-hysteresis-and-incident-times.md` and `0008-alert-outbox.md`.

**Beware**

- **Starting the incident at the confirmation time** undercounts every outage.
- **Alerting on every failed check** instead of on transitions floods users.
- **Sending alerts from the engine directly** loses them if the process dies after commit, or sends them for changes that rolled back.
- **Using NOTIFY as the record of what to send:** a disconnected listener misses it. The outbox row is the record; NOTIFY is only a wake-up call.
- **Treating your own network failure as everyone's outage.** Without the health gate, one bad minute at your hosting provider pages every user.
- **A "recovered" alert without a "down" alert** (after maintenance) confuses people. Only recover what you announced.

**Interview questions**

- How do you avoid false alarms without missing real outages?
- How do you guarantee one alert per incident even with retries and crashes?
- What happens if your monitoring server itself loses internet access?

---

### M7: Notifier and Alert Channels

**Goal:** users add alert channels (email, Telegram, Discord, Slack, signed webhooks) and prove each one works. The notifier delivers every outbox row with timeouts, retries, backoff and rate limits, combines floods into summaries, flags broken channels loudly, and records exactly what happened to every alert.

**Why it matters:** a monitor whose alerts don't arrive is worse than no monitor, because the user believes they are protected. Silent alert failure is the worst failure this product can have.

**Concepts used:** 28, 29, 36, 37.

**Build checklist**

- [ ] Migration `0007_telegram_links` (section 10.9), plus an index for rate windows.
- [ ] Channel schemas in `packages/shared`; channel service in `packages/core` (encrypt config, masked `display`).
- [ ] Channel routes, `PUT /monitors/:id/channels`, default "Account email" channel.
- [ ] `packages/core/src/crypto/signing.ts`: signed, expiring tokens for links.
- [ ] `packages/core/src/alerts/render.ts`: plain-language messages in the user's time zone.
- [ ] `packages/probe`: `postJson()` through the same SSRF guard, for every HTTP-based channel.
- [ ] Worker notifier role: claim, group, rate-limit, summarise, send, record, back off, mark channels broken.
- [ ] Channel senders: email, Telegram, Discord, Slack, webhook.
- [ ] Telegram linking with a long-polling leader.
- [ ] Channel tests through `test_runs` (kind `channel`); email verification and alert feedback through signed links.

**How to build it**

1. **Channel configs** are validated, then encrypted whole (context `channel:<id>:config`). `display` keeps a masked summary for the UI.

    | Type | Config | Validation | Verified by |
    |---|---|---|---|
    | email | `{ address }` | A valid address | A link in a test email. The account's own address is created verified (Better Auth already verified it) |
    | telegram | `{ chatId }` | Created only by the linking flow | The linking flow itself |
    | discord | `{ webhookUrl }` | `^https://(discord\.com\|discordapp\.com)/api/webhooks/\d+/[\w-]+$` | A test message accepted with 2xx |
    | slack | `{ webhookUrl }` | `^https://hooks\.slack\.com/services/[A-Za-z0-9/]+$` | A test message accepted with 2xx |
    | webhook | `{ url, secret }` | Target rules from M4; the secret is generated by Watchdog and shown once | A signed test event answered with 2xx |

    New monitors attach all verified channels when the request lists none.

2. **Claim deliveries,** including ones whose sender died mid-send:

    ```sql
    WITH due AS (
      SELECT id FROM alert_deliveries
      WHERE (status = 'pending' AND next_attempt_at <= now())
         OR (status = 'sending' AND locked_until < now())
      ORDER BY next_attempt_at
      LIMIT 50
      FOR UPDATE SKIP LOCKED
    )
    UPDATE alert_deliveries AS d
    SET status = 'sending', locked_until = now() + interval '60 seconds', attempts = d.attempts + 1
    FROM due
    WHERE d.id = due.id
    RETURNING d.id, d.event_id, d.channel_id, d.attempts;
    ```

    The notifier wakes on `NOTIFY alerts` and also polls every 5 seconds.

3. **Group, limit and summarise** per channel:
    - Load each channel once and decrypt its config.
    - If the channel already sent 30 messages in the last hour, mark the extra deliveries `skipped` with the reason. The incident page still shows them.
    - If three or more `down` (or `recovered`) deliveries for the same channel are in the batch, send one summary: "[DOWN] 7 monitors are down: Shop, API, Blog and 4 more". Mark all of them with the same result.

4. **Send through small adapters** that all return the same result type:

    ```ts
    // apps/worker/src/notifier/channels/types.ts
    export type SendResult =
      | { ok: true }
      | { ok: false; permanent: boolean; retryAfterMs?: number; error: string };

    export function fromHttpStatus(status: number, retryAfterMs?: number): SendResult {
      if (status >= 200 && status < 300) return { ok: true };
      if (status === 429) return { ok: false, permanent: false, retryAfterMs, error: 'Rate limited by provider' };
      if (status === 408 || status >= 500) return { ok: false, permanent: false, error: `Provider error ${status}` };
      return { ok: false, permanent: true, error: `Rejected with ${status}` };   // 401, 403, 404: bad token or deleted webhook
    }
    ```

    ```ts
    // apps/worker/src/notifier/channels/discord.ts
    export const sendDiscord: Sender<DiscordConfig> = async (message, config, deps) => {
      const res = await deps.http.postJson(config.webhookUrl, {
        content: toPlainText(message).slice(0, 2000),
        allowed_mentions: { parse: [] },          // a monitor named "@everyone" must not ping a whole server
      }, { timeoutMs: 10_000 });
      if (!res.ok) return { ok: false, permanent: false, error: res.message };
      return fromHttpStatus(res.statusCode, retryAfterFrom(res));
    };
    ```

    - **Telegram:** `POST {TELEGRAM_API_BASE}/bot<token>/sendMessage` with `{ chat_id, text, disable_web_page_preview: true }`. A 403 ("bot was blocked by the user") is permanent. 429 responses include `parameters.retry_after` in seconds.
    - **Slack:** `{ text }` with `&`, `<` and `>` escaped, so names can't create mentions or links.
    - **Webhook:** the JSON body and signed headers from section 11.7, through the SSRF guard.
    - **Email:** Nodemailer with `EMAIL_FROM_ALERTS`, plain text plus simple HTML (all values escaped). SMTP replies in the 5xx range are permanent; 4xx are retryable.

5. **Record the outcome:**

    ```ts
    const BACKOFF_SECONDS = [30, 120, 600, 1800, 3600];
    const MAX_ATTEMPTS = 6;

    export function retryDelayMs(attempt: number, retryAfterMs = 0, random = Math.random): number | null {
      if (attempt >= MAX_ATTEMPTS) return null;
      const base = BACKOFF_SECONDS[Math.min(attempt - 1, BACKOFF_SECONDS.length - 1)]! * 1000;
      return Math.max(base * (0.8 + random() * 0.4), retryAfterMs);
    }
    ```

    - Success: `status = 'sent'`, `sent_at`, `latency_ms` (sent minus event creation); reset the channel's failure count and set `health = 'ok'`.
    - Retryable failure with attempts left: back to `pending` with `next_attempt_at = now + retryDelayMs(...)`.
    - Permanent failure or no attempts left: `failed`; increase the channel's `consecutive_failures`; at 3, set `health = 'broken'`, write an audit row, and email the account owner (unless the broken channel is that same address, in which case the dashboard banner is the signal).

6. **Messages** are rendered once per event from its payload, in the user's time zone:

    | Kind | Title | Body includes |
    |---|---|---|
    | down | `[DOWN] Shop homepage` | URL, plain-language reason, started at (with zone), link to the incident |
    | recovered | `[RECOVERED] Shop homepage, down for 11 min` | Duration, start and end times |
    | reminder | `[STILL DOWN] Shop homepage, 45 min` | Reason, how to acknowledge |
    | ssl_expiring | `[CERTIFICATE] shop.example.in expires in 7 days` | Expiry date, issuer |
    | slow | `[SLOW] Shop homepage averaging 2.4 s` | Threshold, recent values |

    Every message ends with a "Was this alert useful?" link.

7. **Signed links** (channel verification, alert feedback) are HMAC-signed and expire:

    ```ts
    // packages/core/src/crypto/signing.ts
    export function signToken(secret: string, payload: Record<string, unknown>, expiresAt: Date): string {
      const body = Buffer.from(JSON.stringify({ ...payload, exp: Math.floor(expiresAt.getTime() / 1000) })).toString('base64url');
      const mac = createHmac('sha256', secret).update(body).digest('base64url');
      return `${body}.${mac}`;
    }

    export function verifyToken(secret: string, token: string, now = new Date()): Record<string, unknown> | null {
      const [body, mac] = token.split('.');
      if (!body || !mac) return null;
      const expected = createHmac('sha256', secret).update(body).digest();
      const given = Buffer.from(mac, 'base64url');
      if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
      const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as { exp?: number };
      return typeof payload.exp === 'number' && payload.exp * 1000 > now.getTime() ? payload : null;
    }
    ```

    Links open a small page in the web app that shows what will happen and asks the user to press a button, which sends a `POST`. Email security scanners open every link in a message; a `GET` that changes something would be triggered by them.

8. **Telegram linking:**
    1. `POST /api/v1/channels/telegram/link` creates an 8-character code valid for 10 minutes and returns `https://t.me/<bot username>?start=<code>`.
    2. The user opens it and presses Start; Telegram sends the bot the message `/start <code>`.
    3. One notifier instance, the leader, holds a session-level advisory lock (`pg_try_advisory_lock`) on a dedicated connection and long-polls `getUpdates` with a 25-second timeout. Telegram allows only one poller per bot; the lock enforces that, and it is released automatically if the connection drops.
    4. For a valid, unused code: create a verified Telegram channel with the chat ID, mark the code used, reply "Connected. Alerts will arrive here."
    5. Long polling needs no public URL, so it works in development and production alike.

9. **Channel tests** go through `POST /api/v1/test-runs` with `{ "kind": "channel", "channelId": "…" }`. The notifier sends a test message and, on success, sets `verified_at` (except email, which is verified by its link).

**Code style notes**

- Adapters only translate a message into one provider's format and its response into a `SendResult`. Retry and health logic lives in one place.
- Every outgoing HTTP request goes through the probe's guarded `postJson()`, even to well-known providers. One path is easier to secure than five.
- Escape user-controlled text for each format (HTML for email, Slack's three characters, no mentions on Discord).

**Tests you must write**

- `retry.test.ts`, `render.test.ts`, `signing.test.ts` (unit): the backoff schedule and `Retry-After`; each message kind with times shown in `Asia/Kolkata`; Slack escaping and Discord `allowed_mentions`; tokens that are expired, tampered or signed with another secret are rejected.
- `notifier.int.test.ts` (fake providers on the mock target):
    - one `down` event with Telegram, Discord and webhook channels → each fake inbox receives exactly one message; deliveries are `sent` with `latency_ms`;
    - the webhook signature verifies with the function from section 11.7 and the delivery ID header is present;
    - 500, 500, then 200 → sent on the third attempt;
    - 429 with `retry_after` → `next_attempt_at` is at least that far ahead;
    - 404 → `failed` at once; three such failures mark the channel `broken` and email the owner;
    - a delivery left in `sending` past `locked_until` is sent again (at-least-once);
    - five monitors down at once on one channel → one summary message;
    - the 31st message in an hour → `skipped`.
- `telegram-link.int.test.ts`: a valid code creates a verified channel and sends a confirmation; expired and reused codes are rejected; a second notifier doesn't poll while the first holds the lock.
- `channels-api.int.test.ts`: Discord URL pattern; a webhook to a private address → `TARGET_NOT_ALLOWED`; configs never returned unmasked; another user's channel → 404; attaching an unverified channel → `CHANNEL_NOT_VERIFIED`; feedback `POST` with a valid token records `useful`, a `GET` changes nothing.

**Try it yourself**

```bash
# Point TELEGRAM_API_BASE at the mock target in .env, then:
curl -s -X POST localhost:4000/control/site/shop -d '{"state":"down"}' -H 'Content-Type: application/json'
# ...after the failures are confirmed:
curl -s localhost:4000/fake/inbox | jq
# Make Discord fail and watch retries:
curl -s -X POST localhost:4000/control/provider/discord -d '{"mode":"500"}' -H 'Content-Type: application/json'
docker exec -it watchdog-postgres psql -U watchdog -d watchdog -c \
  "SELECT status, attempts, next_attempt_at, last_error FROM alert_deliveries ORDER BY created_at DESC LIMIT 5;"
```

With a real bot from BotFather, set the real API base and token, link your own Telegram account, and run a test.

**Definition of done**

- [ ] Every alert has a delivery row per channel with a final status, attempts and error.
- [ ] Guarantees 3, 6 and 11 of section 9.5 are covered by tests.
- [ ] A broken channel shows on the dashboard and emails the owner.
- [ ] Decision record `0009-at-least-once-delivery-and-channel-health.md`.

**Beware**

- **Retrying permanent errors** wastes attempts and can get your bot or IP blocked. 401, 403 and 404 mean "stop".
- **Ignoring `Retry-After`** on 429 makes providers rate-limit you harder.
- **State-changing GET links** get clicked by email scanners and link previews.
- **Unescaped user text** in messages: `@everyone` on Discord, `<!channel>` on Slack, HTML in email.
- **Treating webhook URLs as trusted:** they're user-supplied URLs like any monitor target.
- **Two Telegram pollers** get `409 Conflict` from Telegram. One leader only.
- **Long transactions around sends:** claim, commit, send, then record in a new short transaction.

**Interview questions**

- How do you make sure alerts are delivered, and what are the limits of that guarantee?
- How do you avoid alert storms when a hosting provider takes down fifty sites at once?
- How do webhook receivers know a request really came from you?

---

### M8: Statistics and Data Lifecycle

**Goal:** a stats API that answers "how reliable and how fast?" for any range: uptime and error budget, incidents, MTTR and MTBF, p50, p95 and p99, Apdex, response-time series, phase breakdown and failure reasons. Hourly and daily rollups keep long ranges cheap, and retention jobs keep storage flat.

**Why it matters:** these numbers are what users look at every day, quote to their clients, and judge you by. They must be correct, and they must stay fast as data grows.

**Concepts used:** 23, 24, 25, 30.

**Build checklist**

- [ ] Migration `0008_rollups` (section 10.10).
- [ ] `packages/core/src/stats/`: interval maths, `computeUptime`, `LATENCY_BUCKETS_MS`, `percentileFromHistogram`, `apdex`, `mttr`, `mtbf`.
- [ ] Hourly rollup job with a watermark; daily rollup job.
- [ ] Retention job (section 10.14).
- [ ] Stats service choosing raw, hourly or daily data by range.
- [ ] `GET /api/v1/monitors/:id/stats?range=24h|7d|30d|90d|1y`.
- [ ] A seeding helper that inserts realistic synthetic checks for tests.

**How to build it**

1. **Interval maths** (milliseconds since the epoch, end exclusive):

    ```ts
    // packages/core/src/stats/intervals.ts
    export type Interval = { start: number; end: number };

    export function merge(list: Interval[]): Interval[] {
      const sorted = list.filter((i) => i.end > i.start).sort((a, b) => a.start - b.start);
      const out: Interval[] = [];
      for (const i of sorted) {
        const last = out.at(-1);
        if (last && i.start <= last.end) last.end = Math.max(last.end, i.end);
        else out.push({ ...i });
      }
      return out;
    }

    export function subtract(base: Interval[], remove: Interval[]): Interval[] {
      let result = merge(base);
      for (const r of merge(remove)) {
        result = result.flatMap((b) => [
          ...(r.start > b.start ? [{ start: b.start, end: Math.min(b.end, r.start) }] : []),
          ...(r.end < b.end ? [{ start: Math.max(b.start, r.end), end: b.end }] : []),
        ]).filter((i) => i.end > i.start);
      }
      return result;
    }

    export function overlapMs(a: Interval[], b: Interval[]): number {
      let total = 0;
      for (const x of merge(a)) for (const y of merge(b)) total += Math.max(0, Math.min(x.end, y.end) - Math.max(x.start, y.start));
      return total;
    }

    export const totalMs = (list: Interval[]) => merge(list).reduce((sum, i) => sum + (i.end - i.start), 0);
    ```

2. **Uptime** exactly as defined in section 8.4:

    ```ts
    // packages/core/src/stats/uptime.ts
    export function computeUptime(input: { window: Interval; createdAt: number; incidents: Interval[]; excluded: Interval[] }) {
      const start = Math.max(input.window.start, input.createdAt);
      if (start >= input.window.end) return { uptime: null, downtimeMs: 0, observedMs: 0 };
      const observed = subtract([{ start, end: input.window.end }], input.excluded);   // minus pauses and maintenance
      const observedMs = totalMs(observed);
      const downtimeMs = overlapMs(observed, input.incidents);                       // open incidents end at "now"
      return { uptime: observedMs === 0 ? null : 1 - downtimeMs / observedMs, downtimeMs, observedMs };
    }
    ```

3. **Percentiles from histograms** (section 8.5):

    ```ts
    // packages/core/src/stats/histogram.ts
    export const LATENCY_BUCKETS_MS = [50, 100, 200, 300, 500, 750, 1000, 1500, 2000, 3000, 5000, 10000, 30000] as const;
    // A histogram has LATENCY_BUCKETS_MS.length + 1 counts; the last one is "30 s or more".

    export function percentileFromHistogram(hist: readonly number[], p: number): number | null {
      const total = hist.reduce((a, b) => a + b, 0);
      if (total === 0) return null;
      const rank = p * total;
      let cumulative = 0;
      for (let i = 0; i < hist.length; i++) {
        const count = hist[i] ?? 0;
        if (count > 0 && cumulative + count >= rank) {
          const lower = i === 0 ? 0 : LATENCY_BUCKETS_MS[i - 1]!;
          const upper = LATENCY_BUCKETS_MS[i];
          if (upper === undefined) return lower;                   // open-ended last bucket
          return lower + ((rank - cumulative) / count) * (upper - lower);
        }
        cumulative += count;
      }
      return LATENCY_BUCKETS_MS.at(-1)!;
    }
    ```

    The same bucket list goes into SQL as an array; keep one definition and pass it in as a parameter.

4. **Hourly rollup,** recomputed from raw rows and upserted, so running it twice gives the same result:

    ```sql
    WITH b AS (
      SELECT c.monitor_id,
             date_trunc('hour', c.checked_at, 'UTC') AS hour,
             c.ok, c.slow, c.total_ms,
             width_bucket(c.total_ms, $3::int[]) AS bucket,          -- 0..13, matching the 14 counts
             m.apdex_t_ms
      FROM checks c
      JOIN monitors m ON m.id = c.monitor_id
      WHERE c.checked_at >= $1 AND c.checked_at < $2
    ),
    hist AS (
      SELECT monitor_id, hour, bucket, count(*)::int AS n
      FROM b WHERE ok GROUP BY 1, 2, 3
    ),
    hist_arrays AS (
      SELECT k.monitor_id, k.hour, array_agg(coalesce(h.n, 0) ORDER BY g.i) AS latency_hist
      FROM (SELECT DISTINCT monitor_id, hour FROM b) k
      CROSS JOIN generate_series(0, 13) AS g(i)
      LEFT JOIN hist h ON h.monitor_id = k.monitor_id AND h.hour = k.hour AND h.bucket = g.i
      GROUP BY k.monitor_id, k.hour
    ),
    totals AS (
      SELECT monitor_id, hour,
             count(*)::int AS total,
             count(*) FILTER (WHERE NOT ok)::int AS failed,
             count(*) FILTER (WHERE slow)::int AS slow,
             coalesce(sum(total_ms) FILTER (WHERE ok), 0) AS sum_ms,
             min(total_ms) FILTER (WHERE ok) AS min_ms,
             max(total_ms) FILTER (WHERE ok) AS max_ms,
             count(*) FILTER (WHERE ok AND total_ms <= apdex_t_ms)::int AS apdex_satisfied,
             count(*) FILTER (WHERE ok AND total_ms > apdex_t_ms AND total_ms <= 4 * apdex_t_ms)::int AS apdex_tolerating
      FROM b GROUP BY 1, 2
    )
    INSERT INTO check_rollups_hourly
      (monitor_id, hour, total, failed, slow, sum_ms, min_ms, max_ms, latency_hist, apdex_satisfied, apdex_tolerating)
    SELECT t.monitor_id, t.hour, t.total, t.failed, t.slow, t.sum_ms, t.min_ms, t.max_ms, h.latency_hist,
           t.apdex_satisfied, t.apdex_tolerating
    FROM totals t JOIN hist_arrays h USING (monitor_id, hour)
    ON CONFLICT (monitor_id, hour) DO UPDATE SET
      total = EXCLUDED.total, failed = EXCLUDED.failed, slow = EXCLUDED.slow, sum_ms = EXCLUDED.sum_ms,
      min_ms = EXCLUDED.min_ms, max_ms = EXCLUDED.max_ms, latency_hist = EXCLUDED.latency_hist,
      apdex_satisfied = EXCLUDED.apdex_satisfied, apdex_tolerating = EXCLUDED.apdex_tolerating;
    ```

    The job runs at five minutes past each hour, rolls up every complete hour from the watermark in `job_state` up to the hour that ended at least five minutes ago (a check that started at 10:59:58 may be written at 11:00:20), and then advances the watermark. Give it a longer `statement_timeout` with `SET LOCAL`.

5. **Daily rollup** at 00:15 UTC from the 24 hourly rows of the previous UTC day. Sum the counts; add histograms element by element:

    ```sql
    WITH cells AS (
      SELECT monitor_id, (hour AT TIME ZONE 'UTC')::date AS day, u.i, sum(u.v)::int AS v
      FROM check_rollups_hourly, unnest(latency_hist) WITH ORDINALITY AS u(v, i)
      WHERE hour >= $1 AND hour < $2
      GROUP BY 1, 2, 3
    )
    SELECT monitor_id, day, array_agg(v ORDER BY i) AS latency_hist
    FROM cells GROUP BY 1, 2;
    ```

    Join that with the summed totals and upsert into `check_rollups_daily`.

6. **Retention** (daily, after the daily rollup):
    - Drop `checks_YYYYMMDD` partitions older than 30 days **only if** the hourly watermark has passed the end of that day. List partitions from `pg_inherits`, check names against `^checks_\d{8}$`, and drop with a quoted identifier (`sql.table(name)`), never string concatenation.
    - Delete hourly rollups older than 90 days, daily rollups older than the plan's retention, alert events older than 90 days, test runs older than 24 hours, and audit rows older than a year. Delete large tables in batches (`DELETE ... WHERE id IN (SELECT id ... LIMIT 5000)`) so no single statement runs for minutes.
    - Clear `incidents.snapshot` older than 30 days.

7. **The stats service** picks its source by range:

    | Range | Series | Percentiles | Phase breakdown and failure reasons |
    |---|---|---|---|
    | 24 h | Raw checks in 5-minute bins: `date_bin('5 minutes', checked_at, TIMESTAMPTZ '2000-01-01')` | Exact (`percentile_cont`) | From raw |
    | 7 d, 30 d | Hourly rollups | Exact from raw | From raw |
    | 90 d, 1 y | Daily rollups | Summed histograms | Not available (raw data is gone) |

    Uptime, incident counts, MTTR and MTBF always come from incidents, pauses and (from M10) maintenance windows, using `computeUptime`. Daily uptime bars are computed per day in the **viewer's** time zone. Respond with `Cache-Control: private, max-age=30`.

**Code style notes**

- One definition of the bucket list; SQL receives it as a parameter.
- Every job is idempotent: running it twice, or after a crash halfway, gives the same result.
- Return `null`, not `0`, when there isn't enough data (no checks, or too few samples for p99), and let the UI say "not enough data".

**Tests you must write**

- `intervals.test.ts` (unit): overlapping, touching and nested intervals; subtracting the middle, an edge and everything; empty inputs.
- `uptime.test.ts` (unit): the worked example of section 4.4 gives 99.22%; an open incident counts until now; paused time is excluded; an incident before the monitor existed is clipped; a window entirely before creation returns `null`.
- `histogram.test.ts` (unit): the example of section 8.5 gives 400 ms; empty returns `null`; everything in the last bucket returns 30,000.
- `apdex.test.ts` (unit): the example in section 8.6 gives 0.93.
- `rollups.int.test.ts` (seeded checks):
    - hourly totals, failures, sums and histogram counts equal direct SQL over the raw rows;
    - running the job twice gives identical rows;
    - the daily rollup equals rolling up the same day directly;
    - p95 from summed histograms is within one bucket of the exact p95.
- `retention.int.test.ts`: an old partition is dropped only after the watermark passes it; batches delete everything eventually.
- `stats-api.int.test.ts`: each range returns the expected shape; values match the seed; another user gets 404.

**Try it yourself**

```bash
pnpm --filter @watchdog/seed run checks --monitor <monitor id> --days 40   # writes synthetic history
curl -s -b cookies.txt "localhost:5173/api/v1/monitors/<monitor id>/stats?range=30d" | jq '{uptime, p95Ms, apdex, mttrMs}'
docker exec -it watchdog-postgres psql -U watchdog -d watchdog -c "\dt checks_*"
```

**Definition of done**

- [ ] Stats for every range on a monitor with 40 days of seeded data return in under 300 ms locally.
- [ ] Rollups and retention run unattended for a simulated month (seeded) with correct results.
- [ ] Decision record `0010-histograms-and-time-based-uptime.md`.

**Beware**

- **Averaging percentiles** across hours is wrong. Sum histograms instead.
- **Counting checks for uptime** is wrong in both directions. Use incident time.
- **`date_trunc` without `'UTC'`** follows the session's time zone; a connection in IST would bucket by IST half-hours.
- **IST is UTC+5:30:** UTC hourly buckets never line up with IST hours. Show long-range latency per UTC hour or day, and compute uptime bars per viewer's day from incidents.
- **Dropping a partition before rolling it up** loses that day forever. The watermark check is the guard.
- **Huge single `DELETE`s** lock and bloat. Batch them.

**Interview questions**

- How do you compute p95 over a year when raw data only lives 30 days?
- Why is uptime computed from incidents rather than check counts?
- How do you keep a table with millions of rows a day at a fixed size?

---

### M9: Web App: Dashboard and Live Updates

**Goal:** the complete signed-in experience: sign-up and sign-in pages, a dashboard that updates live, an add and edit form with "Test now" and a live time-to-detect hint, a monitor detail page with charts and incidents, channels and settings pages, all accessible, responsive and in light and dark themes. An end-to-end test drives a full outage through the real system.

**Why it matters:** this is what users and clients see, and the portfolio piece people judge in thirty seconds. Live status changes make the product feel trustworthy.

**Concepts used:** 18, 32, 33, 34, 35.

**Build checklist**

- [ ] API: the events hub (LISTEN → SSE) and `GET /api/v1/events`.
- [ ] Web: route tree, API client, query keys and hooks, Better Auth client, protected layout.
- [ ] Pages: sign-up, sign-in, verify notice, forgot and reset password, dashboard, new and edit monitor, monitor detail, incidents, incident detail, channels, settings, link pages (channel verification, alert feedback).
- [ ] `useLiveEvents()` hook.
- [ ] Components: status badge, monitor row, uptime bars, response-time chart, phase breakdown, certificate card, test result panel, quota meter, empty states, error boundaries.
- [ ] Theme tokens, dark mode, focus styles, reduced motion.
- [ ] Playwright end-to-end test.

**How to build it**

1. **The events hub** in the API: one LISTEN connection, fanned out to each user's open streams:

    ```ts
    // apps/api/src/live/events-hub.ts
    export function createEventsHub(databaseUrl: string, logger: Logger) {
      const subscribers = new Map<string, Set<(data: string) => void>>();

      const listener = listen(databaseUrl, ['monitor_events'], (_channel, payload) => {
        let userId: string | undefined;
        try {
          userId = (JSON.parse(payload) as { userId?: string }).userId;
        } catch {
          return;
        }
        for (const send of subscribers.get(userId ?? '') ?? []) send(payload);
      }, logger);

      return {
        subscribe(userId: string, send: (data: string) => void): () => void {
          const set = subscribers.get(userId) ?? new Set();
          if (set.size >= 5) throw new AppError('RATE_LIMITED', 'Too many open live connections');
          set.add(send);
          subscribers.set(userId, set);
          return () => {
            set.delete(send);
            if (set.size === 0) subscribers.delete(userId);
          };
        },
        stop: listener.stop,
      };
    }
    ```

    ```ts
    // apps/api/src/routes/events.ts
    router.get('/events', (req, res) => {
      const user = currentUser(req);
      const unsubscribe = hub.subscribe(user.id, (data) => res.write(`event: monitor\ndata: ${data}\n\n`));
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      });
      res.write(': connected\n\n');
      const ping = setInterval(() => res.write(': ping\n\n'), 25_000);
      req.on('close', () => {
        clearInterval(ping);
        unsubscribe();
      });
    });
    ```

    On shutdown, end all open streams so the server can close.

2. **Routes** (`app/routes.ts`): a marketing layout (M10), an auth layout, an app layout that requires a user, and the public status route (M10). The app layout fetches `/api/v1/me`; a 401 redirects to `/sign-in?next=<path>`.

3. **API client and queries:**

    ```ts
    // apps/web/app/lib/api.ts
    export class ApiError extends Error {
      constructor(readonly status: number, readonly code: string, message: string, readonly fields: Record<string, string[]> | null) {
        super(message);
      }
    }

    export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
      const res = await fetch(path, {
        ...init,
        headers: { 'Content-Type': 'application/json', ...init.headers },
        credentials: 'same-origin',
      });
      if (res.status === 204) return undefined as T;
      const body = await res.json().catch(() => null);
      if (!res.ok) {
        const e = body?.error;
        throw new ApiError(res.status, e?.code ?? 'INTERNAL_ERROR', e?.message ?? 'Something went wrong', e?.fields ?? null);
      }
      return body as T;
    }

    export const queryKeys = {
      me: ['me'] as const,
      monitors: ['monitors'] as const,
      monitor: (id: string) => ['monitors', id] as const,
      stats: (id: string, range: string) => ['monitors', id, 'stats', range] as const,
      checks: (id: string) => ['monitors', id, 'checks'] as const,
      incidents: ['incidents'] as const,
      channels: ['channels'] as const,
    };
    ```

    Browsers send the `Origin` header on same-origin `POST`, `PUT`, `PATCH` and `DELETE` requests made with `fetch`, so the API's Origin check passes without extra code.

4. **Auth pages** use Better Auth's React client (`createAuthClient` from `better-auth/react`): `signUp.email`, `signIn.email`, `signOut`, the password-reset methods and `useSession`. After sign-up, show "Check your inbox" with a resend button. On first sign-in, send the browser's time zone to `PATCH /api/v1/me`.

5. **Live updates in the browser:**

    ```ts
    // apps/web/app/lib/use-live-events.ts
    export function useLiveEvents() {
      const queryClient = useQueryClient();
      useEffect(() => {
        const source = new EventSource('/api/v1/events');
        let opened = false;
        source.addEventListener('open', () => {
          if (opened) void queryClient.invalidateQueries({ queryKey: queryKeys.monitors });   // reconnected: we may have missed events
          opened = true;
        });
        source.addEventListener('monitor', (e) => {
          const { monitorId } = JSON.parse((e as MessageEvent<string>).data) as { monitorId: string };
          void queryClient.invalidateQueries({ queryKey: queryKeys.monitors, exact: true });
          void queryClient.invalidateQueries({ queryKey: queryKeys.monitor(monitorId) });
          void queryClient.invalidateQueries({ queryKey: queryKeys.incidents });
        });
        return () => source.close();
      }, [queryClient]);
    }
    ```

    `EventSource` reconnects by itself. Also refetch the monitor list every 60 seconds as a safety net.

6. **The monitor form** (React Hook Form with the shared `CreateMonitor` schema through a Zod resolver):
    - **Basics:** name, URL, interval. That's enough to save.
    - **Request:** method, headers, secret headers (write-only fields showing "••••4f2a" when editing), body.
    - **Checks:** expected status, keyword, JSON assertions (path, operator, value rows), final URL.
    - **Tolerance:** thresholds, retry delay, reminders, slow threshold, with the live hint: "You'll know within about 7 minutes" from `worstCaseDetectSeconds`.
    - **Alerts:** channel checkboxes (verified ones only), plus a link to add a channel.
    - **Test now:** a mutation that creates a test run, then a query polling it every 500 ms until done. The result panel shows status, a horizontal phase bar, TLS details, redirect hops, each assertion's pass or fail, and the body preview.
    - Plain-language labels throughout: "Alert me after 3 failed checks in a row", not "failure threshold".

7. **Monitor detail:**
    - Header: name, URL, status badge, "measured from Bangalore", last checked, pause, resume, edit, delete.
    - Range selector (24 h, 7 d, 30 d, 90 d, 1 y).
    - Cards: uptime with error budget, p50, p95 and p99, Apdex with its rating, MTTR, incidents.
    - Charts (Recharts): response time (average and p95 lines), stacked phase bars, 90 uptime bars (one per day, coloured and labelled for screen readers, with a tooltip).
    - Incidents list with start, duration, cause and alert deliveries; certificate card with expiry and issuer; recent checks table.

8. **Dashboard:** summary cards (up, down, paused, overall uptime for 24 h, 7 d and 30 d), the monitor list with live status and last response time, recent incidents, broken-channel banner, quota meter ("12 of 20 monitors"), and an empty state that walks a new user to their first monitor.

9. **Channels and settings:** add channels per type (Telegram via the link flow), verify, test, enable, see health and last error. Settings: name, time zone, plan and usage, delete account (type DELETE to confirm).

10. **Design:** Tailwind CSS 4 tokens (`@theme`) for colours, spacing and type; light and dark themes from `prefers-color-scheme` with a toggle; status always shown as icon plus text; visible focus rings; `prefers-reduced-motion` respected. This site is also your portfolio: give it a distinctive look, not the default template.

11. **End-to-end test (Playwright):** start the whole stack with the mock target; sign up; read the verification email through Mailpit's API (`http://localhost:8025/api/v1/messages`); verify; link a fake Telegram chat; add a monitor for `http://mock-target:4000/site/shop`; run "Test now"; save; switch the site down through the mock target's control endpoint; wait for the status to change to Down **without reloading**; check the fake Telegram inbox; switch it up; see Recovered.

**Code style notes**

- No `fetch` in components: hooks in `app/lib/queries.ts` wrap every endpoint.
- Every list, chart and page has three states designed: loading, empty and error.
- Times always show the time zone ("10:05 IST").

**Tests you must write**

- `events.int.test.ts` (API): a `NOTIFY` for user A reaches A's stream and not B's; a sixth stream is refused; closing the request unsubscribes.
- Component tests (optional, Vitest with Testing Library): the form shows the right time-to-detect as thresholds change; secret header fields never render stored values.
- `outage.e2e.ts` (Playwright): the flow in step 11.

**Try it yourself**

1. `pnpm dev`, sign up, verify through http://localhost:8025, add a monitor for `http://localhost:4000/site/shop` with a 30-second interval.
2. Open the dashboard, then in a terminal: `curl -s -X POST localhost:4000/control/site/shop -H 'Content-Type: application/json' -d '{"state":"down"}'`.
3. Watch the row change to Down on its own about a minute later.

**Definition of done**

- [ ] Every page works on a phone-width screen and with the keyboard only.
- [ ] Status changes appear without a reload, and after a lost connection the page catches up.
- [ ] The end-to-end test passes in CI.
- [ ] Decision record `0011-sse-with-listen-notify.md`.

**Beware**

- **Compression or buffering proxies** hold SSE messages back. Don't compress `/api/v1/events`, and check your proxy streams it (Caddy does).
- **Fetching in `useEffect`** brings race conditions, missing caching and double requests. Use TanStack Query.
- **Forgetting to refetch after reconnecting** leaves the dashboard showing stale status after a laptop sleeps.
- **Colour-only status** fails colour-blind users and screenshots in greyscale.
- **Rendering stored secrets into form fields** sends them to the browser.

**Interview questions**

- How do status changes reach the browser in under a second, end to end?
- Why SSE rather than WebSockets or polling?
- How did you structure server state in the React app?

---

### M10: Public Site, Status Pages and Badges

**Goal:** fast, pre-rendered marketing pages that sell your services and explain Watchdog and its bot; a contact form; maintenance windows that silence alerts and protect uptime numbers; public status pages; and SVG badges for READMEs.

**Why it matters:** the landing page is where visitors decide in seconds whether you're worth contacting. Status pages and badges are features users share, which brings in more users and shows clients what you deliver.

**Concepts used:** 17, 34, 35.

**Build checklist**

- [ ] Pre-rendered routes: `/`, `/features`, `/pricing`, `/services`, `/bot`, `/legal/terms`, `/legal/privacy`, `/legal/acceptable-use`.
- [ ] Per-page titles, descriptions and Open Graph tags; `robots.txt` and `sitemap.xml`.
- [ ] `POST /api/v1/contact` with a honeypot field and strict rate limit.
- [ ] Migration `0009_public` (section 10.11).
- [ ] Maintenance windows: API, the real `isInMaintenance`, exclusion in stats, reminders skip them.
- [ ] Status pages: owner API, public API with caching, the `/status/:slug` page.
- [ ] Badges: `public_id`, `GET /badge/:publicId.svg`.

**How to build it**

1. **Marketing pages.** Each route exports `meta` for its title and description. Content:
    - **Landing:** what you build for clients, what Watchdog does in one sentence, a live widget reading your own public status page, how it works in three steps, a sign-up button.
    - **Features** and **Pricing:** honest limits (one location, raw HTML only), Free plan details, "Pro coming later".
    - **Services:** your web development offer, past work, the contact form, the "we build it, then watch over it" pitch.
    - **Bot:** who `WatchdogBot` is, its User-Agent, the server's IP addresses, what a check does (one request per interval), how to contact you to stop checks.
    - **Legal:** terms, privacy policy (what's stored, retention from section 10.14, deletion), acceptable use (only monitor sites you're authorised to). Have them reviewed; if your users are in India, check current requirements under the Digital Personal Data Protection Act and its rules.

2. **Contact form:** no login; `name`, `email`, `message`, plus a hidden `website` field that humans leave empty (bots fill it, so drop those silently). Five messages per hour per IP. Store the message and email it to you.

3. **Maintenance windows:**
    - API: create (one monitor, or all of the user's monitors when `monitorId` is null), list, update, delete. Windows end after they start and last at most 7 days.
    - Replace the M6 stub:

        ```sql
        SELECT 1 FROM maintenance_windows
        WHERE user_id = $1
          AND (monitor_id IS NULL OR monitor_id = $2)
          AND starts_at <= $3 AND ends_at > $3
        LIMIT 1;
        ```

    - Stats subtract windows from observed time (they join pauses in `excluded`); reminders skip incidents in maintenance; status pages show ongoing and upcoming maintenance.

4. **Status pages, owner side:** create with a slug (lowercase letters, digits and dashes), title, description and time zone; choose monitors with public display names and order; publish or unpublish. The plan limits how many pages a user has.

5. **Status pages, public side:** `GET /api/v1/public/status/:slug` returns only what the owner chose to show:

    ```json
    {
      "title": "Acme Shop status",
      "overall": "partial_outage",
      "components": [
        { "name": "Website", "status": "down", "uptime90d": 0.9991,
          "days": [{ "date": "2026-10-21", "uptime": 1 }, { "date": "2026-10-22", "uptime": 0.9922 }] }
      ],
      "incidents": [{ "component": "Website", "startedAt": "…", "resolvedAt": null }],
      "maintenance": [],
      "updatedAt": "2026-10-22T04:40:00.000Z"
    }
    ```

    - Never include URLs, error messages, snapshots or internal IDs.
    - Overall status: maintenance if a window is active; otherwise major outage if every component is down, partial outage if some are, degraded if any is slow; otherwise operational.
    - Day bars are computed per day in the page's time zone with `computeUptime`.
    - Cache each slug in memory for 30 seconds and send `Cache-Control: public, max-age=30`. Unpublished or unknown slugs return 404.
    - The web route `/status/:slug` isn't pre-rendered; it loads through the SPA fallback and fetches this endpoint.

6. **Badges:** the owner enables a badge, which generates a random `public_id` (never the monitor's UUID). `GET /badge/:publicId.svg?kind=status|uptime30d` returns an SVG:

    ```ts
    export function badgeSvg(label: string, value: string, color: BadgeColor): string {
      const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
      const lw = 6 * label.length + 12;
      const vw = 6 * value.length + 12;
      return `<svg xmlns="http://www.w3.org/2000/svg" width="${lw + vw}" height="20" role="img" aria-label="${esc(label)}: ${esc(value)}">`
        + `<rect width="${lw}" height="20" fill="#555"/><rect x="${lw}" width="${vw}" height="20" fill="${BADGE_COLORS[color]}"/>`
        + `<g fill="#fff" font-family="Verdana,DejaVu Sans,sans-serif" font-size="11" text-anchor="middle">`
        + `<text x="${lw / 2}" y="14">${esc(label)}</text><text x="${lw + vw / 2}" y="14">${esc(value)}</text></g></svg>`;
    }
    ```

    Colours come from a fixed palette, never from input. Respond with `Content-Type: image/svg+xml`, `Cache-Control: public, max-age=300` and `Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'`, so an SVG opened directly can't run anything.

**Code style notes**

- Public endpoints have their own DTOs; never reuse owner DTOs for public output.
- Everything shown publicly that a user typed (titles, display names) is escaped by React or by the SVG escaper.

**Tests you must write**

- `overall-status.test.ts` (unit): each rule above.
- `maintenance.int.test.ts`: a DOWN confirmed during a window sends no alert and doesn't reduce uptime; a window on another monitor doesn't apply; windows can't end before they start.
- `status-pages.int.test.ts`: the public response contains no URL or error text (search the JSON); unpublished → 404; a second request within 30 seconds doesn't hit the database; slug rules; plan limit.
- `badges.int.test.ts`: a monitor named `<script>` produces escaped SVG text; headers are set; an unknown ID returns a 404.
- `contact.int.test.ts`: the honeypot drops silently; the sixth message in an hour → 429.
- A build check in CI: `react-router build` writes HTML for every pre-rendered path, and each contains its page title.

**Try it yourself**

```bash
pnpm --filter @watchdog/web build && ls apps/web/build/client apps/web/build/client/pricing
curl -s localhost:5173/api/v1/public/status/acme | jq
curl -si "localhost:5173/badge/<public id>.svg?kind=uptime30d"
```

**Definition of done**

- [ ] View-source on `/` shows the real content, not an empty shell.
- [ ] A status page reveals nothing the owner didn't choose to publish.
- [ ] Maintenance silences alerts and leaves uptime untouched.
- [ ] Decision record `0012-status-pages-and-public-data.md`.

**Beware**

- **Leaking internals on public pages:** URLs, error messages and IP addresses help attackers.
- **SVG is code:** unescaped text in a badge is a script injection.
- **Caching per user on public endpoints:** cache by slug only, and never cache owner endpoints publicly.
- **Pre-rendering pages that need a session** bakes signed-out HTML into them; pre-render only public pages.

**Interview questions**

- How do you make a public, cacheable page from private data safely?
- How do maintenance windows affect alerts and uptime, and why?

---

### M11: Admin, Abuse Protection and Self-Monitoring

**Goal:** you can run Watchdog: an admin panel for users, plans and blocked hosts; metrics and a Grafana dashboard; a doctor job that checks the guarantees in production; Watchdog watched from outside so its own failures reach you; a runbook for bad days.

**Why it matters:** "a monitoring service that fails silently" is the worst version of this product. Abuse, a stuck scheduler or a full disk must reach you before users notice.

**Concepts used:** 22, 30, 31.

**Build checklist**

- [ ] Migration `0010_admin_and_feedback` (section 10.12): `feedback` and `blocked_hosts`.
- [ ] Admin API and pages: users (search, usage, plan, disable, enable), blocked hosts, top targets, system health, feedback, audit log.
- [ ] Metrics with prom-client in API and worker, on internal ports.
- [ ] Prometheus and Grafana under the `observability` Compose profile, with a dashboard JSON.
- [ ] Doctor job, its results in `job_state`, metrics and an owner alert.
- [ ] Dead man's switch to an external heartbeat service; external uptime checks.
- [ ] In-app feedback.
- [ ] `docs/runbook.md`.

**How to build it**

1. **Admin actions** (all audit-logged, all behind `requireAdmin`):
    - **Disable a user** in one transaction: set `disabled_at` and the reason; suspend their monitors (`suspended_reason = 'account_disabled'`, `claim_id = NULL`); end their sessions with `DELETE FROM session WHERE "userId" = $1`. Enabling reverses only what disabling did.
    - **Change plan:** update `profiles.plan_id`; if the user is now over the limit, suspend the newest monitors beyond it with `suspended_reason = 'over_quota'` and tell them.
    - **Block a host** (abuse or a complaint from the site owner): add it to `blocked_hosts`, suspend every monitor on it with `suspended_reason = 'target_blocked'`, and reject new ones.
    - **Top targets:** monitors and checks per minute grouped by `target_host`, to spot one site being hammered by many accounts.

2. **Metrics:**

    | Metric | Type | Labels |
    |---|---|---|
    | `watchdog_checks_total` | Counter | `result` (ok, fail), `reason` |
    | `watchdog_check_duration_seconds` | Histogram | none |
    | `watchdog_schedule_lag_seconds` | Histogram | none |
    | `watchdog_checks_in_flight` | Gauge | none |
    | `watchdog_stale_results_total` | Counter | none |
    | `watchdog_canary_healthy` | Gauge | none |
    | `watchdog_alert_deliveries_total` | Counter | `channel` (type), `status` |
    | `watchdog_alert_latency_seconds` | Histogram | `channel` |
    | `watchdog_outbox_pending` | Gauge (SQL on scrape) | none |
    | `watchdog_doctor_failures` | Gauge | `check` |
    | `http_request_duration_seconds` (API) | Histogram | `route`, `method`, `status` |

    `collectDefaultMetrics()` adds memory, CPU and event-loop delay. Labels are small fixed sets: never a user, monitor or URL. Serve `/metrics` on an internal port (9464 for the API, 9465 for the worker) that Caddy never exposes.

3. **Grafana dashboard** (committed as JSON): checks per second by result; schedule lag p50 and p95; in-flight checks against concurrency; event-loop delay p99; alert latency p95; outbox backlog; deliveries by status; canary health; doctor failures; API p95 by route; database connections.

4. **The doctor** runs every 10 minutes and checks the guarantees of section 9.5 against real data:

    | Check | Query (simplified) |
    |---|---|
    | `down_without_incident` | `status = 'down'` with no open incident |
    | `incident_on_healthy_monitor` | an open incident on a monitor that is `up` or `pending` |
    | `current_incident_mismatch` | `current_incident_id` isn't the open incident |
    | `down_alert_missing` | an open incident confirmed over 5 minutes ago, not in maintenance, with verified channels, and no `down` event |
    | `stuck_deliveries` | deliveries `pending` or `sending` for over an hour |
    | `overdue_monitors` | active monitors with `next_check_at` more than 10 minutes in the past |
    | `future_partitions` | fewer than 3 future daily partitions |
    | `rollup_watermark_stale` | hourly watermark more than 3 hours behind |

    Store the results in `job_state`, export them as metrics, show them on the admin system page, and email the owner (at most once an hour) when any check fails.

5. **Watch Watchdog from outside:**
    - **Dead man's switch:** every minute, if the scheduler loop ran and schedule lag is acceptable, the worker sends a request to `EXTERNAL_HEARTBEAT_URL` (a service such as Healthchecks.io). If the worker dies, stalls or loses the internet, the pings stop and that service alerts you.
    - **External uptime checks** on `https://your-domain/` and `/api/ready` from a different provider. A monitor can't reliably report its own total outage.
    - **Error tracking** (optional): Sentry or similar for API, worker and web, with secrets scrubbed.

6. **Runbook** (`docs/runbook.md`): for each situation, how to notice it, check it and fix it. At least: worker down or stuck, database disk filling, outbox backlog growing, a provider failing, doctor failures, canaries unhealthy, restoring from backup, rotating a leaked secret.

**Code style notes**

- Admin routes return more detail than user routes but still never secrets.
- Every admin write is one transaction plus one audit row.
- Health and metrics endpoints never require the database to be fast: `/api/health` doesn't touch it at all.

**Tests you must write**

- `admin.int.test.ts`: non-admins get 403 on every admin route; disabling a user ends their session (their next request is 401), suspends their monitors (never claimed), and is audit-logged; enabling restores only those monitors; blocking a host suspends its monitors and rejects new ones.
- `doctor.int.test.ts`: on clean data every check passes; for each check, insert the inconsistency with SQL and see exactly that check fail.
- `metrics.int.test.ts`: `/metrics` contains the metric names and no UUIDs or URLs.
- `dead-mans-switch.test.ts` (unit): pings only when the loop is healthy.

**Try it yourself**

```bash
docker compose --profile observability up -d     # Prometheus on :9090, Grafana on :3001
# import observability/grafana-dashboard.json, then:
curl -s localhost:4000/control/site/shop -X POST -H 'Content-Type: application/json' -d '{"state":"down"}'
```

Watch checks, failures, an alert and its latency appear on the dashboard.

**Definition of done**

- [ ] You'd be told within 5 minutes if the worker stopped, without looking at anything.
- [ ] The doctor passes on real data after a week of running.
- [ ] The runbook covers every alert you can receive.
- [ ] Decision record `0013-doctor-and-dead-mans-switch.md`.

**Beware**

- **High-cardinality metric labels** (monitor IDs, URLs) explode Prometheus memory.
- **Monitoring only from inside:** if the server is down, nothing inside it can tell you.
- **Disabling a user without ending sessions** leaves them signed in until the cookie expires.
- **Admin pages without audit logs** make abuse investigations guesswork.

**Interview questions**

- How do you know your monitoring system itself is healthy?
- How do you stop the product from being used to attack other sites?
- What checks run continuously in production to catch logic bugs?

---

### M12: Deployment and Launch

**Goal:** Watchdog live on your domain over HTTPS on one VPS: Docker images built in CI, Caddy in front, the worker on a restricted network, PostgreSQL backed up off-site with a tested restore, migrations as a deliberate step, email authenticated with SPF, DKIM and DMARC, and a launch checklist completed.

**Why it matters:** a portfolio project people can't use is a screenshot. A live product with real users, real alerts and a real status page is proof.

**Concepts used:** 31, 37, 38.

**Build checklist**

- [ ] `build.mjs` for API and worker (esbuild), including a `migrate` entry point.
- [ ] Dockerfiles: API, worker, and web (static build inside a Caddy image).
- [ ] `Caddyfile` and `compose.prod.yaml`.
- [ ] Server hardened; Docker installed; firewall open only on 22, 80 and 443.
- [ ] `.env.production` on the server only; keys generated; encryption keys stored separately.
- [ ] DNS for the site; SPF, DKIM and DMARC for the sending domains.
- [ ] Backups: nightly, encrypted, off-site, restore tested.
- [ ] CI builds and pushes images; a deploy job with manual approval.
- [ ] Launch checklist done.

**How to build it**

1. **Bundle the API and worker:**

    ```js
    // apps/api/build.mjs (the worker's is the same with its own entry points)
    import { build } from 'esbuild';
    import { readFile } from 'node:fs/promises';

    const pkg = JSON.parse(await readFile(new URL('./package.json', import.meta.url), 'utf8'));
    // npm dependencies stay external and are installed in the image; workspace packages are bundled in.
    const external = Object.keys(pkg.dependencies ?? {}).filter((name) => !name.startsWith('@watchdog/'));

    await build({
      entryPoints: ['src/main.ts', 'src/migrate.ts'],
      outdir: 'dist',
      bundle: true,
      platform: 'node',
      format: 'esm',
      target: 'node24',
      sourcemap: true,
      external: [...external, 'pg-native'],
      // Lets bundled CommonJS code call require() inside an ES module.
      banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
    });
    ```

    Every npm package the app needs at runtime, including those used only through workspace packages (for example `pg`), should be listed in the app's own `dependencies` so it is installed in the image and kept external.

2. **Images:**

    ```dockerfile
    # apps/api/Dockerfile (build from the repository root)
    FROM node:24-slim AS base
    RUN npm install -g pnpm@10
    WORKDIR /repo

    FROM base AS build
    COPY . .
    RUN pnpm install --frozen-lockfile && pnpm --filter @watchdog/api build

    FROM base AS prod-deps
    COPY . .
    RUN pnpm install --frozen-lockfile --prod --filter "@watchdog/api..."

    FROM node:24-slim
    ENV NODE_ENV=production
    WORKDIR /repo
    COPY --from=prod-deps /repo/node_modules ./node_modules
    COPY --from=prod-deps /repo/apps/api/node_modules ./apps/api/node_modules
    COPY --from=build /repo/apps/api/dist ./apps/api/dist
    USER node
    EXPOSE 3000
    CMD ["node", "--enable-source-maps", "apps/api/dist/main.js"]
    ```

    ```dockerfile
    # apps/web/Dockerfile: the static site inside Caddy
    FROM node:24-slim AS build
    RUN npm install -g pnpm@10
    WORKDIR /repo
    COPY . .
    RUN pnpm install --frozen-lockfile && pnpm --filter @watchdog/web build

    FROM caddy:2
    COPY --from=build /repo/apps/web/build/client /srv/web
    COPY Caddyfile /etc/caddy/Caddyfile
    ```

    Add a `.dockerignore` with `node_modules`, `**/dist`, `**/build`, `.git` and `.env*`.

3. **Caddy** serves the site, proxies the API and gets certificates automatically:

    ```text
    {
      email you@example.in
    }

    watchdog.example.in {
      @backend path /api/* /hb/* /badge/*
      handle @backend {
        reverse_proxy api:3000
      }
      handle {
        root * /srv/web
        encode zstd gzip
        header /assets/* Cache-Control "public, max-age=31536000, immutable"
        try_files {path} {path}/index.html /__spa-fallback.html
        file_server
      }
      header {
        Strict-Transport-Security "max-age=31536000; includeSubDomains"
        X-Content-Type-Options "nosniff"
        Referrer-Policy "strict-origin-when-cross-origin"
        Permissions-Policy "camera=(), microphone=(), geolocation=()"
        X-Frame-Options "DENY"
        -Server
      }
    }
    ```

    Compression is only enabled for static files, so the SSE stream under `/api` is never buffered. React Router's pre-rendered pages contain small inline scripts, so start with a `Content-Security-Policy-Report-Only` header and tighten it once you see what's needed.

4. **Production Compose** with separate networks. The worker can reach PostgreSQL and the internet, but not Caddy or the API:

    ```yaml
    # compose.prod.yaml
    services:
      caddy:
        image: ghcr.io/<you>/watchdog-web:${TAG}
        ports: ["80:80", "443:443", "443:443/udp"]
        volumes: [caddy_data:/data, caddy_config:/config]
        networks: [edge]
        restart: unless-stopped
      api:
        image: ghcr.io/<you>/watchdog-api:${TAG}
        env_file: .env.production
        networks: [edge, data]
        depends_on: { postgres: { condition: service_healthy } }
        restart: unless-stopped
      worker:
        image: ghcr.io/<you>/watchdog-worker:${TAG}
        env_file: .env.production
        networks: [data]
        stop_grace_period: 40s          # time to finish in-flight checks on deploy
        depends_on: { postgres: { condition: service_healthy } }
        restart: unless-stopped
      postgres:
        image: postgres:17
        env_file: .env.postgres
        volumes: [pgdata:/var/lib/postgresql/data]
        networks: [data]
        healthcheck:
          test: ["CMD-SHELL", "pg_isready -U $${POSTGRES_USER}"]
          interval: 5s
          retries: 10
        restart: unless-stopped
    networks:
      edge: {}
      data: {}
    volumes:
      pgdata: {}
      caddy_data: {}
      caddy_config: {}
    ```

    PostgreSQL has no published port; reach it with `docker compose exec postgres psql` or an SSH tunnel.

5. **The server:** a VPS in India if most users are there (for example in Bangalore or Mumbai), so "measured from" means something to them. Start around 2 vCPU, 4 GB RAM and 80 GB disk, then size from M14's numbers. Use a current Ubuntu LTS, SSH keys only, `ufw` allowing 22, 80 and 443, automatic security updates, and a non-root deploy user in the `docker` group. Many cloud servers expose a metadata service at `169.254.169.254`; the SSRF guard blocks it, and a host firewall rule dropping traffic from Docker networks to that address adds a second layer.

6. **Secrets:** `.env.production` lives only on the server (`chmod 600`). Generate every secret fresh for production. Store `ENCRYPTION_KEYS` and `BETTER_AUTH_SECRET` in a password manager too: if they are lost, encrypted channel configs and secret headers can't be recovered, even from backups.

7. **Email:** follow your provider's setup for the sending subdomains (for example `mail.` for account emails and `notify.` for alerts): its SPF include, its DKIM records, and a DMARC record starting at `p=none` with reports, moving to `quarantine` once reports look clean. Test with a deliverability checker before launch.

8. **Migrations** run as a deploy step, never automatically on app start: `docker compose run --rm api node apps/api/dist/migrate.js`. Write migrations so the previous version of the code still works after they run (add columns first, remove old ones in a later release), because old containers keep running for a moment during a deploy.

9. **Backups:**
    - Nightly `pg_dump --format=custom`, encrypted (for example with `age`), uploaded to object storage in another provider or region.
    - Keep 7 daily and 4 weekly copies.
    - Monthly restore drill: restore into a scratch container, run the migrations check and the doctor, and record how long it took.

10. **CI/CD:** on every push to `main`, build the three images, tag them with the commit SHA and push to GitHub Container Registry. A `deploy` job, protected by a GitHub environment that needs your approval, connects over SSH and runs: pull images → run migrations → `docker compose up -d` → check `/api/ready`.

11. **Launch checklist**
    - [ ] `ALLOW_PRIVATE_TARGETS` is false (the app refuses to start otherwise).
    - [ ] Free plan limits are conservative (20 monitors, 5 minutes) until M14's numbers say otherwise.
    - [ ] Legal pages, bot page and contact form live.
    - [ ] SPF, DKIM and DMARC pass; test emails land in the inbox.
    - [ ] Backups run and one restore has been tested.
    - [ ] External uptime checks and the dead man's switch alert you.
    - [ ] Your admin account exists; a test user has been disabled and re-enabled.
    - [ ] Watchdog's own public status page is published, built with its own status page feature.

**Code style notes**

- Images are immutable and tagged by commit; never `latest` in production.
- Configuration comes only from environment variables validated at startup.

**Tests you must write**

- CI builds all three images on every push to `main`.
- A smoke test after deploy: `/api/ready` returns 200, `/` returns pre-rendered HTML, a test sign-up email arrives.
- A restore test: the latest backup restores and passes the doctor.

**Try it yourself**

```bash
docker compose -f compose.prod.yaml --env-file .env.production config     # validate before deploying
TAG=$(git rev-parse --short HEAD) docker compose -f compose.prod.yaml up -d
curl -sI https://watchdog.example.in | head -n 5
```

**Definition of done**

- [ ] The site serves over HTTPS with an A grade on a security-headers check.
- [ ] Deploying a new version loses no checks and no alerts (the worker finishes in-flight checks; leases cover the rest).
- [ ] A backup has been restored successfully.
- [ ] Decision record `0014-single-vps-with-caddy.md`.

**Beware**

- **Running migrations automatically on start** with several containers races, and a failed migration crash-loops the app.
- **Publishing the database port** "temporarily" gets found by scanners within hours.
- **Losing the encryption keys** makes every stored secret unreadable; back them up separately from the database.
- **No `stop_grace_period`:** Docker kills the worker after 10 seconds, mid-check.
- **Untested backups** aren't backups.

**Interview questions**

- Walk me through your deployment, from `git push` to running containers.
- How do you deploy without losing scheduled checks or alerts?
- How would you recover if the server disappeared tonight?

---

### M13: More Checks and Channels

**Goal:** six additions on the same foundations: heartbeat monitors for scheduled jobs, TCP port checks, richer API assertions (headers, JSON Schema, safe regex), a security-headers grade, domain expiry through RDAP, and browser push alerts from an installable web app.

**Why it matters:** each one answers a question users actually ask ("did my backup run?", "is my database port open?", "is my API returning the right shape?", "when does my domain expire?"), and each reuses the engine, state machine and outbox rather than adding new machinery.

**Concepts used:** 8, 9, 10, 12, 27, 36.

**Build checklist**

- [ ] Migration `0011_more_checks` (section 10.13), which also adds `domain_expiring` to the alert kinds.
- [ ] `CreateMonitor` becomes a discriminated union on `type`: `http`, `tcp`, `heartbeat`.
- [ ] Heartbeats: token, `/hb/*` endpoints, deadline scheduling, durations, cron schedules.
- [ ] TCP: `probeTcp`, per-user and per-host port limits.
- [ ] Assertions: headers, JSON Schema (Ajv), regex keywords (RE2).
- [ ] Daily security-headers scan and grade.
- [ ] Daily RDAP domain-expiry job and alerts.
- [ ] Web push: manifest, service worker, VAPID keys, the `push` channel.

**How to build it**

**A. Heartbeat monitors**

1. Creating one generates a token of 32 random bytes (base64url) and shows the ping URL with examples:

    ```bash
    # at the end of a cron job
    curl -fsS -m 10 --retry 3 https://watchdog.example.in/hb/<token> > /dev/null

    # with duration and explicit failure
    curl -fsS -m 10 https://watchdog.example.in/hb/<token>/start
    ./backup.sh && curl -fsS -m 10 https://watchdog.example.in/hb/<token> \
                || curl -fsS -m 10 --data-raw "exit code $?" https://watchdog.example.in/hb/<token>/fail
    ```

2. The schedule is either a period (`heartbeat_period_seconds`) or a cron expression with a time zone, plus a grace period. `croner` validates the expression and computes the next expected run.

3. The **deadline** is stored in `next_check_at`: the next expected ping plus grace. The engine already claims monitors whose `next_check_at` has passed (remove the `type` filter from the claim query); for a heartbeat, being claimed means "no ping arrived in time", so `runCheck` returns a failure with reason `heartbeat_missed` and no network call. Heartbeats default to thresholds of 1.

4. **Pings** (`GET`, `HEAD` or `POST` on `/hb/:token`, `/start`, `/fail`): unknown tokens get a plain 404; limit 60 pings per minute per token and per IP; bodies up to 10 KB are stored. In one transaction: insert into `heartbeat_pings`, set `last_ping_at` (or `last_start_at` for `/start`), clear `claim_id` (any in-flight "missed" verdict becomes stale), move `next_check_at` to the next deadline, and apply a synthetic success (or, for `/fail`, a failure with reason `heartbeat_failed`) through the same `transition()` and `enqueueAlert()`. A success after a `/start` records the job's duration. This is the one place where the API writes monitor state; it uses the same core functions as the engine.

**B. TCP port checks**

```ts
// packages/probe/src/tcp-probe.ts (outline)
export function probeTcp(host: string, port: number, timeoutMs: number, deps: ProbeDeps): Promise<TcpResult> {
  return new Promise((resolve) => {
    const marks: Marks = { start: performance.now() };
    const socket = net.connect({ host, port, lookup: createSafeLookup(deps.resolver, deps.policy.allowPrivateTargets, marks) });
    const timer = setTimeout(() => socket.destroy(new ProbeError('connect_timeout', `No connection within ${timeoutMs} ms`, marks)), timeoutMs);
    socket.once('connect', () => {
      marks.connect = performance.now();
      clearTimeout(timer);
      socket.destroy();
      resolve({ ok: true, timings: tcpTimings(marks), remoteAddress: socket.remoteAddress ?? null });
    });
    socket.once('error', (error) => {
      clearTimeout(timer);
      resolve({ ok: false, ...toFailure(classify(error, marks)) });
    });
  });
}
```

Any port is allowed, but to keep this from becoming a port scanner: targets must be public, a user can have at most 10 TCP monitors and at most 3 different ports per host, and the usual interval floor applies. Check IP-literal hosts with `isPublicAddress` before connecting, as for HTTP.

**C. Richer API assertions**

- **Headers:** `[{ name, op: 'equals' | 'contains' | 'exists' | 'not_exists', value }]`, names compared case-insensitively; failures use reason `assertion`.
- **JSON Schema:** stored in the config (up to 20 KB) and compiled when saving, so invalid schemas are rejected with a clear message. In the worker, compiled validators are cached by a hash of the schema. Ajv uses RE2 for the schema's `pattern` keywords, so a hostile pattern can't hang the worker:

    ```ts
    import Ajv from 'ajv';
    import RE2 from 're2';

    const ajv = new Ajv({ allErrors: false, strict: true, code: { regExp: RE2 as never } });
    ```

    The failure message lists the first three errors with their paths.
- **Regex keyword:** a pattern up to 200 characters, compiled with `new RE2(pattern, caseSensitive ? '' : 'i')`. RE2 runs in linear time; it doesn't support backreferences or lookarounds, which the form explains.

**D. Security-headers grade** (daily, HTTPS monitors only, through the probe):

| Check | Points |
|---|---|
| `Strict-Transport-Security` with `max-age` of at least 180 days | 20 |
| `Content-Security-Policy` (enforced, not only report-only) | 20 |
| Clickjacking protection: CSP `frame-ancestors` or `X-Frame-Options` | 15 |
| Every `Set-Cookie` has `Secure` and `SameSite` | 15 |
| `X-Content-Type-Options: nosniff` | 10 |
| `Referrer-Policy` | 10 |
| `Permissions-Policy` | 5 |
| No version numbers in `Server` or `X-Powered-By` | 5 |

A at 90 or more, B at 75, C at 60, D at 40, F below; no valid HTTPS is an automatic F. Each finding comes with a one-line fix. Present it as "a quick hygiene check", not a security audit; this makes a natural conversation starter with web-development clients.

**E. Domain expiry (RDAP)**

1. A daily job collects the registrable domains of active HTTP monitors with `tldts` (`shop.example.co.in` → `example.co.in`) and skips any checked in the last 24 hours.
2. It loads IANA's RDAP bootstrap file (`https://data.iana.org/rdap/dns.json`, cached for a day) and finds the RDAP server for the domain's TLD.
3. It requests `<server>domain/<domain>` with `Accept: application/rdap+json` through the probe, at most one request per second per server, honouring 429.
4. The expiry date is the `eventDate` of the event whose `eventAction` is `expiration`. Store it in `domain_status`. TLDs without RDAP are stored as `unsupported` and shown as "not available for this domain".
5. Alerts reuse the certificate threshold logic (30, 14 and 7 days) with `domain_alerted_days`, as a `domain_expiring` event.

**F. Web push**

1. Generate VAPID keys once (`npx web-push generate-vapid-keys`) and store them as environment variables.
2. Add a web app manifest (name, icons, `display: standalone`) and a service worker that shows notifications on `push` and opens the incident on `notificationclick`.
3. In settings, "Enable notifications on this device" asks permission, subscribes with the public VAPID key, and posts the subscription to `POST /api/v1/push-subscriptions`, which creates a `push` channel with the subscription encrypted.
4. Accept only subscription endpoints on known push services (`fcm.googleapis.com`, `updates.push.services.mozilla.com`, `*.notify.windows.com`, `web.push.apple.com`). The endpoint comes from the browser, so an attacker could submit their own URL; the `web-push` library makes its own requests, so this allowlist is the guard.
5. Send with `web-push`'s `sendNotification`, with `urgency: 'high'` for down alerts. A 404 or 410 means the subscription is gone: disable the channel.
6. On iPhones, web push works for web apps added to the Home Screen, on recent iOS versions. Say so in the UI.

**Code style notes**

- New monitor types plug into the same pipeline: a `runCheck` per type returning the same `CheckOutcome`.
- Every new outbound request goes through the probe, except push (allowlisted endpoints, documented exception).
- New failure reasons and alert kinds are added to the shared lists, the database `CHECK`s and the message renderer together.

**Tests you must write**

- `heartbeats.int.test.ts`: a ping moves the deadline; no ping → incident and alert; the next ping recovers; `/fail` opens an incident at once; `/start` then success records the duration; a cron schedule computes the right deadline in `Asia/Kolkata`; unknown tokens → 404; the 61st ping in a minute → 429.
- `tcp.int.test.ts`: an open port succeeds with a connect time; a closed one gives `refused`; a private target is blocked; the per-user and per-host limits apply.
- `assertions.test.ts` (unit): each header operator; a JSON Schema pass and a failure listing paths; an invalid schema rejected at save; the pattern `(a+)+$` against 50,000 `a`s followed by `b` finishes in well under 100 ms with RE2.
- `security-grade.int.test.ts`: mock target header profiles produce the expected grades and findings.
- `rdap.int.test.ts` (mock bootstrap and RDAP server): expiry parsed; unsupported TLD; 429 backoff; thresholds alert once.
- `push.int.test.ts`: non-allowlisted endpoints rejected; a 410 from the push service disables the channel.

**Try it yourself**

```bash
curl -fsS localhost:5173/hb/<token>              # watch the monitor go UP
# wait past the period plus grace without pinging: an incident opens and alerts
curl -fsS --data-raw 'disk full' localhost:5173/hb/<token>/fail
```

**Definition of done**

- [ ] Each new type flows through the same state machine, incidents and alerts, with tests.
- [ ] No new code path makes outbound requests outside the probe, except the documented push exception.
- [ ] Decision record `0015-heartbeats-as-deadlines.md`.

**Beware**

- **Heartbeat tokens in logs:** they are credentials. Redact `/hb/*` paths in access logs.
- **Port checks as a scanning tool:** limit ports per host and per user.
- **User regexes on JavaScript's engine** can hang the worker for minutes (catastrophic backtracking). Always RE2.
- **Trusting push endpoints** from the browser: allowlist the push services.
- **RDAP isn't everywhere:** show "unknown" rather than guessing, and don't promise domain expiry for every TLD.

**Interview questions**

- How do you monitor something that has no URL, like a nightly cron job?
- How do you safely run user-supplied regular expressions and schemas?
- How does web push work end to end?

---

### M14: Load Testing and Benchmarks

**Goal:** measured numbers for engine capacity (checks per second at an acceptable schedule lag), dashboard latency, and database growth on production-sized hardware; the bottleneck identified; at least one optimisation with before and after results; the free plan's limits set from data, all recorded in `docs/benchmarks.md`.

**Why it matters:** "it scales" means nothing; "one 2-vCPU server runs [X] checks per second with p95 schedule lag under [Y] seconds, and the database's write rate is the limit" means a lot, to interviewers and to your hosting bill.

**Concepts used:** 2, 20, 25, 30, 40.

**Build checklist**

- [ ] `tools/seed`: create users and monitors directly in the database; generate check history.
- [ ] A load-test environment the same size as production, with the mock target on a different machine or at least a separate container with its own CPU limit.
- [ ] Engine experiments E1 to E5 recorded.
- [ ] `load-tests/dashboard.js` (k6) and API results recorded.
- [ ] One optimisation with before and after numbers.
- [ ] Free plan limits updated from the results.

**How to build it**

1. **Seed:** `pnpm --filter @watchdog/seed run monitors --users 100 --per-user 50 --interval 30 --target "http://mock-target:4000/latency?median=200&p99=1500"`. Use a load-test plan with a 30-second minimum so a few thousand monitors produce real load. For API tests, generate history with SQL (`generate_series` over 30 days per monitor), then run the rollup jobs.

2. **Engine experiments.** Change one thing per run, let it warm up for five minutes, then measure for fifteen. Record checks per second achieved versus due, schedule lag p50 and p95, worker CPU, memory and event-loop delay p99, database CPU and connections, stale results and errors.

    | ID | Experiment | What it shows |
    |---|---|---|
    | E1 | Baseline: 5,000 monitors at 30 s (about 167 checks/s due) | Whether one worker keeps up |
    | E2 | `ENGINE_CONCURRENCY` at 50, 100, 200, 400 with slow targets | Where more concurrency stops helping |
    | E3 | `dns.lookup` with the default thread pool versus the c-ares resolver | How the thread pool inflates DNS times under load |
    | E4 | Stop the worker for 5 minutes, then start it | Backlog drain time and the effect of catch-up jitter |
    | E5 | Ramp the monitor count until p95 lag passes 5 s | The capacity ceiling |

3. **Dashboard load** with k6 (sign in once in `setup`, reuse the session cookie):

    ```js
    // load-tests/dashboard.js
    import http from 'k6/http';
    import { check } from 'k6';

    const BASE = __ENV.BASE_URL || 'http://localhost:5173';

    export const options = {
      scenarios: {
        dashboard: {
          executor: 'constant-arrival-rate',   // open model: avoids hiding slow responses
          rate: Number(__ENV.RATE || 50),
          timeUnit: '1s',
          duration: __ENV.DURATION || '3m',
          preAllocatedVUs: 50,
          maxVUs: 300,
        },
      },
      thresholds: {
        'http_req_duration{name:monitors}': ['p(95)<200'],
        'http_req_duration{name:stats30d}': ['p(95)<300'],
        http_req_failed: ['rate<0.01'],
      },
    };

    export function setup() {
      const res = http.post(`${BASE}/api/auth/sign-in/email`,
        JSON.stringify({ email: __ENV.EMAIL, password: __ENV.PASSWORD }),
        { headers: { 'Content-Type': 'application/json', Origin: BASE } });
      const name = Object.keys(res.cookies).find((n) => n.endsWith('session_token'));
      return { cookie: `${name}=${res.cookies[name][0].value}`, monitorId: __ENV.MONITOR_ID };
    }

    export default function (data) {
      const params = (name) => ({ headers: { Cookie: data.cookie }, tags: { name } });
      check(http.get(`${BASE}/api/v1/monitors`, params('monitors')), { ok: (r) => r.status === 200 });
      check(http.get(`${BASE}/api/v1/monitors/${data.monitorId}/stats?range=30d`, params('stats30d')), { ok: (r) => r.status === 200 });
    }
    ```

4. **One optimisation.** The most likely bottleneck is the database write per check (a transaction with an insert and an update). Try **batching results that don't change state**: collect them for up to 200 ms or 50 results, then write all check rows in one multi-row insert and update the monitors with one `UPDATE ... FROM (VALUES ...)`, in one transaction. Results that change state keep their own transaction, so the alert guarantees don't change. Measure database CPU and maximum throughput before and after. Record why you would **not** turn off `synchronous_commit` for these transactions: they carry alert rows, and a database crash could lose them.

5. **Capacity maths and limits.** From E5 and the storage per check (section 10.14), work out how many users at what limits one server supports, keep a 50% margin, and update the free plan's row.

**Code style notes**

- Benchmark entries record date, commit, machine, configuration and the exact command (template in section 22). A number without its context is useless.
- Load-test scripts are code: committed, parameterised by environment variables, reviewed.

**Tests you must write:** the k6 thresholds are the tests. Keep a small smoke version (`RATE=5`, `DURATION=30s`) to run before demos.

**Try it yourself**

```bash
pnpm --filter @watchdog/seed run monitors --users 20 --per-user 50 --interval 30
docker compose --profile observability up -d     # watch lag and CPU in Grafana while it runs
k6 run -e EMAIL=load@example.in -e PASSWORD=... -e MONITOR_ID=... load-tests/dashboard.js
```

**Definition of done**

- [ ] `docs/benchmarks.md` has E1 to E5, the API results and the optimisation, with numbers.
- [ ] You can name the bottleneck and show the graph that proves it.
- [ ] The free plan's limits are justified by the numbers.

**Beware**

- **Never point a load test at real sites.** Only the mock target.
- **The mock target sharing the worker's CPU** makes the worker look slower than it is.
- **Closed-model tests** (each virtual user waits for its response) hide slowness. Use arrival-rate executors.
- **Averages:** report p50, p95 and p99.
- **Several changes in one run:** you can't tell which mattered.

**Interview questions**

- What's your system's capacity, and what limits it?
- How did you find the bottleneck, and what did you change?
- Why did you keep (or drop) each optimisation?

---

### M15: Chaos Testing

**Goal:** recorded experiments showing that Watchdog keeps its promises while things break: worker crashes, database outages and slowness, its own network failing, alert providers failing, hostile targets, deploys mid-load. Each experiment has a written hypothesis, and an automatic verifier compares what Watchdog reported with what really happened.

**Why it matters:** a monitoring product is judged on its worst day. Proving "no lost alerts, no duplicate alerts, no false alarms during our own outage" is rare in portfolios and convincing in interviews.

**Concepts used:** 28, 31, 40.

**Build checklist**

- [ ] Compose profile `chaos`: Toxiproxy between the worker and PostgreSQL; the mock target on its own network so the worker's "internet" can be cut.
- [ ] `chaos/outages.ts`: scripts site outages on the mock target and records the **truth** (which site was down when).
- [ ] `chaos/verify.ts`: compares truth with incidents and deliveries, runs the doctor, prints a report.
- [ ] `chaos/experiment.sh`: inject, wait, heal (always), verify.
- [ ] Experiments C1 to C10 recorded in `docs/chaos-report.md`.

**How to build it**

1. **The steady state** checked after every experiment:
    1. The doctor passes.
    2. Every scripted outage longer than the worst-case detection time produced exactly one incident whose start is within one interval of the truth.
    3. Every incident matches a scripted outage: no false alarms.
    4. Each incident has exactly one `down` and one `recovered` delivery per channel in the fake inboxes (C2 is the documented exception).
    5. The outbox drains to zero within five minutes of healing.

2. **The verifier** reads the truth file, the `incidents` and `alert_deliveries` tables and the fake providers' inboxes, and prints counts of matched outages, missed outages, false alarms and duplicate messages, plus the detection delay distribution.

3. **Toxiproxy** sits between the worker and PostgreSQL, the same way as in a database chaos setup: a proxy listening on `toxiproxy:15432` with `postgres:5432` upstream, and the worker's `DATABASE_URL` pointing at the proxy. Add latency with a toxic; cut the connection by disabling the proxy.

4. **Experiments:**

    | ID | Fault | How | Hypothesis |
    |---|---|---|---|
    | C1 | Worker crash mid-checks | `docker kill --signal=SIGKILL` the worker, start it after 30 s | Claimed monitors return after the lease; no state change is applied twice; no duplicate alerts |
    | C2 | Worker crash mid-send | Kill it while the notifier sends a burst | At most the in-flight sends are repeated; every delivery ends `sent`; webhook receivers can drop repeats by delivery ID |
    | C3 | Database down 60 s | `docker stop` PostgreSQL, then start | Worker and API back off without crash-looping; `/api/ready` returns 503; nothing is lost; overdue checks spread over a minute after recovery |
    | C4 | Database slow | 500 ms latency toxic on the worker's connection for 5 minutes | Schedule lag rises; stale results may appear; no double-processing; no false alarms |
    | C5 | Watchdog's own internet down | Disconnect the worker from the mock target's network for 3 minutes | Canaries fail; the health gate stops network failures counting; **zero incidents**; the owner is told |
    | C6 | Alert provider down | Fake Telegram returns 500 for 10 minutes | Retries with backoff; other channels unaffected; messages arrive after recovery within the attempt budget |
    | C7 | Alert provider rate-limits | Fake Discord returns 429 with `retry_after` | Retry timing honours it; nothing is dropped |
    | C8 | Hostile targets | 100 monitors on `/trickle`, `/gzip-bomb` and `/big/100` | Worker memory stays flat; deadlines hold; other monitors' lag is unaffected |
    | C9 | Flapping target | `/flaky?every=2` | Thresholds absorb the flapping: no alert storm |
    | C10 | Deploy under load | Replace the worker container while checks run | In-flight checks finish (`SIGTERM`, grace period); nothing lost |

5. **The experiment script** always heals, even if something fails halfway:

    ```bash
    #!/usr/bin/env bash
    # usage: chaos/experiment.sh c5-own-network-down
    set -euo pipefail
    source "$(dirname "$0")/lib.sh"          # inject, heal, wait_for_outbox_drain helpers

    NAME="$1"
    trap 'heal "$NAME"' EXIT

    pnpm --filter chaos run outages --duration 15m --out "chaos/results/$NAME-truth.json" &
    OUTAGES=$!

    sleep 180          # steady state first
    inject "$NAME"
    sleep 180          # let the fault run
    heal "$NAME"

    wait "$OUTAGES"
    wait_for_outbox_drain
    pnpm --filter chaos run verify --truth "chaos/results/$NAME-truth.json" | tee "chaos/results/$NAME-report.txt"
    ```

6. **Expect to find something.** Typical first findings: the worker crash-loops when the database is unreachable at startup (fix: retry the first connection with backoff); everything due during an outage fires in the same second after recovery (fix: catch-up jitter, from M5); a provider outage longer than the attempt budget turns deliveries `failed` (decide: more attempts, or a "delivery failed" banner, and record why). Fixing a finding with before-and-after evidence is the point of this milestone.

**Code style notes**

- One fault per experiment, written hypothesis first.
- Results files and the report are committed, so the evidence is public.

**Tests you must write:** the ten experiments, plus an in-CI version of C1 and C5 using Testcontainers (kill the engine function mid-batch; flip the health gate) so regressions are caught on every push.

**Try it yourself**

```bash
docker compose --profile full --profile chaos up -d --build
chaos/experiment.sh c5-own-network-down
cat chaos/results/c5-own-network-down-report.txt
```

**Definition of done**

- [ ] All ten experiments recorded with hypothesis, observations, the verifier's report and conclusions.
- [ ] Zero missed outages and zero false alarms across C1 and C3 to C10; C2's duplicates counted and explained.
- [ ] At least one finding fixed, with evidence.

**Beware**

- **No hypothesis, no experiment:** otherwise you'll explain away whatever happens.
- **"It stayed up" isn't "it stayed right":** the verifier and the doctor are the verdict.
- **Leftover faults** poison the next run: the `trap` makes healing unconditional.
- **Never run chaos against shared or production systems.**

**Interview questions**

- How did you prove you never lose or duplicate an alert?
- What happens if your monitoring server loses its own internet connection?
- What did chaos testing find, and how did you fix it?

---

## 16. Beware: Common Pitfalls

Read the group for your current milestone before starting it. Each row: the trap, why it hurts, what to do instead.

### 16.1 The probe and networking

| Trap | Why it hurts | Do this instead |
|---|---|---|
| Reusing connections between checks | Phases read zero; totals jump around | `agent: false` and `Connection: close` |
| `dns.lookup` under heavy concurrency | It queues on libuv's 4-thread pool, inflating DNS times | `dns.promises.Resolver` (c-ares) |
| An idle timeout only | A server sending one byte every few seconds never times out | One total deadline across all hops |
| Following redirects automatically | Hops escape the SSRF check and the timing | Follow by hand, validate every hop |
| Counting compressed bytes | A gzip bomb expands 1,000 times in memory | Count bytes after decompression and stop at the cap |
| Assuming UTF-8 | Keyword checks fail on other encodings | Read the charset from `Content-Type`, fall back to UTF-8 |
| `rejectUnauthorized: false` | Secrets go to anyone in the middle | Always verify; report certificate errors as failures |
| Keeping `Authorization` across hosts on redirect | Leaks users' API keys to a third party | Strip credentials when the origin changes |
| Treating HTTP 500 the same as no answer during your own outage | Hides the difference the health gate relies on | Only network-level reasons are gated |
| Measuring on an overloaded worker | Every timing is inflated | Watch event-loop delay; size concurrency from load tests |

### 16.2 SSRF and security

| Trap | Why it hurts | Do this instead |
|---|---|---|
| Checking the hostname string | Names can point anywhere, including `127.0.0.1` | Resolve, then check every address |
| Resolving twice (check, then connect) | DNS rebinding returns a different answer the second time | Connect to the address you checked (custom `lookup`) |
| Forgetting IP-literal URLs | Node skips `lookup` for them | Check them explicitly before connecting |
| An incomplete blocklist | CGNAT, NAT64, 6to4 and others reach internal hosts | The full list in M1; IPv6 only from `2000::/3` |
| Regex parsing of URLs | Decimal, hex and short IPv4 forms slip past | Use the WHATWG `URL` parser and check `hostname` |
| The API fetching URLs "just for Test now" | A second, less-guarded path | Only the worker fetches; test runs go through it |
| User regexes on JavaScript's engine | Catastrophic backtracking hangs the worker | RE2 |
| JSON path libraries that evaluate expressions | Remote code execution | The own-keys dot-path resolver |
| Secrets in logs, responses or the bundle | Credential leaks | Encrypt at rest, mask in DTOs, redact logs |
| Reusing a GCM IV | Breaks AES-GCM's guarantees | A random 12-byte IV per encryption |
| Missing ownership checks (IDOR) | Users read and edit each other's monitors | Every query filters by user ID; 404 otherwise |
| No per-target cap | The product becomes a tool to flood one site | Cap checks per minute per host across all users |
| Public pages leaking internals | Attackers learn URLs, IPs and errors | Separate public DTOs with only chosen fields |
| Unescaped text in SVG badges or messages | Script injection, mass mentions | Escape for each output format |

### 16.3 Scheduling and the engine

| Trap | Why it hurts | Do this instead |
|---|---|---|
| Holding a transaction during a probe | Pool exhaustion, lock waits | Probe first, then a short transaction |
| `next_check_at = now() + interval` | The schedule drifts later every check | Anchor to the due time |
| No catch-up jitter | Everything overdue fires in one second after an outage | Spread overdue checks over up to a minute |
| A lease shorter than the longest check plus queueing | Re-claims and wasted, discarded results | Lease longer than the deadline plus host-queue wait; watch stale results |
| Applying results without checking `claim_id` | Edited monitors judged by old configuration; double application | `WHERE claim_id = ours`, discard otherwise |
| One unhandled error killing the loop | All monitoring stops | Catch per item, log, continue |
| No graceful shutdown | Every deploy loses in-flight checks | Stop claiming, finish in-flight, then exit; grace period in Compose |

### 16.4 State, incidents and alerts

| Trap | Why it hurts | Do this instead |
|---|---|---|
| Alerting on single failures | Floods of false alarms | Thresholds, quick retries, hysteresis |
| Incident start at confirmation | Undercounts every outage | Start at the first failed check |
| Alerting on every failed check while down | Spam | Alert on transitions; reminders on a timer |
| Sending alerts outside the transaction | Lost alerts or alerts for rolled-back changes | Outbox rows in the same transaction |
| NOTIFY as the source of truth | A disconnected listener misses it | NOTIFY only wakes; rows are the truth |
| No health gate | Your outage becomes everyone's alert | Canaries; gate network-level failures |
| "Recovered" without "down" | Confusing messages after maintenance | Recover only what was announced |
| Retrying permanent provider errors | Bans and wasted attempts | 4xx (except 408, 429) are final |
| Ignoring `Retry-After` | Harsher rate limits | Wait at least that long |
| Silent channel failures | Users think they are protected | Broken-channel status, banner and email |
| State-changing GET links in alerts | Email scanners click them | A page with a button that POSTs |

### 16.5 PostgreSQL and data

| Trap | Why it hurts | Do this instead |
|---|---|---|
| Count-then-insert for quotas | Parallel requests exceed limits | Lock the profile row in the transaction |
| A huge `DELETE` for retention | Long locks, bloat | Drop partitions; batch other deletes |
| Dropping raw data before rollup | Lost history | Watermark check before dropping |
| No future partitions | Inserts fail at midnight UTC | Create a week ahead; doctor alerts below three days |
| `day::timestamptz` in partition bounds | Boundaries follow the session's time zone | `day::timestamp AT TIME ZONE 'UTC'` |
| Averaging percentiles | Wrong numbers | Sum histograms |
| Uptime from check counts | Wrong both ways | Time-based, from incidents |
| BIGINT as strings | `"5" + 1 === "51"` | Set the `int8` type parser |
| Unquoted `user` | Means the database role | `"user"` |
| Editing applied migrations | Environments diverge | New migration files only |
| `CREATE INDEX CONCURRENTLY` in a migration | Fails inside the migration transaction | Plain `CREATE INDEX` while small; plan big ones separately |
| A redundant index copying the primary key | Slower writes for nothing | The primary key already serves "latest checks" |

### 16.6 Time and time zones

| Trap | Why it hurts | Do this instead |
|---|---|---|
| `Date.now()` for durations | Clock corrections give negative or wrong durations | `performance.now()` |
| Storing local times | Ambiguous, wrong across zones | `TIMESTAMPTZ` in UTC |
| `date_trunc` without a zone | Buckets follow the session's zone | `date_trunc('hour', ts, 'UTC')` and a UTC session |
| Assuming whole-hour offsets | IST is UTC+5:30; hourly buckets don't align with IST hours | Per-viewer daily stats from incidents; label UTC charts |
| Times without a zone in the UI or alerts | Misread incident times | Always show the zone ("10:05 IST") |
| Cron schedules evaluated in UTC by accident | Heartbeat deadlines off by hours | Store and use the user's cron time zone |

### 16.7 Express and the API

| Trap | Why it hurts | Do this instead |
|---|---|---|
| `app.get('/x/*')` in Express 5 | Startup error from the new path syntax | Named wildcards: `/*splat` |
| Reading `req.body` without a parser | It's `undefined` in Express 5 | `express.json()` with a size limit |
| Better Auth mounted after `express.json()` | Its requests hang or fail | Mount it first |
| `trust proxy: true` | Clients spoof their IP, bypassing rate limits | Trust exactly one proxy |
| Hand-built error responses | Inconsistent shapes, leaked stack traces | Throw `AppError`; one handler |
| Business logic in route files | Untestable, duplicated | Thin routes, services in `core` |
| Compressing SSE responses | Events are buffered and arrive late | No compression on `/api/v1/events` |

### 16.8 Auth and sessions

| Trap | Why it hurts | Do this instead |
|---|---|---|
| No CSRF protection on cookie auth | Other sites act as your users | `SameSite=Lax` plus an Origin check |
| Awaiting emails inside auth callbacks | Response timing reveals registered emails | Send without awaiting; log failures |
| Disabling users without ending sessions | They stay signed in | Delete their sessions in the same transaction |
| Trusting IDs from the request body | Users act as others | Identity only from the session |
| Secure cookies over plain HTTP | Browsers drop them | Vite proxy locally, HTTPS elsewhere |

### 16.9 React and the frontend

| Trap | Why it hurts | Do this instead |
|---|---|---|
| Fetching in `useEffect` | Races, no caching, duplicate requests | TanStack Query |
| Not refetching after SSE reconnects | Stale status after sleep or network loss | Invalidate on reconnect; slow background refetch |
| Colour-only status | Inaccessible | Icon plus text plus contrast |
| Rendering stored secrets in forms | Secrets reach the browser | Write-only fields with masks |
| Secrets in `VITE_` variables | Public in the bundle | Server-side only |
| Pre-rendering signed-in pages | Wrong HTML baked in | Pre-render public pages only |
| Ignoring empty and error states | Broken-looking pages for new users | Design loading, empty and error for every view |

### 16.10 Email and alert providers

| Trap | Why it hurts | Do this instead |
|---|---|---|
| No SPF, DKIM, DMARC | Alerts land in spam | Set them up before launch and test |
| Account and alert emails on one stream | One complaint hurts both | Separate sending subdomains |
| Two Telegram pollers | `409 Conflict` | One leader with an advisory lock |
| Unofficial WhatsApp libraries | Banned numbers, broken flows | Official Business Platform only (section 20) |
| Trusting push endpoints from the browser | SSRF through push | Allowlist push services |

### 16.11 Operations and deployment

| Trap | Why it hurts | Do this instead |
|---|---|---|
| Migrations on app start | Races, crash loops | A deliberate deploy step |
| Published database port | Found by scanners within hours | No published port; SSH tunnel |
| Lost encryption keys | Stored secrets are unrecoverable | Back up keys separately |
| Untested backups | Discovered broken when needed | Monthly restore drill |
| Monitoring only from inside | A dead server can't report itself | Dead man's switch and external checks |
| High-cardinality metric labels | Prometheus memory explodes | Small fixed label sets |
| `latest` image tags | Unknown versions in production | Tag by commit |
| `ALLOW_PRIVATE_TARGETS` leaking into production | SSRF protection off | Startup refuses it in production |

### 16.12 Testing, load and chaos

| Trap | Why it hurts | Do this instead |
|---|---|---|
| Mocking `http.request` for probe tests | Real socket behaviour untested | The mock target |
| Mocking the database | Constraints, locks and SQL untested | Testcontainers with template databases |
| `sleep` in tests | Flaky and slow | Fake timers, polling with timeouts, `runOnce()` helpers |
| Load-testing real sites | Harm and possible legal trouble | The mock target only |
| Closed-model load | Hides slow responses | Arrival-rate executors |
| Chaos without a verifier | "Up" mistaken for "correct" | Truth file, verifier, doctor |
| Leftover faults | Poisoned later runs | `trap` to always heal |

### 16.13 The project itself

| Trap | Why it hurts | Do this instead |
|---|---|---|
| Building every feature before launching | Never ships | Launch after M12 with a small, solid core |
| Adding Redis, queues or microservices early | Complexity without need | Section 20's triggers |
| Promising features you can't measure from outside | Broken trust | Section 21; say what isn't possible |
| Invented numbers in your README or resume | One question exposes them | Only measured numbers with their setup |
| Copying code you can't explain | Interviews dig until you can't answer | Rewrite it yourself; write the decision record |

---

## 17. When You Are Stuck

1. **Read the whole error,** especially the last `cause` or `Caused by`.
2. **Reproduce it in a test** with the mock target. A failing test tells you when you're done.
3. **Shrink it:** remove everything not needed to trigger the problem.
4. **Look at the data directly:**

    ```sql
    -- What is running, and who blocks whom
    SELECT pid, state, wait_event_type, now() - xact_start AS tx_age, left(query, 80) AS query
    FROM pg_stat_activity WHERE datname = current_database() ORDER BY xact_start;

    SELECT blocked.pid AS blocked, blocking.pid AS blocking, left(blocked.query, 80) AS query
    FROM pg_stat_activity blocked
    JOIN pg_stat_activity blocking ON blocking.pid = ANY (pg_blocking_pids(blocked.pid));

    -- Monitors that should have been checked by now
    SELECT id, name, next_check_at, claim_id FROM monitors
    WHERE NOT is_paused AND suspended_reason IS NULL AND next_check_at < now() - interval '5 minutes';

    -- Outbox backlog
    SELECT status, count(*), min(created_at) FROM alert_deliveries
    WHERE status IN ('pending', 'sending') GROUP BY status;

    -- Partitions that exist
    SELECT inhrelid::regclass FROM pg_inherits WHERE inhparent = 'checks'::regclass ORDER BY 1;
    ```

5. **Turn on debug logs** for one component (`LOG_LEVEL=debug`) and follow the `requestId` or `monitorId`.
6. **Match the message:**

| Message | What it means | What to do |
|---|---|---|
| `TypeError: Missing parameter name` at startup | An Express 5 route uses `*` without a name | `/*splat` |
| Better Auth requests hang or return 400 | `express.json()` ran first | Mount Better Auth before body parsers |
| `relation "user" does not exist` or wrong results from `user` | Unquoted `user` | `"user"` |
| 403 `BAD_ORIGIN` from curl | No `Origin` header on a state-changing request | Add `-H 'Origin: <APP_URL>'` |
| `no partition of relation "checks" found for row` | Missing daily partition | Run the partitions job; check why it didn't run |
| `duplicate key value violates unique constraint "incidents_one_open_per_monitor_uq"` | A logic bug tried to open a second incident | The safety net worked; find the path that skipped `current_incident_id` |
| `canceling statement due to statement timeout` in a job | Job longer than the default timeout | `SET LOCAL statement_timeout` inside that job |
| `could not serialize access` or deadlock errors | Transactions touching rows in different orders | Lock in a consistent order; keep transactions short |
| `UNABLE_TO_VERIFY_LEAF_SIGNATURE` for a site that opens in a browser | The site doesn't send its intermediate certificate (browsers often cope) | It's a real configuration error; explain it in the failure message |
| `ERR_TLS_CERT_ALTNAME_INVALID` | Certificate is for a different hostname | Check the URL (`www.` or not) |
| `EAI_AGAIN` or `ETIMEOUT` inside Docker | DNS temporarily failing | Check the container's DNS; retries handle blips |
| `Dynamic require of "x" is not supported` | Bundled CommonJS calling `require` in ESM | The `createRequire` banner in `build.mjs` |
| `Cannot find package 'x'` in the container | A runtime dependency isn't in the app's `dependencies` | Add it to the app's `package.json` |
| `Ignored build scripts` from pnpm | Install scripts blocked by default | `pnpm approve-builds` for packages you trust |
| `Could not find a working container runtime strategy` | Docker isn't running for Testcontainers | Start Docker |
| SSE messages arrive late or in bursts | Something buffers or compresses the stream | Remove compression for the route; check proxies |
| Telegram `409 Conflict` | Two pollers, or a webhook set on the bot | One leader; `deleteWebhook` if you set one |
| Discord or Slack 404 | Webhook deleted by the user | Permanent failure; channel marked broken |

7. **Ask well:** what you expected, what happened, the full error, the smallest reproduction, what you tried.

---

## 18. Interview Prep

Short model answers in Watchdog's terms. Replace placeholders with your measured numbers.

**"Walk me through the project."** Watchdog is a multi-tenant website and API monitoring service in TypeScript: React, Express, Node and PostgreSQL. A worker claims due monitors from Postgres with `SKIP LOCKED` leases, checks them through an SSRF-hardened probe that times every phase, and runs the results through a hysteresis state machine. Confirmed outages open incidents and write alerts to an outbox in the same transaction; a notifier delivers them with retries. It's live, load-tested at [X] checks per second, and I ran ten chaos experiments with zero lost or duplicate alerts.

**"How do multiple workers share the schedule?"** Each monitor row has `next_check_at`. A worker claims due rows with `FOR UPDATE SKIP LOCKED`, pushes `next_check_at` forward as a lease and stamps a `claim_id`. If it dies, the lease expires and another worker picks the monitor up. Results are applied only if the `claim_id` still matches, so edits and re-claims make stale results harmless.

**"Why Postgres as the queue?"** At this scale (tens to hundreds of checks a second) the monitor row already is the queue entry; a separate queue would add an extra write per check and a system to operate. Claiming, recording and alerting share one transaction. I wrote down the triggers for moving to Redis or a broker.

**"How do you prevent SSRF?"** The API never fetches user URLs. The worker's probe parses URLs with the WHATWG parser, allows only http and https on a few ports, resolves names itself with c-ares, rejects the request if any address is non-public (IPv6 only from global unicast), connects to exactly the checked address, and repeats all of that on every redirect hop. IP-literal URLs are checked separately because Node skips the lookup for them.

**"How do you measure latency?"** Monotonic timestamps at socket events: lookup inside my own DNS function, `connect`, `secureConnect`, request `finish`, `response`, body end. A fresh connection every check, one total deadline across redirects, bodies capped after decompression.

**"How do you avoid false alarms?"** A failure triggers a quick retry; only N failures in a row mark it down, and M successes in a row mark it up. Alerts fire on transitions, not checks. A canary-based health gate stops our own network problems from counting against users' sites.

**"How do you guarantee one alert per outage?"** The status change, the incident and the alert rows commit in one transaction; unique indexes allow one open incident per monitor and one down and one recovered event per incident. Delivery is at-least-once with a delivery ID for receivers, and the doctor job checks these rules on production data.

**"How is uptime calculated?"** From incident time, not check counts: one minus downtime over observed time, where observed time excludes paused and maintenance periods. Incidents start at the first failed check, not when the alert fired.

**"How do you compute p95 over a year?"** Raw checks live 30 days in daily partitions. Hourly rollups store fixed-bucket latency histograms; histograms add up across hours and days, and I interpolate percentiles from the summed counts. Averaging hourly p95 values would be wrong.

**"How do live updates work?"** The engine's transaction issues `NOTIFY` (delivered only on commit), the API holds one `LISTEN` connection and fans events out over Server-Sent Events to that user's browsers, and the browser invalidates the affected queries. On reconnect it refetches, because notifications aren't stored.

**"What happens when your own server loses internet?"** Canary checks fail, the health gate stops network-level failures from counting, no incidents open, and the dead man's switch stops pinging an external service, which alerts me. I proved it in chaos experiment C5.

**"What did load testing show?"** [Your finding.] For example: the database write per check was the limit, and batching results that didn't change state raised capacity from [A] to [B] checks per second without touching the alert path.

**"What would you do next?"** Multi-region checks with quorum confirmation, a paid plan, and moving rate limits and live-event fan-out to shared storage once there's more than one API instance.

---

## 19. Resume Bullets

**One-line description:** Website and API monitoring SaaS (TypeScript, React, Express, Node.js, PostgreSQL) with an SSRF-hardened probe, a Postgres-backed scheduler, outbox-based alerting and live dashboards; deployed, load-tested and chaos-tested.

Pick the four or five strongest and fill in measured numbers:

- Built and launched a multi-tenant uptime and API monitoring service (PERN, TypeScript) serving [N] users and [N] monitors, with public status pages and live dashboards over Server-Sent Events.
- Designed a PostgreSQL-backed scheduler using `SKIP LOCKED` leases and claim IDs; sustained [X] checks/sec on a 2-vCPU server with p95 schedule lag of [Y] s and no duplicate or lost checks across worker crashes.
- Wrote an SSRF-hardened HTTP probe (own DNS resolution with address allowlists, per-hop redirect validation, decompression caps, total deadlines) backed by a [N]-case security test suite.
- Measured per-phase latency (DNS, connect, TLS, server, download) from socket events and computed p50/p95/p99 and Apdex from mergeable latency histograms over 30-day partitions and long-term rollups.
- Reduced false alarms with a hysteresis state machine, quick retries and a canary-based engine health gate; incident timings start at the first failure for accurate uptime and MTTR.
- Delivered alerts via a transactional outbox to email, Telegram, Discord, Slack and HMAC-signed webhooks with backoff, rate limits and broken-channel detection; p95 alert latency [Y] s.
- Ran [N] chaos experiments (worker kills, database outages, provider failures, loss of the server's own network) with an automated verifier: zero missed outages and zero false alarms.

Formula: **action verb + what you built + how you proved it**, with a number wherever you have one.

---

## 20. Later Phases and the Technology Adoption Plan

**Principle:** add a technology when a measured trigger says the product needs it, and write a decision record with the before and after numbers.

### 20.1 Technology adoption

| Technology | Role | Trigger to adopt | Note |
|---|---|---|---|
| Redis | Shared rate limits, SSE fan-out across API instances, short-lived caches | A second API instance, or stats queries still slow after rollups | An optimisation, never the source of truth: if Redis is down, checks and alerts continue |
| BullMQ | Job queue | Probably never for checks; maybe for heavy jobs (browser checks) | The monitor table already is the check queue |
| RabbitMQ or NATS | Per-channel alert queues | The notifier becomes its own service, or per-channel isolation and dead-letter handling are needed | Keep the outbox; a relay publishes committed rows |
| Kafka | Stream of check results | Several independent consumers at tens of millions of events a day | Not planned at this scale |
| TimescaleDB | Time-series storage | Rollup and retention jobs become the main database load | A PostgreSQL extension; migration path exists |
| Read replica | Dashboards and stats reads | Database CPU dominated by reads | Watch replication lag in stats |
| AWS (or similar) | Hosting | A need the VPS can't meet | The same images run on ECS or EC2 with RDS; on EC2 require IMDSv2 with a hop limit of 1 |

### 20.2 Product features

- **Multi-region confirmation:** small engines in two or three regions; each check records its `region`; DOWN requires failures from at least two regions. The biggest single cut in false alarms.
- **Paid plan and billing:** a Pro row in `plans`; Razorpay subscriptions for Indian customers (check Stripe's availability for your business); per-plan raw retention (keep the longest for everyone and batch-delete shorter plans' rows, or separate tables).
- **WhatsApp and SMS alerts:** paid only; WhatsApp through the official Business Platform (directly or a provider) with pre-approved templates and per-message costs; never unofficial libraries.
- **Mobile app:** the installable web app with push exists after M13; a React Native (Expo) app later with token-based auth, view, acknowledge, pause and resume.
- **Status pages:** email subscriptions (double opt-in, unsubscribe links), custom domains (Caddy on-demand TLS with an `ask` endpoint that only approves verified domains), incident updates written by the owner.
- **Teams:** organisations with roles; monitors owned by an organisation.
- **Public API:** hashed API keys with scopes, an OpenAPI document generated from the Zod schemas.
- **More checks:** multi-step API flows with variables; content change detection (normalise, optionally narrow with a CSS selector, hash, diff); DNS record monitoring; WebSocket and gRPC health checks; mail server checks; Core Web Vitals through the PageSpeed Insights API; browser checks with Playwright on a separate worker pool (paid, low frequency); malware and blocklist checks through Google Web Risk; anomaly alerts (compare with the median for the same hour of the week).
- **Real-user monitoring:** a small script site owners add, sending Core Web Vitals from visitors' browsers.

---

## 21. Out of Scope

**What can't be seen from outside:** CPU, memory and disk; server logs; database load; real visitor traffic and experience; services behind a firewall. These need an agent on the server, a script in the page, or a check engine running inside the customer's network ("private location"). Don't advertise them until one of those exists.

**What a large monitoring provider adds:**

| Area | Watchdog | A large provider |
|---|---|---|
| Locations | One region | Dozens, with quorum confirmation |
| Check types | HTTP, keyword, JSON, TCP, heartbeat, certificates, domains | Plus browsers, multi-step flows, DNS, ICMP, mail, gRPC |
| Alerting | Five channels, reminders | On-call schedules, escalation policies, phone calls, integrations with incident tools |
| Scale | One server, one database | Sharded schedulers, time-series databases, regional data |
| Reliability | One VPS with backups | Multi-region high availability, formal SLAs |
| Compliance | Privacy policy | Audits and certifications |

Mentioning this in interviews shows you know the gap between a portfolio product and an industrial one.

---

## 22. Templates

### 22.1 Decision record (`docs/decisions/NNNN-short-title.md`)

```markdown
# NNNN: Short title

- Date: YYYY-MM-DD
- Status: accepted | superseded by NNNN
- Milestone: M5

## Context
What problem are we solving? What constraints apply?

## Options considered
1. Option A: how it works, pros, cons.
2. Option B: ...

## Decision
What we chose, in one or two sentences.

## Evidence
Numbers, tests or experiments supporting the choice.

## Consequences
What gets easier, what gets harder, what to watch.
```

### 22.2 Benchmark entry (`docs/benchmarks.md`)

```markdown
## E1: Baseline engine capacity (YYYY-MM-DD, commit abc1234)

- Machine: provider, vCPU, RAM, disk. Mock target on: separate host / same host (CPU limit).
- Versions: Node, PostgreSQL. Config: ENGINE_CONCURRENCY, pool size, lease, host limit.
- Load: monitors, interval, mock latency profile, warm-up discarded.

| Due (/s) | Achieved (/s) | Lag p50 (s) | Lag p95 (s) | Worker CPU | Event-loop p99 (ms) | DB CPU | Stale results |
|---|---|---|---|---|---|---|---|
| | | | | | | | |

- Doctor after the run: PASS/FAIL
- Observations:
- Bottleneck:
- Next step:
```

### 22.3 Chaos experiment (`docs/chaos-report.md`)

```markdown
## C5: Watchdog's own internet down for 3 minutes (YYYY-MM-DD, commit abc1234)

- Hypothesis (written before running):
- Steady state: doctor passes; every scripted outage detected once; no false alarms.
- Method: exact commands and timings.
- Verifier report: outages matched / missed / false alarms / duplicate messages; detection delay p50, p95.
- Observations: errors, lag, outbox backlog, screenshots.
- Conclusion: confirmed / refuted.
- Follow-up actions:
```

### 22.4 Postmortem for Watchdog's own incidents (`docs/postmortems/YYYY-MM-DD-title.md`)

```markdown
# Title

- Impact: who was affected, how, for how long (checks delayed? alerts late or missing?).
- Timeline (with time zone): detection, actions, recovery.
- Root cause:
- What went well / what didn't:
- Action items (owner, due date):
```

### 22.5 README outline

```markdown
# Watchdog

One sentence on what it is. Live link. CI badge. Watchdog's own status page badge.

## Highlights
- [X] checks/sec with p95 schedule lag under [Y] s: link to benchmarks.
- SSRF-hardened probe with [N] security tests: link.
- Zero lost or duplicate alerts across [N] chaos experiments: link to report.

## Architecture
Diagram and a paragraph.

## Run it locally
Prerequisites, then a few commands.

## How it works
Scheduling, probe, state machine, outbox, stats: a paragraph each, linking decision records.

## Testing
Unit, integration, end-to-end, load, chaos.

## What's next
Short list from section 20.
```

---

## 23. References

**Node.js and TypeScript**
- Node.js docs: [http](https://nodejs.org/api/http.html), [net](https://nodejs.org/api/net.html) (including `BlockList`), [dns](https://nodejs.org/api/dns.html), [tls](https://nodejs.org/api/tls.html), [stream](https://nodejs.org/api/stream.html)
- Node.js release schedule: https://nodejs.org/en/about/previous-releases
- TypeScript handbook: https://www.typescriptlang.org/docs/

**Backend**
- Express 5 migration guide: https://expressjs.com/en/guide/migrating-5.html
- Better Auth: https://better-auth.com/docs (Express integration: https://better-auth.com/docs/integrations/express)
- Zod: https://zod.dev
- Kysely: https://kysely.dev and kysely-codegen: https://github.com/RobinBlomberg/kysely-codegen
- pino: https://getpino.io
- prom-client: https://github.com/siimon/prom-client
- croner: https://github.com/hexagon/croner

**PostgreSQL**
- Partitioning: https://www.postgresql.org/docs/current/ddl-partitioning.html
- `FOR UPDATE SKIP LOCKED`: https://www.postgresql.org/docs/current/sql-select.html#SQL-FOR-UPDATE-SHARE
- `NOTIFY`: https://www.postgresql.org/docs/current/sql-notify.html
- Advisory locks: https://www.postgresql.org/docs/current/explicit-locking.html#ADVISORY-LOCKS
- Aggregate functions (`percentile_cont`, `FILTER`): https://www.postgresql.org/docs/current/functions-aggregate.html

**Frontend**
- React: https://react.dev
- React Router pre-rendering and SPA mode: https://reactrouter.com/how-to/pre-rendering and https://reactrouter.com/how-to/spa
- TanStack Query: https://tanstack.com/query/latest
- Tailwind CSS: https://tailwindcss.com/docs
- Server-sent events (MDN): https://developer.mozilla.org/en-US/docs/Web/API/Server-sent_events
- Web Push (MDN): https://developer.mozilla.org/en-US/docs/Web/API/Push_API and `web-push`: https://github.com/web-push-libs/web-push

**Security**
- OWASP SSRF Prevention Cheat Sheet: https://cheatsheetseries.owasp.org/cheatsheets/Server_Side_Request_Forgery_Prevention_Cheat_Sheet.html
- IANA special-purpose address registries: https://www.iana.org/assignments/iana-ipv4-special-registry/ and https://www.iana.org/assignments/iana-ipv6-special-registry/
- OWASP Cross-Site Request Forgery Prevention Cheat Sheet: https://cheatsheetseries.owasp.org/cheatsheets/Cross-Site_Request_Forgery_Prevention_Cheat_Sheet.html
- RE2 for Node: https://github.com/uhop/node-re2 and Ajv: https://ajv.js.org

**Protocols and providers**
- HTTP semantics (RFC 9110): https://www.rfc-editor.org/rfc/rfc9110
- RDAP bootstrap (RFC 9224): https://www.rfc-editor.org/rfc/rfc9224 and IANA's DNS bootstrap file: https://data.iana.org/rdap/dns.json
- Telegram Bot API: https://core.telegram.org/bots/api
- Discord webhooks: https://discord.com/developers/docs/resources/webhook
- Slack incoming webhooks: https://api.slack.com/messaging/webhooks
- Email sender guidelines (Google): https://support.google.com/a/answer/81126

**Reliability and measurement**
- Google SRE book, service level objectives: https://sre.google/sre-book/service-level-objectives/
- Apdex: https://en.wikipedia.org/wiki/Apdex
- Principles of Chaos Engineering: https://principlesofchaos.org
- Martin Kleppmann, *Designing Data-Intensive Applications*: transactions, queues and stream processing.

**Testing and operations**
- Vitest: https://vitest.dev
- Testcontainers for Node.js: https://node.testcontainers.org
- Playwright: https://playwright.dev
- k6: https://grafana.com/docs/k6/latest/
- Toxiproxy: https://github.com/Shopify/toxiproxy
- Caddy: https://caddyserver.com/docs/
- Mailpit: https://mailpit.axllent.org
- Healthchecks.io docs (dead man's switch): https://healthchecks.io/docs/

---

*End of file. Start with M0.*
