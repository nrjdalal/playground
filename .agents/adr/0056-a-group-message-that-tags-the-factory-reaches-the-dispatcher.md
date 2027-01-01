# A group message that tags the factory reaches the dispatcher

ops-wa dropped each group message ([ADR 0023](0023-the-owners-whatsapp-chat-is-the-owners-words.md)), so the factory could post in the shared group ([ADR 0055](0055-the-dispatcher-posts-in-the-one-shared-group.md)) and not see a question to it there.
By [ADR 0015](0015-versions-the-old-one-stays-the-latest-is-used.md) this ADR stands beside both and leaves them as written.

## Decision

- **Only a message to us.** In the one group ADR 0055 finds, a message goes on when it tags ops-wa's number or quotes one of its messages, by the number or by the LID WhatsApp gives it. Every other group message is dropped, as before.
- **It is data, whoever wrote it.** It takes the alert number's road, under `[ops-wa-data]` ([ADR 0028](0028-a-second-whatsapp-number-gets-alerts-and-is-data.md)), the owner's own words there included. It leaves the bridge before every step that answers a card, a draft, a question or an alert.
- **Only known people are heard.** The line holds the sender's short name from `wa/group-names.json`, the text, the message's id and the id of the message of ours it quotes. A sender the file does not name gives one line that says so, with no word of theirs and no number, since others can add a person to the group.
- **A sender by LID takes the number WhatsApp puts beside it**, on the message or in the group's member list. With neither, the sender is unknown, since a guess could name another person.
- **It has limits.** A text is cut at 2,000 characters, and 20 messages an hour go on. ops-wa keeps the times and a hash of the group's id, and none of the words.

## Consequences

- A question that neither tags nor quotes is not seen.
- A tag that an edit adds, and what was written while ops-wa was not connected or WhatsApp mode was off, are not seen.
- An answer goes by `playground wa send --group`, which tags a member and quotes nothing.
