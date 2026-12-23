# A WhatsApp answer names the version of the card it read

A card can change after its copy went to the owner's WhatsApp.
The Inbox's own Approve carries the version on the screen, so it never lands on changed words.
A WhatsApp answer carried none ([ADR 0024](0024-the-owners-whatsapp-answers-an-inbox-card.md)), so it landed on words the owner had not read, and the merge gate then refused every yes to a card edited since its post, a good one included.
By [ADR 0015](0015-versions-the-old-one-stays-the-latest-is-used.md) this ADR stands beside 0024 and leaves it as written; every line of 0024 still holds but "ops-wa sends each card once", since a card that changed goes once more after an answer to its older copy.

## Decision

- **ops-wa keeps the version of each copy it sends**, `shown` in `cards.json`: the fingerprint of the card's title, preview and files (`shownWords`). Each answer names it: a typed number, a vote, ticks, a quoted yes or no, and a typed `<number> lgtm`.
- **An answer to an older version records nothing**, a no included. The owner gets one line, and the next pass sends the card's newest text and poll once, which take the pin.
- **An older copy keeps answering nothing.** A vote on its poll, any answer that quotes it, and words typed before the newest copy went each get that one line.
- **A ` ```progress ` block's rows are no part of the version**, since the poster moves them while the card waits. A block with a line that is no progress row counts whole, and so does every block of a text with a longer fence or a tilde fence, which could hold one as plain text.
- **A file counts by its bytes**, the `sha256` that `keepAttachments` stores, since each edit copies every file in again under a new id. A file kept before that key counts by its id.
- **The merge gate stays as it is.** An answer that names the card's own version keeps `answer.words`, the whole card's fingerprint at that moment, which the gate reads.

An edit alone sends nothing: a new copy for each edit was turned down, since it would ping the owner for words nobody had answered.

## Consequences

- A card ops-wa never sent, one that went before it kept versions, and one answered by words typed before its first copy went name no version. Such an approve keeps `answer.words` only on a card unchanged since its post, as before.
- `shownWords` runs in ops-wa and in the API. A change to it makes each waiting copy read as an older one, so the owner's next answer gets the line and the newest copy.
