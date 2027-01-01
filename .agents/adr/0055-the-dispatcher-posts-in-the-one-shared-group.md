# The dispatcher posts in the one shared group

ops-wa writes to the owner ([ADR 0023](0023-the-owners-whatsapp-chat-is-the-owners-words.md)) and the alert number ([ADR 0028](0028-a-second-whatsapp-number-gets-alerts-and-is-data.md)) alone, so the factory could not answer in a group the owner wants it to answer in.
By [ADR 0015](0015-versions-the-old-one-stays-the-latest-is-used.md) this ADR stands beside both and leaves them as written.

## Decision

- **The owner's yes comes first.** `playground wa send --group` posts a text once the owner has approved it, in chat or on a card. Only a simple and sure one goes without.
- **The dispatcher alone.** The command reads its session from the Claude process it runs under and that process's registry, and goes on when the session holds a dispatcher seat in the roster.
- **The group is found, never named.** ops-wa goes on when exactly one group its number is in shows the owner's number in its member list. None and two are refused, so no setting holds a group and no output names one.
- **The same words post once.** ops-wa keeps a hash of each text on disk before the text goes, and refuses the same words for 24 hours, so a second call after a lost answer posts nothing.
- **A tag is a name from a private file.** An `@name` in the text becomes WhatsApp's mention of the member whose number `wa/group-names.json` holds, by the id the group lists that member by. A name that cannot be placed stops the whole text, so no one is asked by a tag that does not reach them, and no output shows a number.
- **A text and the group's picture alone.** `playground wa photo <file> --group` sets the picture from the outbox. A file, a quote, an edit and a poll stay out.

## Consequences

- A group whose member list hides the owner's number takes no post.
- Reading the group is no part of this: its messages stay dropped.
