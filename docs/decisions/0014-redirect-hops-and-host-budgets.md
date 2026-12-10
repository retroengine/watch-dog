# 0014: Redirect hops spend their own per-host budget

- Date: 2026-12-09
- Status: accepted
- Milestone: M11

## Context

Each host gets at most 30 checks a minute from all Watchdog users together. Saving a monitor is refused past
that, and the engine's token bucket enforces it. But that budget was charged only to the host a monitor
_starts_ at. A redirect to another host is a real request to that host, and nobody paid for it. Anyone could
point many monitors on throwaway hosts (wildcard DNS makes thousands free) at one victim via a 302, and turn
Watchdog into a traffic amplifier. Charging the hop is easy. The hard part is what to do when the hop host
has no budget left. Refusing has two failure modes: monitors silently stop being checked, or false alarms
when a popular redirect target (an SSO login page) is busy.

## Options considered

1. **Charge hops to the same bucket as admitted checks, defer while it is empty.** Simple. But redirect
   traffic, which no admission check approved, can use up the budget that admitted monitors rely on. A
   deferred monitor also re-sends its first request every 2 s (the bucket's refill) and is never recorded,
   so the attacker can silence other users' monitors.
2. **Never defer: record a refused hop as a failure at once.** Never silent, but a briefly busy shared host
   would open incidents for monitors whose sites are fine.
3. **A separate redirect budget per host with a per-account share, a bounded deferral, then record a
   result that never counts toward going down (chosen).**

## Decision

- The probe asks `beforeNewHost(host)` before following a redirect to a host it hasn't contacted. This
  happens after `parseTarget` has validated the hop, so the hook can only refuse, never loosen the SSRF
  rules. The host is keyed like `target_host` (`hostOf`), so `a.test.` is `a.test`.
- The engine charges a **separate** redirect budget (`RedirectBudget`: 30 a minute per host, and at most
  half of that for any one account). Admitted checks keep their budget, a host receives at most about 60
  requests a minute from one worker however many monitors redirect to it, and one account can't drain a
  popular redirect target for everyone else.
- On refusal the check is deferred, with no result, by at least half its interval (never a spin). Once the
  monitor has gone **two intervals** without a result (`updated_at` moves with every recorded check), the
  refusal is recorded as `redirect_not_followed`, naming the host. That reason **never counts toward going
  down**: a site that answers with a redirect is up, and other accounts' traffic must not page its owner.
  The owner sees why the check was incomplete, never silence and never a false alarm. (My first version
  recorded `blocked_target`, which counts; the security re-review showed that turns other tenants'
  traffic into false DOWN alerts.)
- Admin-blocked hosts are refused on hops too (the worker reloads the list every minute) and recorded at
  once. "Test now" charges its own 5-a-minute bucket and answers with the refusal instead of deferring.
- The doctor's `overdue_monitors` also catches monitors with no result for 3 intervals plus 10 minutes,
  because deferrals keep moving `next_check_at` forward.

## Evidence

- `ssrf.int.test.ts`: "asks before following a redirect to a new host, and sends nothing there when refused",
  "can only refuse: a hop it allows to a name that resolves to an internal address is still blocked",
  "counts a host and the same host with a trailing dot as one host".
- `engine.int.test.ts`: "spends the redirect target's redirect budget, never the one its admitted monitors
  rely on", "postpones the check by at least half an interval, without a result or a request to the victim",
  "records the refusal after two intervals without a result, as a check that doesn't count as down",
  "refuses a redirect to an admin-blocked host and records that as the result at once".
- `redirect-budget.test.ts`: "keeps one account to half a host's redirect budget, so other accounts still
  get through". `network.test.ts`: "never counts a redirect Watchdog didn't follow for lack of budget".
- `run-check.test.ts` (`redirectRetryDelay`), `test-runner.int.test.ts` ("charges the redirect target's
  test-run budget…"), `doctor.int.test.ts` ("finds an active monitor that keeps being postponed…").
- How often refusals happen on real traffic: TBD: measure in M14.

## Consequences

- A monitor whose site redirects to a host that stays saturated (by attackers with several accounts, or
  sheer popularity) can't check the page behind the redirect; it records `redirect_not_followed` about
  every two intervals and never alerts. Outages of the site itself are still caught, because a down
  site doesn't answer with a redirect at all.
- Budgets are per worker process, like the existing bucket. Several engines multiply them; M14 must measure
  this before the engine is scaled out.
- A block reaches redirect hops up to a minute late. Monitors that start on the blocked host are suspended at
  once by the admin action.
