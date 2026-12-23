# The idle-compact trial ends

[ADR 0020](0020-an-idle-session-compacts-before-its-cache-expires.md) let an ops beat send `/compact` to an idle worker or runner of 200k+ tokens, on the owner's standing yes, as a trial. Its bar was a mean weighted cost of a return after a long idle of at most 108,207, 70% of the 154,581 measured before it.

The mean was 213,569 over 48 returns from 16 to 22 Nov, and 194,860 over 97 returns from 14 to 22 Dec (measured from token counts). The job reached few of the sessions it was for: of 160 that qualified, it compacted 26 in time. A caught return costs about 190,000 once its own compaction is counted (estimated), so better reach would not pass the bar.

## Decision

The beat, its bin and its script are removed. Text is typed into a session's pane only on the owner's own act again, and no ops job types a message or a command into one; ops-unstick's Escape is a key press alone.

## Consequences

- A long-idle session's next turn writes its history to the cache again, as it did before the trial.
- `deliver()` is `prompt()`'s one caller, which `tests/api/hono/src/lib/dashboard/herdr.test.ts` holds, so a job that imports either fails that test or `deliver.test.ts`.
