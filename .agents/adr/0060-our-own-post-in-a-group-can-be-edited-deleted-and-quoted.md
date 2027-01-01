# Our own post in a group can be edited, deleted and quoted

A post in a shared group stayed as it went ([ADR 0055](0055-the-dispatcher-posts-in-the-one-shared-group.md)), so a wrong word, a wrong tag or a post in the wrong group stayed too, while the owner's own chat takes an edit and a delete.
By [ADR 0015](0015-versions-the-old-one-stays-the-latest-is-used.md) this ADR stands beside 0055, [0057](0057-ops-wa-reads-each-group-the-owner-created.md) and [0059](0059-a-post-in-a-group-can-carry-a-file.md) and leaves each as written.

## Decision

- **ops-wa keeps its own posts in groups for 24 hours**, in `group-own.json`, mode 600: the id, the group, the time, the kind and the words, each tag as its short name and never a number, and for a file its outbox path and a hash. An older one leaves with the next change of that file. Until now the words stayed as a hash alone; a quote needs them, and a restart must not lose them.
- **`wa send --group <name> --edit <id> <file>` changes a post of that record alone**, in its first 15 minutes, by every check a post passes but two: the 24-hour claim on its words, and, for a caption, the check on files that came from a group, since its file is in that group already.
- **A caption's edit sends its file again inside the edit**, since Baileys builds a file's message whole for an edit too. ops-wa reads the file from the outbox and refuses when it is gone or changed, so nothing but an edit of that one message ever goes.
- **`wa send --group <name> --delete <id>` takes the id as given**, so a post from before the record goes too. Its key says `fromMe` and names no participant, which asks for the sender's own delete. An admin's delete, which could take a member's message, is never asked for. An id the record holds for another group is refused.
- **`--quote` takes our own post in any shared group**, for 24 hours.
- **The words of a deleted post stay claimed for 24 hours**, the ones it first had, and the ones it last had after an edit, so neither comes back by accident.

## Consequences

- WhatsApp does not say whether it took an edit or a delete, so the answer says that it was asked, and a look at the group settles it.
- A post from before the record can be deleted, and not edited or quoted.
- An ops-wa from before this change refuses an edit and a delete, and never takes one for a new post.
