---
decisions: [i706]
---

Every session compacts by default in one {context.window}-token window (a local one in 120000), and carries on under its name, rereading what its after-compact hook names before it acts.
A GLM session compacts in the default window too, and a local session's 120000-token window fits inside its model's context.
One default window keeps cost even, since every turn re-reads the whole context and a long tail of large turns costs the most.
The reread adds the decisions register, `.agents/decisions.md`, so a settled decision is carried rather than argued again.
A resume, unlike a compaction, ends the session's background tasks, so a resumed session first starts each one again and re-sends every message that got no reply in the minutes before the restart.
Done when the session's next action follows from its roster entry, its open Inbox items, its PRs' states and the skill, each reread, and after a resume every background task it ran is running again and each unanswered message has gone again.
spawn.sh sets the window on every start and both settings files set it for every other session (playbook's SPAWN.md, Role and settings), and the `after-compact`, `after-resume` and `rules` hooks put these instructions in front of a session (`scripts/hooks/README.md`).
