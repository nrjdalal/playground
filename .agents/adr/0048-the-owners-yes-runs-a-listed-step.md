# The owner's WhatsApp yes runs a listed step

[ADR 0041](0041-a-sessions-proposed-setting-is-set-by-the-owners-yes.md) lets a session propose a guarded setting, which ops-wa writes on the owner's yes.
No other guarded command had such a route, so `playground ext init` and `playground ext sync` still reached the owner as a line to type.
The owner asked that a session get them run instead.
By [ADR 0015](0015-versions-the-old-one-stays-the-latest-is-used.md) this ADR stands beside 0041.

## What holds from 0041

Its lines on the question, the answer, quoting, new messages, quiet hours, the 10 minutes and one confirm at a time all hold for a step as for a setting, in the same `confirm.json`.
Two of them gain a line here: the one that waits may be a step, and a run's result line is no other message to a plain yes.
Its lines on masked keys, guarded keys and the undo are a setting's alone.

## Decision

- **`playground owner-run <step> [--on <peer>]` only asks.** The CLI sends the step and the peer's name to ops-wa's socket, and writes and runs nothing. It takes no other option or argument.
- **The steps are a closed list, each a fixed argv** (`packages/scripts/src/ops-wa/owner-run.ts`). `ext-init` runs `playground ext init` here, or on the peer alone. `ext-sync` runs `playground ext sync <login>` here first, then on the peer. The login is the machine's own, and the peer is a name in `PLAYGROUND_PEERS`, never a host. ops-wa refuses any other step or peer before a question goes out, and reads both again before it runs.
- **Every step waits for the owner's yes to a question that names the command and each machine.** A go-ahead in chat names no command, so it proves nothing, and no role passes, the dispatcher's included.
- **No step makes a repository.** `ext-init` never passes `--yes`, and its dry run on that machine must find the private repository before the question goes out.
- **One yes is one run.** ops-wa clears the confirm before the run starts, so a second yes or a restart runs nothing again.
- **The run leaves the message queue.** A sync can take minutes, so the owner's messages go on while it works, for 15 minutes at most on each machine.
- **The owner gets one line with the result**: each machine's exit code and one line of its output. It says done only when the output shows the work, since `ext sync` exits 0 when a scope stays on its machine. A failure here stops before the peer.
- **The result line asks nothing.** It counts neither as another message to a plain yes nor as the dispatcher's answer to a message the owner sent meanwhile. A yes that quotes it settles nothing.
- **no-extensions-write is unchanged but for its words.** It refuses `ext init` and `ext sync` to every session, alone and over ssh, and names `playground owner-run` as the route.

## What stays out

- Logins and one-time codes.
- Secrets and masked settings, which the Inbox `secret` ask holds.
- `wa.owner` and `wa.device`, which name the channel that proves the owner.
- Free-form shell, any argument a session words itself, and a host `PLAYGROUND_PEERS` does not name.
- Deletes, `uninstall --purge` included, which the Inbox `delete` card holds.
- A guard list's change, since a WhatsApp line cannot show a long diff, so a yes there could not vouch for it.

A new step is a new row in the list, added on the first real need.

## Consequences

- A session may ask when nobody wants the step. One question waits at a time, and a no costs nothing.
- When ops-wa stops during a run, the owner gets no result line and nothing runs again by itself: a session asks once more.
- With ops-wa down or in quiet hours, `owner-run` is refused and the step waits.
