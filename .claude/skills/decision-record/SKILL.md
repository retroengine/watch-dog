---
name: decision-record
description: Write a Watchdog architecture decision record in docs/decisions/ using the plan's template (section 22.1). Use when a milestone's Definition of done names a record, or when a non-obvious design choice was just made.
argument-hint: "[short-title]"
---

Write a decision record for: **$ARGUMENTS** (if empty, use the decision just discussed in the conversation).

1. Number: `ls docs/decisions/`, take the highest `NNNN` and add 1 (start at `0001`). If the current milestone's Definition of done names a specific file (e.g. `0006-postgres-claims-with-leases.md`), use that exact name.
2. Use this template, from `docs/PROJECT.md` §22.1:

```markdown
# NNNN: Short title

- Date: YYYY-MM-DD
- Status: accepted
- Milestone: M<N>

## Context
## Options considered
## Decision
## Evidence
## Consequences
```

3. Fill it from the plan's reasoning (§2, §9.6 and the milestone section) **and** from what was actually built in this repo. List at least two real options with honest pros and cons.
4. **Evidence must be real:** test names that prove it, measurements with their setup, or links to the plan's references. If something hasn't been measured yet, write `TBD: measure in M14` rather than a number.
5. Keep it under about 60 lines. Write it in the user's voice, since they'll defend it in interviews.
6. Show the user the file and ask whether it matches their reasoning.
