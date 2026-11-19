---
name: start-milestone
description: Start a Watchdog build milestone (M0 to M15) from docs/PROJECT.md - read its section and Beware tables, create the branch, set up the task list and agree a plan before coding.
argument-hint: "M<number>"
disable-model-invocation: true
---

Start milestone **$ARGUMENTS** of the Watchdog plan.

1. **Preconditions.** Run `git status` and `git branch --show-current`. If the tree is dirty or the previous milestone isn't ticked in the Progress Tracker at the top of `docs/PROJECT.md`, stop and tell the user.
2. **Read the milestone, not the whole file.** `grep -n '^### M' docs/PROJECT.md`, then read from `### $ARGUMENTS:` to the next `### M` heading.
3. **Read its traps.** Read the matching parts of §16:
   M0 → 16.13 · M1 → 16.1, 16.2 · M2 → 16.5, 16.7 · M3 → 16.7, 16.8 · M4 → 16.2, 16.5 · M5 → 16.3, 16.5 · M6 → 16.4 · M7 → 16.4, 16.10 · M8 → 16.5, 16.6 · M9 → 16.9 · M10 → 16.2, 16.9 · M11 → 16.11 · M12 → 16.11 · M13 → 16.2, 16.6 · M14 → 16.12 · M15 → 16.12.
   Also read the data-model subsection (§10.x) and endpoints (§11.2) this milestone introduces.
4. **Branch.** `git switch main` then `git checkout -b m<N>-<short-slug>` (e.g. `m5-engine`).
5. **Task list.** Create one task per Build checklist item, one per test under "Tests you must write", and one per Definition of done item. Order them so pure functions and their unit tests come first, then integration pieces, then wiring.
6. **Brief the user**, in under 20 lines:
   - the goal in one sentence;
   - the "Concepts used" numbers with their names from §6, and ask which ones they want explained before starting;
   - the three Beware items most likely to bite in this milestone;
   - the order you propose to build in.
7. **Wait for the user's go-ahead** before writing code.

While building: explain non-obvious code before writing it, cite the plan section it follows, and keep the task list current.
