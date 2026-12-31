# Yard leaves Playground

Playground's local side of Yard kept a token on this machine, a daily token swap, a poll, an outbound socket, a paired browser key, a list of bots that may read the dispatcher's log, and its own command, sidebar groups and Settings section. All of it served one way to reach Playground from elsewhere, and each part was one more path into this machine to guard. A bot now talks through one GitHub issue ([bot rooms](../../scripts/ops/README.md)), which needs none of it.

This replaces [ADR 0017](0017-a-write-from-yard-counts-only-when-the-paired-key-signs-it.md) and [ADR 0025](0025-a-bot-the-owner-allows-reads-the-dispatchers-log.md).

## Decision

- **This machine opens nothing toward Yard.** No socket, poll, token swap or relayed request runs on a local stack, so a write reaches the dashboard only from a browser on this machine or its tunnel.
- **What served only that goes with it.** `playground yard`, the yard skill, the Channels and Direct messages groups, Settings' Remote section, the `yard` secret store item, `yard.logReaders`, and the two routes only the relay read, `GET /api/v1/board` and `GET /api/v1/dashboard/dispatcher/log`.
- **The guard's words go with the code they named.** `yard.logReaders` leaves the guarded keys and `yard bot add` the words an accept looks for, in the one change that removes both, so no guard names a command that is gone and none is gone while its guard is.
- **What a person's setup still holds is left alone.** A `yard.logReaders` value, a `YARD_API_URL` or `YARD_WEB_URL` line, a saved sidebar order that names the two groups, an old Inbox card, a token in the secret store: each is ignored, or named when a person uses it, and none stops a start.
- **The hosted build and the `yard_` tables go in changes of their own.** Until then the hosted build compiles and serves its own pages, and its `/dashboard` answers the app's 404.

## Considered options

- **Keep the local side switched off.** Rejected: code that holds a token and answers a socket stays a path to guard, and each reader has to learn that it never runs.
- **Take everything out in one change.** Rejected: a removed table cannot come back, while the local side comes back with one revert, so each goes on its own.
