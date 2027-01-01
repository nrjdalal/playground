## What it does

`pr-board` keeps one Inbox card, the open-PR board, up to date: a table with one row per open PR, the tasks, active first, when any are listed, then a few lean notes on what is ready, what lands when, the last ship and today's merges.
Its defining constraint is that the card changes only when its words do: a refresh that finds the same table, tasks and notes edits nothing, so the card shows as updated in the Inbox only when something on it moved.
The card, the repos it puts first, the repos it leaves off, the manual, later and do-not-merge lists and the merge order come from `prBoard.*` settings, empty by default, so a machine with no card set gets the board printed and no card touched.

## When to reach for it

ops-tick's `pr-board` beat keeps the card fresh by the skill's own two scripts, every 5 minutes while a card is set.
A session loads the skill to make the first card, to check the board by hand, and before any merge you said yes to.

| Case                               | What the skill does                                                                                            |
| ---------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| The beat's run, or a check by hand | Reads every open PR again, renders the card and edits it only when the table, the tasks or the notes changed   |
| No card set yet                    | Prints the board and edits nothing, until the keeper makes the card once and sets `prBoard.card` to its id     |
| A merge on your word               | Reads the PR fresh at its head, writes each fact with its value, and merges only that head, or reports why not |

## How the board reads

Each row is one PR: its state, its number, what it does, a square for its size with its code lines, when it was last updated in your zone, and its last event, such as `review 5/5`, `tester PASS` or `pushed`.
A stacked PR, one built on another open PR's branch, sits right under that PR, unless your merge order places it, with a tree line (`├` or `└`), a level deeper for each PR in the chain, and keeps its own state, size, time and last event.
The states are 🟢 ready, 🔔 waits on you, 📝 draft, 🟠 in work, 💤 later and 🚫 do not merge.
A manual PR that passes every gate, a draft included, reads 🔔, since its merge waits on your word, and no card has to name it.
A PR that one of your open decision or draft cards names also reads 🔔 in place of 🟢 or 🟠, with that card's number as its last event.
Each repo lists its live rows first, then the do-not-merge ones, under one header.
Later rows stand apart at the bottom, under every other group: a header for each repo that has some, which reads (later) with their count, then the rows.
Each repo's own header reads (manual), when its merges wait on your word, or (agentic), when they merge at their gates; `prBoard.manual` lists the manual repos, and single PRs, whose rows carry (manual).
A row passes its gates only when GitHub reads its merge state as clean, or as unstable with CodeRabbit the only check not green, so one GitHub is still working out waits.
The PRs in the merge order you set sit together in that order, each after the first under it with a tree line, as a stacked PR is, and the chain closes up as each one merges or closes.
Each repo draws its own chain, and a PR in the merge order sits in the chain, not under the PR it is stacked on.
The squares are 🟩 to 125 code lines, 🟨 to 250, 🟧 to 500 and 🟥 over 500, leaving out tests, docs, lockfiles, `registry.json`, `*.snap` and each file the repo's `.gitattributes` marks `linguist-generated`.
Only PRs updated in the last 7 days show, sleeping and do-not-merge ones included, and no repo you hide, whose PRs are still read; in the repos you list first every author's PR is listed, elsewhere your own, and the canary-to-main ship PR stays hidden.
Each line of the table fits in 72 columns, an emoji counted as two, so the table never wraps on the card.
Right under the table, a second code block lists the tasks in the data folder's `pr-board/tasks.txt`, one `what | % | note | eta | state` row per line.
Each row shows what, progress, ETA in your zone, state and note, the active ones first, held to 72 columns by cutting the note.
With no file or no rows there is no block.
The notes keep to one line each: what is ready on your word (🔔, a ready PR that one of your cards names included), what is ready and merges at its gates (🟢), both from the repos you list first and your manual PRs alone, the merge order's PRs first in each, the roster's ETA for each live PR not yet ready, the last ship of a repo you have not hidden, today's merges as links, and the legend.

## The fresh head check

Before a merge on your word, the session reads the PR fresh rather than from the board: its head, draft state, merge state, checks, unresolved threads and the review and tester lines at that head.
It writes them as one line of literal values, and merges only at that head, so a push after your yes never lands unseen.
A CodeRabbit review still pending, which is optional, does not stop it, and any other check that is not green does, but for a manual draft's second read, where the labeler may still be pending too.
A draft passes it only where the repo or the PR is in your manual list, the same rule the board uses for its bell, and then it is marked ready after your word and read once more before it merges.

## It's working if

- The card's updated time moves only when a row or a note on it changed.
- A PR you said yes to merges at the head you saw, and the board drops it on the next refresh.
- The board's rows match what GitHub shows for each PR, and no line of the table wraps.

## Where it fits

It posts through the Inbox's own `playground ask edit`, as the card's poster, and shapes its notes by [to-inbox](./to-inbox.md)'s owner style.
A Playground PR still merges only through `bun run pr:merge`, under [playbook](./playbook.md)'s **gate** rule; the fresh head check covers the other repos the board lists.
