# A send waits behind an open question, and an unmatched yes gets it again

[ADR 0041](0041-a-sessions-proposed-setting-is-set-by-the-owners-yes.md) counts a plain yes only while ops-wa's question is all the owner got since his last typed message.
In the first live test a session sent him one line after the question, so his yes ran nothing, and nothing told him so.
The rule is right, since a yes that cannot be tied to one question runs nothing.
The silence was wrong, and so was the factory's own traffic breaking the answer.
By [ADR 0015](0015-versions-the-old-one-stays-the-latest-is-used.md) this ADR stands beside 0041, whose rule on which yes counts holds unchanged.

## Decision

- **An unmatched yes or no gets the question again.** While a proposal, a reset or a step waits, a yes or a no that ties to nothing gets one line: "I can't tell if that was for this question, so nothing ran: <the question> Reply to this message with yes or no". The question stays open, and the yes still goes on to the dispatcher.
- **That line is one of the question's own**, as the line a reaction gets is. A yes that quotes it settles the question, and so does a plain yes while it is all the owner got since his last typed message. It counts as no answer of the dispatcher's.
- **A session's text waits while a question is open.** A `wa send` text, a `wa send --status` that edits or sends, and quiet hours' catch-up wait until the question is settled or its 10 minutes pass. `wa send` prints `waits:` with that time. ops-wa keeps the question as open before the next send can run, so none lands behind it.
- **What passes:** `--urgent`, an alert, a reply to the alert number, an edit or a delete of a sent message, and ops-wa's own lines and cards. A text, a file, a location or a quote also passes once the owner has written to the dispatcher after the question. ops-wa cannot tell an answer from another text, and an answer never waits. An unmatched yes then gets the question again.
- **Only a text waits.** A file, a location or a quote is refused with the time the question runs out, as in quiet hours, since a file can leave the outbox before it goes.
- **The waiting texts go one a pass, oldest first**, each as its own message, and one pass is queued or runs at a time, so the owner's message and its answer wait behind one of them at most. A new text joins the end while any still waits. A new status takes the place of one that waits.
- **None is lost or sent twice.** `waits.json` (0600, the sender's chain's) holds each text until it has gone, and `partial.json` holds its parts as each one goes. A restart or a failed send goes on at the first unsent part. A text counts as the dispatcher's answer when it starts to wait.

## Consequences

- The dispatcher's reply to the message that led to a question reaches the owner after that question is settled.
- An Inbox card or draft can still land after a question, and the owner's next plain yes then gets the question again.
- A kill in the instant between WhatsApp taking a part and the write of `partial.json` sends that one part again.
