# 0002: SSRF guard design

- Date: 2026-11-19
- Status: accepted
- Milestone: M1

## Context

Users give Watchdog any URL and the worker requests it every few minutes. Without a guard, a user can point
it at `http://169.254.169.254/` (cloud credentials), `http://10.0.0.5:5432` or a name that resolves to
`127.0.0.1`, and read the answer through check results. Hostile servers can also try to exhaust the worker
(gzip bombs, endless trickles) or capture users' secret headers.

## Options considered

1. **Validate the URL string only.** Simple, but names can resolve anywhere, and decimal, hex and short
   IPv4 forms (`http://2130706433/`) slip past string checks.
2. **Resolve, check, then let `http.request` resolve again.** Catches names, but the second lookup can
   return a different answer (DNS rebinding), so what we checked isn't what we connect to.
3. **Our own `lookup` passed to `http.request` (chosen).** We resolve with c-ares, refuse if _any_ address
   is not public, and hand Node exactly the checked addresses, so the socket connects to one of them.
4. **An egress proxy or network firewall in front of the worker.** Strong, and worth adding at deploy
   time, but it doesn't run in tests and can't explain to users why their URL was refused.

## Decision

Three layers, all in code the API and worker share: `parseTarget` checks the WHATWG-parsed URL (scheme,
credentials, port, `localhost` and internal suffixes, and IP literals explicitly, because Node never
calls `lookup` for them); `createSafeLookup` checks every resolved address, including `all: true` for
Happy Eyeballs; redirects are followed by hand and every hop goes through both layers again, dropping
`Authorization` and `Cookie` when the origin changes.

**Blocked IPv4:** 0/8, 10/8, 100.64/10, 127/8, 169.254/16, 172.16/12, 192.0.0/24, 192.0.2/24,
192.88.99/24, 192.168/16, 198.18/15, 198.51.100/24, 203.0.113/24, 224/4, 240/4.

**IPv6 is an allowlist:** only global unicast `2000::/3`, minus `2001::/23` (Teredo, benchmarking,
ORCHID), `2001:db8::/32` and `3fff::/20` (documentation) and `2002::/16` (6to4). An allowlist rejects
loopback, unique-local, link-local, multicast, IPv4-mapped and NAT64 (`64:ff9b::/96`) without listing them,
and stays safe when new special ranges appear outside `2000::/3`. Real sites never need the rest.

Around it: one total deadline across all hops, a 1 MB body cap counted after decompression, a fresh
connection per check, and certificate verification that can never be switched off.

## Evidence

- `address.test.ts`: one address from every blocked range rejected; public IPv4 and IPv6 accepted.
- `target.test.ts`: `ftp:`, `file:`, credentials, port 22, `2130706433`, `0x7f.1`, `127.1`, octal,
  `[::1]`, `localhost.` and `.local` rejected.
- `ssrf.int.test.ts`: 18 URL forms of internal addresses refused with zero connections to the internal
  server; redirects to internal addresses blocked at the second hop; a resolver answering allowed-then-
  private never yields a connection to the private address, within one check or between redirect hops.
- `probe.int.test.ts`: gzip bomb stops at 1 MB with flat memory, `/hang` and `/trickle` time out within
  the deadline plus 300 ms, credentials are stripped across origins, bad certificates fail with `tls`.

## Consequences

- Easier: one function decides what is reachable; the API reuses `parseTarget` for early validation (M4).
- Harder: tests need a seam to reach loopback. `allowAddresses` lists exact addresses treated as public;
  only tests construct it, nothing reads it from the environment.
- Watch: DNS answers can't be pinned across checks, so each check re-resolves and re-checks. Add an
  egress firewall for the worker in M12 as defence in depth.
