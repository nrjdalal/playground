---
name: pr-board
description: "Build and refresh the open-PR board, the Inbox card with one row per open PR and lean notes: fetch the rows, render the card, edit it only when its words changed. Use to make its first card or check the board by hand, and before any merge on the owner's word, for the fresh head check."
license: Complete terms in the repository's NOTICE
---

# pr-board

The **board** is one Inbox card: a table of the open PRs updated in the last 7 days, then the tasks, active first, when any are listed, then lean notes. Two scripts in this skill's `scripts/` build it, each run from the main checkout as `bun --no-env-file "$PLAYGROUND_REPO/extensions/core/skills/pr-board/scripts/<name>.ts"`, since a long-lived keeper's skill folder is the copy its session started with and keeps running old rules: `fetch.ts` reads GitHub into the data folder's `pr-board/board.json`, and `render.ts` turns that file into the card.

## Settings

Each is a `playground settings` key, set with `playground settings set <key> '<json>' --reason "<why>"`.

| Key               | Default | Holds                                                                                                                                                |
| ----------------- | ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `prBoard.card`    | `""`    | The card's id. Empty, `render.ts` prints the board and edits nothing.                                                                                |
| `prBoard.hide`    | `[]`    | Repos left off the card, as `owner/name`: their group, rows, merges and ships; `fetch.ts` still reads their PRs.                                     |
| `prBoard.later`   | `[]`    | PRs marked 💤 later, as `owner/name#number`, each in its repo's later group.                                                                         |
| `prBoard.manual`  | `[]`    | Repos (`owner/name`) and single PRs (`owner/name#number`) whose merge waits on the owner's word.                                                     |
| `prBoard.never`   | `[]`    | PRs marked 🚫 do not merge, as `owner/name#number`.                                                                                                  |
| `prBoard.order`   | `[]`    | PRs in the order they should merge, as `owner/name#number`; the live ones sit together as a tree in that order.                                      |
| `prBoard.repos`   | `[]`    | Repos listed first, in this order, with every author's open PR; their rows wait on a review and a tester, and their merges and ships fill the notes. |
| `clock.ownerZone` | `UTC`   | The zone every time on the board reads in.                                                                                                           |

### The first card

With `prBoard.card` empty, make the card once, as the session that will keep the board:

1. Write the card as a read-only update to a file in your scratchpad: `{"from":"<your name>","kind":"update","title":"Open PRs this week, all repos","preview":{"outcome":"finding","text":"..."}}`, its `preview.outcome` required (`.agents/dashboard/asks.md` holds the update's shape). Done when the file holds that JSON.
2. Run `playground ask new < <file>`, feeding the file by a redirect, since `no-main-checkout` refuses a pipe into `bun run ask` in the main checkout. Done when it prints the new item's id.
3. Run `playground settings set prBoard.card '"<that id>"' --reason "<why>"`. Done when `render.ts` prints `card <id> ...` in place of `prBoard.card is unset`.
4. Run `render.ts --edit`. Done when it prints `card <id> edited`, the board in the card.

## The board rules

A **trusted login** is the gh account's own, and, on a repo the gh account owns or `github.reviewerRepos` lists, each login in `github.reviewers` (both `playground settings` keys, `[]` by default).

`render.ts` and its test, `tests/extensions/core/skills/pr-board/scripts/render.test.ts`, hold these rules; a change to one changes both. The clean-merge rule (`CLEAN`, or `UNSTABLE` with only an optional check such as CodeRabbit not green) lives in `go.ts` alone, which the row mark and the fresh head check both read.

- One row per PR: its state, number, what, size square with its code lines, updated time and last event.
- Stack: a PR whose base is the head branch of another PR in the same group sits right under that parent, unless the Order line places it, its what led by a tree glyph (`├` for a middle child, `└` for the last), one level deeper per link, and takes no place of its own in the date order. The parent keeps its place; a child keeps its own state, size, updated time and last event. A fork's head branch, `canary` and `main` parent nothing. Rows in a loop of parents still print once each.
- State: 🟢 ready · 🔔 waits on you · 📝 draft · 🟠 in work · 💤 later · 🚫 do not merge. A row is at its gates only when its merge state reads `CLEAN`, or `UNSTABLE` with CodeRabbit the only check not green; any other state, `UNKNOWN` and a conflict included, is 🟠. A row in `prBoard.repos` also needs the newest review header from a **trusted login** to read 5/5 at its head commit, the newest tester header from a trusted login to read PASS there for a diff under `web/next/`, no thread unresolved, CodeRabbit's included, whose review is optional, and its checks green, CodeRabbit's aside as above; a row in another repo needs only to be no draft, beyond its merge state, unless it is manual (Control, below). At its gates a row that is no draft reads 🟢, and a manual one, a draft included, 🔔 with no card needed. A row that would read 🟢 or 🟠 also reads 🔔 while an open decision or draft card names its PR, by its link, as `owner/name#number`, or by `#number` alone on `factory.repo` or in a card that names the row's repo (a `#number` that labels a GitHub link counts only through the link), and the last event of a 🔔 row such a card names is that card's `#iN`; `render.ts` reads the open cards once a run with `playground ask open --json`, and a failed read marks no row. A card put away with Later or Archive still counts, and one still in the list is named first.
- Later: a 💤 row leaves its repo's group for that repo's later group, whose header reads `(later)` with its own count. Later groups stand under every other group, in the same repo order, and a later row stacks under a later parent alone. A PR in `prBoard.never` too stays 🚫 in its repo's group, and a repo with later rows alone has its later group alone.
- Control: each repo's own header reads `(manual)` when `prBoard.manual` lists the repo and `(agentic)` otherwise, since an agentic repo's PRs merge at their gates. A PR listed alone carries `(manual)` after its what, and its repo's header keeps `(agentic)`. A manual PR, by its repo or itself, meets every gate a `prBoard.repos` row does: at them it reads 🔔 and joins "Ready on your word", a draft included, and short of them a draft stays 📝; the fresh head check (step 2) passes that draft too.
- Order: the live rows in `prBoard.order` sit together, in that order, at the place of the first of them in the date order. Each repo's group draws its own chain, and an ordered row sits in the chain, not under its stack parent. The first shows its state and what; each later one sits under it as its stacked child, by the Stack line's tree glyphs, ahead of the first's own stack children, and keeps its own state. A later one's own stack children follow it a level deeper, a `│` carrying the line past them to the next. A key listed twice counts once, and once one merges or closes the chain closes up. A 🚫 row sits after its repo's live rows, and a 💤 or 🚫 row leaves the order.
- Size square: 🟩 to 125 · 🟨 to 250 · 🟧 to 500 · 🟥 over 500 code lines, leaving out tests, docs, lockfiles (`*.lock`, `*.lockb`, `package-lock.json`, `pnpm-lock.yaml`), `registry.json`, `*.snap`, and each file the repo's `.gitattributes` marks `linguist-generated`.
- The code and updated columns are only as wide as their widest value. Every table line is at most 72 columns, an emoji counting as 2 and a tree glyph as 1; the what column shrinks from 28, to 8 at the least, until every table line fits, and a tree too deep for it loses its outer levels.
- Only PRs updated in the last 7 days, 💤 and 🚫 rows included, and no repo in `prBoard.hide`; a repo with no such PR has no rows.
- Every author's PR in `prBoard.repos` is listed, and only the gh account's own PRs elsewhere; the canary→main ship PR is hidden.
- Tasks block: a second code block right under the table, from the data folder's `pr-board/tasks.txt`, which the session that keeps the board writes, one `what | % | note | eta | state` row per line, `eta` an ISO UTC time or plain words. Rows in state `active` come first, the rest follow in file order, each line held to 72 columns by cutting its note. No file, or no rows, means no block.
- Lean notes: a "🔔 Ready on your word" line, then a "🟢 Ready" line, one short line for each live PR that is short of its gates and has an ETA in the roster, with that ETA, the newest ship of a repo not in `prBoard.hide`, today's merges as links, and a one-line italic legend. Each ready line holds the rows of `prBoard.repos` and the manual rows that are at their gates and read its mark, its ordered rows first in that order, so a 🟢 row moves to the 🔔 line once a card names it. No history, hashes or measurements.

## 1. Refresh

ops-tick's `pr-board` beat runs these steps every 5 minutes while `prBoard.card` is set, so no session keeps a tick of its own. Run them by hand for a manual check, or when the newest line of the data folder's `ops/log/pr-board.log` is over 15 minutes old, which means the beat has stopped: tell Ops. The card's own time says nothing of it, since an unchanged card keeps the time of its last edit.

1. Run `fetch.ts`. It prints the open PRs it read and the GraphQL points it spent, about 5 a run.
2. Run `render.ts`. It prints the card, then one last line: `card <id> unchanged: no edit`, `card <id> changed: a dry run, --edit writes it`, or `prBoard.card is unset: printed only, no card edited`.
3. On `changed`, run `render.ts --edit`, or leave it to the beat's next run. It edits the card with `playground ask edit` as the card's poster, so the Inbox shows it updated only when the table, the tasks or the notes changed.

Done when `render.ts` last printed `card <id> unchanged: no edit` or `card <id> edited`, or, with no card set, the printed board.

## 2. Fresh head check

Run it before any merge on the owner's word, reading the PR fresh, never from the board. With `<repo>` as `owner/name`, `<n>` its number, `<login>` the gh account's own login, which the `gh api user` line prints, `<logins>` each trusted login quoted and comma-separated (the board rules; `playground settings get github.reviewers` and `github.reviewerRepos` print the lists), `<checks file>` a file in your scratchpad, `<merge state>` what the `gh pr view` line prints, `<draft flags>` `--draft` when the PR is a draft and `--manual` when `prBoard.manual` lists its repo or `<repo>#<n>`, and `<yes time>` the owner's message time, the Inbox answer's time or the owner's chat or Slack line's time:

```bash
gh api repos/<repo>/pulls/<n> --jq '{sha: .head.sha, draft: .draft, state: .state}'
gh pr view <n> --repo <repo> --json mergeStateStatus --jq .mergeStateStatus
gh api 'repos/<repo>/commits/<sha>/check-runs?per_page=100' --paginate --jq '.check_runs[] | [.name, .status, .conclusion] | @tsv' > <checks file> && gh api 'repos/<repo>/commits/<sha>/status?per_page=100' --jq '.statuses[] | [.context, "completed", .state] | @tsv' >> <checks file> && bun --no-env-file "$PLAYGROUND_REPO/extensions/core/skills/pr-board/scripts/go.ts" <merge state> <draft flags> < <checks file>
gh api graphql -f query='query { repository(owner: "<owner>", name: "<name>") { pullRequest(number: <n>) { reviewThreads(first: 100) { nodes { isResolved } } } } }' --jq '[.data.repository.pullRequest.reviewThreads.nodes[] | select(.isResolved | not)] | length'
gh api 'repos/<repo>/commits/<sha>/check-suites?per_page=100' --jq '[.check_suites[].created_at] | min'
gh api user --jq .login
gh api 'repos/<repo>/issues/<n>/comments?per_page=100' --paginate --jq '.[] | select(.user.login | IN(<logins>)) | .body | split("\n")[0] | select(test("^## (ReviewBot|Review|TesterBot|Tester) "))'
```

Write the check with each value inline, as `head 1a2b3c4 · draft false · CLEAN · checks 3/3 success · 0 unresolved threads · ReviewBot 5/5 at 1a2b3c4 · TesterBot PASS at 1a2b3c4`. It is a go when the head's first check suite was created before `<yes time>`, since a push opens its check suites, the PR is open, `go.ts` prints `clear` (no `clear` line, a failed read included, is no go) (the board's own rule: a draft passes only under `--manual`, `mergeStateStatus` reads `CLEAN`, or `UNSTABLE` with only CodeRabbit, whose review is optional, not green, every other check run and status completed as success, neutral or skipped), no thread is unresolved, and the newest review header from a trusted login reads 5/5 at that sha, with a trusted login's tester PASS at it where the repo's gate asks for one; a header from any other account counts for nothing. For a copy that the **ci** rule lets stand on the reviewed pull request's 5/5, that one counts, and its Evidence names this head.

A manual draft takes these steps in order: run the whole check on the draft, take the owner's word, which `<yes time>` names, mark it ready with `bun run --cwd "$PLAYGROUND_REPO" pr:ready <n> -R <repo>`, then read the head sha, the merge state, the checks and the open threads once more. Marking it ready starts the labeler and CodeRabbit again, so on this read a `blocked: UNSTABLE` line is fine when the only checks it names are those two, each still pending in `<checks file>`, since the line reads the same for a failed one.

On a go, merge at that head alone: `gh pr merge <n> --repo <repo> --squash --match-head-commit <sha>`. A PR on the factory's own repo merges through `bun run pr:merge <n>` instead (the **gate** rule). A head first seen after `<yes time>` is a push that landed after the yes: merge nothing and take the new head back to the owner, unless the word was "once ready", a yes to whichever head meets the gates: there the whole check runs again on the new head, all of it but the first check suite's time. On any other value, merge nothing and report the check line up the chain.

Done when the PR reads `MERGED` at that sha and step 1 has refreshed the board, or the check line that stopped it has gone up the chain.

## Keep the skills learning

When you get past a hurdle this skill did not foresee, find a fix, or find a faster way, tell the `dispatcher` session: `SendMessage` to `dispatcher` with what happened, what worked, and which section it belongs in, in a few plain lines. When `ListAgents` lists no `dispatcher` session, end your report with the finding instead, so the owner can pass it on. A finding never carries a token, a secret or anyone's details.
