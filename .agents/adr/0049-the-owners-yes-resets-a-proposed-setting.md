# The owner's WhatsApp yes resets a proposed setting

[ADR 0041](0041-a-sessions-proposed-setting-is-set-by-the-owners-yes.md) lets a session propose a guarded setting's new value, and keeps every reset refused.
So the undo ops-wa sent after a first set was a `reset` that no session could run, and it reached the owner as a line to type.
By [ADR 0015](0015-versions-the-old-one-stays-the-latest-is-used.md) this ADR stands beside 0041.

## What holds from 0041

Its lines on the question, the answer, quoting, new messages, the 10 minutes, one confirm at a time and the keys it refuses all hold for a reset as for a set, in the same `confirm.json`.
Three of its lines give way here: a guarded key's reset with `--propose` alone passes no-extensions-write, a masked key's reset names the Inbox `guard` card, and the undo is the one below.

## Decision

- **`playground settings reset <key> --propose` only asks.** It takes no value and no other option, and ops-wa resets the key at the login's scope on the owner's yes, as the owner's act.
- **The question names what the key goes back to, whole**: "reset <key> to its default, <value>? Reply yes or no". When core or a linked extension sets the key, it names that value and says another scope sets it.
- **The value shown is the value it goes back to.** ops-wa reads it again at the yes, and resets nothing when it has changed since the question.
- **A key with nothing to reset is refused before a question goes out**: one with no value at the login's scope, or one no piece defines, which has no default.
- **The undo of a guarded key asks again.** ops-wa's undo line after a set or a reset is the `--propose` form with no `--reason`, so a session runs it as printed and the owner's yes undoes the change. A masked key's undo keeps `--reason`, since no proposal takes a masked key.
- **no-extensions-write passes one new form**: `settings reset <key>` whose one option is `--propose`. A CLI from before the form stops at its missing `--reason`, so it writes nothing.

## Consequences

- Each undo of a guarded key takes one more yes from the owner, and no typed command.
- An ops-wa from before this form refuses the request, since it holds no value, and settles no waiting reset.
