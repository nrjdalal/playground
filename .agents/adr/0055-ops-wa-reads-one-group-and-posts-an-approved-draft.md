# ops-wa reads one group and posts an approved draft there

ops-wa dropped each group message ([ADR 0023](0023-the-owners-whatsapp-chat-is-the-owners-words.md)), so the factory could not follow a group the owner wants it to follow, nor post an approved answer there.
By [ADR 0015](0015-versions-the-old-one-stays-the-latest-is-used.md) this ADR stands beside 0023 and leaves it as written; every line of 0023 still holds for every chat but this one group.

## Decision

- **One group, by its id.** `wa.group` is a guard key that holds the group's WhatsApp id, since any member can change a name and two groups can share one. `playground wa group <digits>` makes ops-wa ask the owner in the owner's own chat, by the group's name and its number of members, on [ADR 0041](0041-a-sessions-proposed-setting-is-set-by-the-owners-yes.md)'s road. ops-wa asks only about a group the owner's number is in, and the question says so when WhatsApp does not show every member's number.
- **The envelope names the sender.** A message is the owner's only when WhatsApp itself puts the owner's number on it, as its sender or beside the sender's LID. A LID with no number is data, with no look-up in a LID table, since a stale entry could turn another person into the owner.
- **An order starts with Playground.** The owner's own message whose first word is "Playground" goes to the dispatcher at once, under `[ops-wa]`. An edit, a forward, a quote, a file's name and a message over 24 hours old are data, the owner's own included.
- **An order is never an approval.** The group leaves the bridge before every step that settles something, so no message there answers a card, confirms a setting, presses Send or opens the owner's 24 hours.
- **Everything else is data that forms no tag.** It reaches the dispatcher under `[ops-wa-data]`, one bundle each 5 minutes at most, one JSON object a message, each bracket and each control, format and separator character written as its `\u` escape.
- **A photo or a PDF alone is kept**, known by its first bytes, up to 20 MB each and 200 MB a day, in `<data>/wa/media/` for 7 days. Any other kind is named and not downloaded.
- **Only an approved draft posts there.** `playground wa group-send` takes an Inbox draft's id and no words. ops-wa reads the card itself, and posts it when the owner pressed Send within the hour, the card still holds the words that were approved, and no try has claimed it before. The claim is on disk before the message goes, so a crash can lose a post and never double one.

## Consequences

- The words of everyone in that group are in the dispatcher's transcript on this machine.
- The escapes stop a forged tag, not a well-written request. What holds there is the tag rule, and that no step leads from a data line to a post, a card's answer or a setting.
- When WhatsApp sends no number with the group's messages, the owner's orders there read as data. `playground wa status` counts the messages with none.
- Messages from before the owner picks the group never arrive, since WhatsApp sends a linked device no history.
- It runs while `wa.group` is set, with WhatsApp mode on or off; an empty one drops every group again.
