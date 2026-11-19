---
name: finish-milestone
description: Verify and wrap up a Watchdog milestone - run all checks, get independent security and completeness reviews, confirm the decision record, tick the Progress Tracker and prepare the merge.
argument-hint: "M<number>"
disable-model-invocation: true
---

Finish milestone **$ARGUMENTS**.

1. **Checks.** Run `pnpm lint`, `pnpm typecheck`, `pnpm test`. Fix failures before going on. If Docker isn't running, say so; don't treat skipped integration tests as passing.
2. **Repeat the flaky-prone suites.** For M1, M4, M7 and M13, run the SSRF suite 10 times in a row (`for i in $(seq 10); do pnpm vitest run --project integration ssrf || break; done`). For M5 to M7, run the engine and alerting integration tests 5 times. Any failure is a bug to fix now (§14.4).
3. **Independent reviews, in parallel:**
   - the `milestone-auditor` agent with the prompt "Audit $ARGUMENTS";
   - the `security-reviewer` agent on `git diff main...HEAD` (always for M1, M3, M4, M7, M10, M11, M13; for the others, when the diff touches probe, targets, crypto, auth, middleware, channels or public routes).
   Fix every `blocker` and `should-fix`. Show the user any finding you disagree with and why, rather than silently skipping it.
4. **Decision record.** Confirm the record named in this milestone's Definition of done exists in `docs/decisions/`. If not, run the `/decision-record` flow.
5. **Things only the user can confirm.** List the Definition of done items you can't verify from here (CI green on GitHub, long soak runs, real Telegram bot, deliverability checks) and ask the user to confirm them.
6. **Tick the tracker.** In `docs/PROJECT.md`, change `- [ ] $ARGUMENTS ` to `- [x] $ARGUMENTS ` in the Progress Tracker.
7. **Prepare the merge.** Propose a Conventional Commit summary and the merge commands, and ask before committing, pushing or merging.
8. **Interview prep.** End with the milestone's "Interview questions" and offer to quiz the user on them.
