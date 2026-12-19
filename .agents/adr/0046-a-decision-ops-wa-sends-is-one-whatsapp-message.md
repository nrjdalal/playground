# A decision ops-wa sends is one WhatsApp message in the owner's style

[ADR 0024](0024-the-owners-whatsapp-answers-an-inbox-card.md) sent each allowed card as its Inbox text, and stood every other card as a waiting line of its own, sent again whenever the set changed.
[ADR 0029](0029-the-owners-poll-vote-answers-an-inbox-card.md) added the poll, and [ADR 0039](0039-an-inbox-draft-reaches-the-owners-whatsapp.md) sent each draft with its title and its reply instructions in one message.
On the phone a decision then read as a copy of its card: the Inbox's casing and emoji, a new waiting message on every change, a settled card looking open, and a draft that did not copy in one press (PG-3888).
By [ADR 0015](0015-versions-the-old-one-stays-the-latest-is-used.md), this changed meaning stands beside 0024, 0029, 0038 and 0039 and leaves them as written.

## Decision

- **A decision is one question in the owner's style.** Its text and poll read lowercase but `I`, a word holding a capital past its first letter, and a capital inside a sentence (a name, a product name); code and links stay as written. A message keeps its first emoji alone. The redactor runs before the casing and again after it, since lowercasing can turn a word into a token's shape.
- **The waiting cards ride in the live status.** Every kept card counts in one line under the live status, `N in the Inbox: <title>, <title>, +K`, at most 5 titles, with no emoji. ops-wa edits that line into the live status while WhatsApp takes the edit (15 minutes) and the status has not scrolled away; past that the line waits for the dispatcher's next status, and a status too long to carry it with its own words goes without it. A change to the line alone never sends a new message.
- **A settled card gets a ✅.** A card settled by any route gets one ✅ reaction on its own text, and its pin comes off as before; no text says so. A reaction on ops-wa's own message pings no one, and [ADR 0038](0038-the-dispatcher-sets-the-eyes-reaction.md)'s rule holds for the owner's messages: ops-wa sets no reaction on them.
- **A draft goes as two messages.** A one-line intro names it, where it goes and how to reply; then its words go alone, so one long-press copies them. A quote of either answers the draft.
- **A quoted yes or no answers a two-row card.** `yes` or `no` quoting a card's text or poll, on a card of one go row and one no-go row, answers that row. A bare `yes` still reaches the dispatcher, and [ADR 0035](0035-the-owners-own-whatsapp-message-sets-a-setting.md)'s setting confirm keeps its own `yes`.
- **The reminder beats quiet hours.** When the owner's 24 hours end inside quiet hours, the reminder goes in the last minute before they start, once 18 hours have passed since the owner's last message; otherwise it goes at 22 hours, or after quiet hours while the 24 hours are open, as before.
- **A progress block goes as plain lines.** A ` ```progress ` block reads as one line per step, its percent, words and eta, beside the ` ```ui ` block's lines.

## Consequences

- One decision costs two sends, its text and its poll, and a waiting change costs none.
- A waiting line older than 15 minutes stays as it was until the next status, so the count can lag a quiet chat.
- A name that opens a sentence reads lowercase.
