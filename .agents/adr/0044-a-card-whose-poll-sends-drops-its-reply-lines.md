# A card whose poll sends drops its reply lines

[ADR 0029](0029-the-owners-poll-vote-answers-an-inbox-card.md) sent a card with choices as its text, with one `Reply N #iX to <label>` line per row, then as a poll of the same rows, so the owner read each choice twice.
The owner then asked to drop the reply lines whenever the poll goes out, and to keep them only when it fails or no poll goes (PG-3319).
By [ADR 0015](0015-versions-the-old-one-stays-the-latest-is-used.md), this changed meaning stands beside 0029 and leaves it as written; it replaces 0029's one line that a poll that fails to send leaves the text's lines to answer by.

## Decision

- **A card whose poll goes sends its text without the reply lines.** Its title, words and files line go as one text, then the poll shows the choices; the multi-pick line of [ADR 0043](0043-a-multiselect-asks-poll-takes-several-answers.md) goes with the reply lines.
- **A card with no poll keeps its lines in its text.** A card of one row or of more than 12 rows (`POLL_MAX`) and an update go as one text holding the reply lines or the update's "asks nothing" line, as before.
- **A poll that fails to send sends the reply lines after it.** ops-wa logs the failure and sends the lines as a text of their own, so the owner can still answer by a typed reply; the card's pin stays on its text.
- **A typed reply still answers.** `1 #i12` answers a card whose text went without its lines, as 0024 reads it.

## Consequences

- A card with choices still costs two sends, its text and its poll, and three when the poll fails.
- The owner learns the typed form from the poll's numbered options and the card's id in the poll's name.
