# Each shared group has a short name

ADR [0055](0055-the-dispatcher-posts-in-the-one-shared-group.md) and [0056](0056-a-group-message-that-tags-the-factory-reaches-the-dispatcher.md) work while exactly one group holds both ops-wa's number and the owner's.
With more than one, each post is refused and no message to us arrives from any.
By [ADR 0015](0015-versions-the-old-one-stays-the-latest-is-used.md) this ADR stands beside both, and replaces their one-group rule alone.

## Decision

- **A private file names each group.** `wa/groups.json`, mode 600, gives each short name one WhatsApp id, which no new title changes. Ops fills it by hand from `playground wa groups`, which only Ops' and the dispatcher's sessions can run. What it prints stands in that session's own transcript on this machine, and ops-wa writes it to no log and no file. A name two ids share, or an id two names share, makes the whole file unread, since either could send a text to the wrong people.
- **A post names its group.** `playground wa send --group <name>` and `wa photo --group <name>` go to that group while it shows both numbers. With no name, a post goes only while one group shows both, and the file names no other or is not there. Every other case is refused before a text is claimed, and the answer says the name and the number of members it went to.
- **The same words post once in each group.**
- **A message to us carries its group's name.** 0056 holds for each named group, its limit of 20 an hour for each alone. A group the file does not name gives one line with its number of members and no word of it, so a new group is noticed and nobody in it is heard.
- **With no file, a single shared group works as 0055 and 0056 say.** A file that is there and does not read, or names no group, refuses each post, and a message from the single shared group still arrives.

## Consequences

- A group whose member list hides the owner's number stays unheard and takes no post; `playground wa groups` counts it.
- A wrong pairing in the file would send a text to the wrong people, so the member count and the title are checked against the group before its first post.
