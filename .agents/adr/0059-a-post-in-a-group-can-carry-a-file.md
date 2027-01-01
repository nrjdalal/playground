# A post in a group can carry a file

A post in a shared group was a text alone ([ADR 0055](0055-the-dispatcher-posts-in-the-one-shared-group.md)), so a document for the people there had to go through the owner's phone.
By [ADR 0015](0015-versions-the-old-one-stays-the-latest-is-used.md) this ADR stands beside 0055 and [0058](0058-each-shared-group-has-a-short-name.md) and leaves both as written.

## Decision

- **`playground wa send --group <name> --file <path> [<file>]` sends one file of the outbox**, the text its caption, by the checks of the owner's own chat ([ADR 0036](0036-wa-send-carries-a-file-from-the-outbox.md)) and the group's own rules on its name, its members and its tags.
- **A zip goes to a group, and to a group alone.** No check can read what is in it, so what guards it is the choice of file: one the dispatcher made or the owner gave it for that group, never one a member sent.
- **The claim holds the file's content with its caption**, for each group and for 24 hours, so a second try after a lost answer sends nothing.

## Consequences

- A token inside a zip, a PDF or a picture is not seen, as in the owner's chat for the last two.
- An ops-wa from before this change refuses the command, and posts no caption without its file.
