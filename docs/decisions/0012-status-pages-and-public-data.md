# 0012: Status pages, badges and other public data

- Date: 2026-12-09
- Status: accepted
- Milestone: M10

## Context

M10 makes private data public for the first time: status pages and README badges built from monitors,
incidents and uptime. Monitors hold things attackers love (internal URLs, IP addresses in error messages,
response snapshots), and public endpoints get far more traffic than the owner's dashboard. Maintenance
windows change what uptime means, and that uptime is now shown to customers. So it has to be impossible
to leak by accident, cheap to serve, and impossible to make look better than it was.

## Options considered

1. **Reuse the owner DTOs and strip fields.** Pros: less code. Cons: every new owner field is public until
   someone remembers to strip it; a leak is one forgotten `delete`.
2. **Render status pages on the server (SSR).** Pros: HTML for crawlers. Cons: the web app is `ssr: false`;
   it would need a Node renderer just for this, while the data is the part worth protecting.
3. **A shared cache (Redis) in front of the public API.** Pros: survives restarts, works across API
   instances. Cons: a new service for one API instance; section 20 lists when that's worth it.
4. **Separate public DTOs, an in-memory cache per slug, the SPA page reading them.** (Chosen.)

## Decision

- `getPublicStatus` selects only the columns it needs and builds `PublicStatusDto` field by field:
  display names the owner typed, statuses, time-based uptime, day bars and times. No URL, error, reason,
  snapshot or ID. Unpublished and unknown slugs are the same 404.
- The API caches each slug for 30 s in memory (`createTtlCache`). Requests arriving during a load share it,
  failures are never cached, and the owner's edits drop the entry, so unpublishing works at once. The
  response says `Cache-Control: public, max-age=30`: one answer for everyone, keyed by slug only.
- Slugs are global, so a few (`watchdog`, `status`, `admin`, `support`…) are reserved for admins: the
  landing page shows our own page live, and nobody else may publish one that poses as it.
- Badges live behind a random 16-character `public_id`, never the UUID. Every piece of text is XML-escaped,
  and the SVG is served with `Content-Security-Policy: default-src 'none'` and `nosniff`.
- Maintenance windows can't start in the past (5 minutes of skew is clamped to now), an active window
  keeps its start, and an ended one can't change times. A window can never erase downtime already
  measured; deleting one only adds time back. Uptime everywhere excludes windows through one loader,
  `loadUptimeInputs`.

## Evidence

- `status-pages.int.test.ts` › "reveals nothing the owner did not choose": searches the JSON for the URL,
  `http`, the error text, the IP, the snapshot, the window's reason, the internal name and every ID.
- `status-pages.int.test.ts` › "serves a second request within 30 seconds from memory, without the
  database" (the row is changed behind the API's back) and "drops the cached copy when the owner changes
  the page"; `ttl-cache.test.ts` for shared loads, expiry and never caching failures.
- `status-pages.int.test.ts` › "keeps reserved addresses such as watchdog for admins" and "never shows
  another user's monitor, even if a row points at one" (both added after the security review).
- `badges.int.test.ts` › "escapes a monitor named <script>" and the headers test; `svg.test.ts`.
- `maintenance.int.test.ts` (worker): a DOWN inside a window sends no alert and leaves uptime at 1; a window
  on another monitor, or another user's window, doesn't apply. API `maintenance.int.test.ts`: past starts
  refused, started windows keep their start, ended ones can't move.
- Public page and badge latency under load: TBD: measure in M14.

## Consequences

- Each API instance has its own cache; with several instances a page can differ by up to 30 s between
  them. Fine until section 20's triggers for a shared cache.
- A monitor's status can be up to 30 s stale on a status page, and up to 5 minutes on a badge.
- With one window active, the page's headline says "maintenance" even if another component is down; the
  component still shows "down". That follows the plan's order; revisit if customers find it misleading.
- An outage that starts inside a window and outlasts it is never alerted (M6 rule: no "down" was sent).
  Its time after the window does count as downtime. Alerting at the window's end is a possible follow-up.
