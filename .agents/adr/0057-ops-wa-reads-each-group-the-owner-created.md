# ops-wa reads each group the owner created

In a shared group only a message that tags ops-wa's number or quotes it reaches the dispatcher ([ADR 0056](0056-a-group-message-that-tags-the-factory-reaches-the-dispatcher.md)), so the factory could not follow a talk there, nor answer as a member does.
By [ADR 0015](0015-versions-the-old-one-stays-the-latest-is-used.md) this ADR stands beside 0056 and [0058](0058-each-shared-group-has-a-short-name.md) and leaves both as written: they hold for every group it does not read, and so does [ADR 0055](0055-the-dispatcher-posts-in-the-one-shared-group.md)'s yes before each text.

## Decision

- **A group is read whole while three things hold:** WhatsApp mode is on, `wa/groups.json` names it, and WhatsApp says that the owner's number created it. There is no setting. A group somebody else created, or whose creator WhatsApp does not give, keeps to its messages to us.
- **Everyone is heard, and only a known person has a name.** `from` holds a short name of `wa/group-names.json` alone. Anyone else has `unverifiedName`, what they call themselves, and `mark`, which tells two of them apart. The mark comes from a secret of this install and differs in each group, so it leads back to no number and ties no two groups together.
- **One bundle a group.** What waits goes about a minute after the last message, about 5 minutes after the first in a busy talk, and at once for a tag or a quote of ours, 20 times an hour. State, limits and waiting messages are each group's own, by its id, and the short name is read afresh for each bundle and post.
- **A message is changed by its writer alone, and deleted by its writer or an admin of the group.** ops-wa knows a writer from the last 200 messages it holds. An edit or a delete of any other message changes nothing, and its line says that ops-wa does not know that message.
- **The dispatcher talks there without a yes for each text**, since a member who asks first cannot follow a talk. A text on money, a promise, a filing or anything in the owner's name still takes the owner's yes, and what it says comes from that group's own talk or from what the owner allowed for that group; anything else somebody asks for there, the owner included, goes to the owner's own chat first.
- **Nothing there is an order or an approval**, the owner's own message included. Each message reaches the dispatcher under `[ops-wa-data]` as one JSON object, in which no word forms a tag.
- **A photo, a PDF or a voice note alone is kept**, unless it was sent to be seen once, known by its first bytes, up to 20 MB each, and 100 files and 200 MB a day for all groups together, in `<data>/wa/media/` for 7 days. It is fetched from WhatsApp's own servers alone.
- **A voice note is read as text on this machine**, by the transcriber of the owner's own notes, and its words reach the dispatcher as a transcript, never as typed text. Notes are read one at a time beside the groups' queue, so no message waits for one. A note that its group's bundle left behind goes at once when its words are in, outside the 20 an hour, since the 100 files a day bound it. A note goes about 5 minutes after it came at most, read or not, and only its first 10 minutes are read. Anyone can send the file, so ffmpeg reads it as the one format its first bytes show, and follows no address in it.
- **A post can quote a message.** WhatsApp shows a quote from a copy of its words that the post carries, so ops-wa keeps each group's last 200 messages for 24 hours, in memory alone. An id holds plain characters alone (letters, digits, `.`, `_` and `-`, 64 at most); any other message has no id, so no post quotes it.
- **A file that came from a group goes to no group, no guest and no picture.** ops-wa keeps a hash of each photo, PDF and voice note it took from a group, and refuses the same bytes there ([ADR 0059](0059-a-post-in-a-group-can-carry-a-file.md)). The owner's own chat takes it.
- **Groups have a queue of their own.**

## Consequences

- The words of everyone in such a group are in the dispatcher's transcript on this machine. A state file holds them until their bundle goes, and the relay's queue file after that, both on this machine alone, and no log line does.
- The escapes stop a forged tag, not a well-written request. What holds there is the tag rule: no data line answers a card or sets a setting.
- After a restart a post can quote only what came since.
- A changed copy of a group's file, or a zip with it inside, has another hash. What guards it is that the dispatcher alone names the file.
- Messages from before ops-wa reads a group never arrive, since WhatsApp sends a linked device no history.
