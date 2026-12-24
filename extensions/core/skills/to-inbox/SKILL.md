---
name: to-inbox
description: "Write every message the owner reads at a glance, an Inbox item or a reply in chat, Slack or Yard: a picture of the point with a short note (diff, ASCII, before and after shots, an HTML demo), emoji bullets on a card and plain ones in chat, in plain words, one callout, times in the owner's zone. Use before every `playground ask new` and every message to the owner: an ask, a draft, an update, a work status, a relay in chat or a demo."
license: Complete terms in the repository's NOTICE
---

# to-inbox

Every message to the owner is read in seconds, an Inbox card in the aside's narrow column most of all, and the **talk** rule gives each one this skill's shape. This skill makes each message **glanceable**: the owner sees the point first, a picture and its note, then the facts, then what Approve does. The item's shape (its picture and note, its bullets and its options, in that order), its width rule and the `bun run ask` commands live in asks.md's "The ask's shape" ([.agents/dashboard/asks.md](../../../../.agents/dashboard/asks.md)); this skill picks the picture and writes the words.

An `ask` decision renders its text as markdown, with its attachments under it: every step applies. The read-only card, an update carrying an ask's `text` and `attachments`, renders the same with no Approve or Deny: post it for something the owner only looks at (a table, a preview), and it takes every step but 7 and 10. Every other kind shows plain text, exactly as it goes out, so it takes fewer steps, step 1 always first:

- An update with no `text`, or a `ship` or `schema` decision, carries only its fields, which the card lays out itself: its title takes step 5, then steps 8 and 9.
- An `accept`, `apps`, `budget`, `clone`, `delete`, `grant`, `guard`, `own` or `root` decision's `why` is free text, shown as written: it takes steps 3 and 5 as plain lines, one fact each, then steps 8 and 9; a `delete`'s `why` renders as markdown, so it takes step 4 too.
- A `delete` decision's `what` names each target by its full path (`<main checkout>/.claude/worktrees/<name>`, an ended session's `<data folder>/scratch/<name>`), and one on a peer as `<machine>:<full path>`, so the owner approves the very path that goes, and `ask new` refuses a short name. Once it is approved, `playground rm --card <id> <path>` moves it to the trash at any size, with `--peer <machine>` for model weights on a peer, which it deletes outright, and `playground rm --worktree` takes a worktree. A target on a peer needs `cannot be undone` in the card's text, or the command refuses it.
- A draft, a `slack` decision or a `ticket` decision is the message or ticket itself, so it keeps that text's own shape and takes steps 5, 8 and 9. A draft or a `slack` decision may carry `attachments`, such as an issue's before and after shots, which its card shows under the words and Send leaves out of Slack. A public post's draft, one the owner posts on a social site or a public page, carries `noLink` with the site's name in place of a `link`, and keeps to the **public** rule, which `bun run ask new` holds it to.
- A `secret` ask carries only its key and sink, which the card words itself: its title takes step 5, then step 9; the value itself is the owner's to type into the card, so it appears nowhere in the item.
- A `reveal` card carries only the item's full `service` and a `why`, a plain line: its title takes step 5, then step 9; the card fetches the value on the owner's own click, so it appears nowhere in the item either.

An `ask` or an update about the factory's own work carries `scope: "factory"`, so it can reach the owner on WhatsApp too, where ops-wa's copy of a decision is its one WhatsApp question (the whatsapp skill's Inbox cards on WhatsApp); an org's work names its org, and a card with no scope stays in the Inbox alone (asks.md, ADR 0024).
A card held for a later start carries `planned: true`, so it waits on the Planned shelf; its poster clears it with `playground ask start <id|#iN>` when it is due, leaving the shelf and staying open (the field is in asks.md's ask shape).

Every decision and draft then takes step 10 once the owner answers; an update gets no answer, so it ends at step 9.

A message outside the Inbox, a dispatcher's reply in chat or a Slack or Yard DM, takes steps 2 to 6 and 8, since Choices and Post belong to a card alone; a relay in chat, the dispatcher passing a session's message on to the owner, is one such message, its picture, note and bullets the session's point in the owner's words.
In chat, step 2's picture is a fenced block (an ASCII flow or a diff; a work status block lives in its card, which chat names by its `#iN`), since no-chat-question sends a table, or three or more numbered steps, to one Inbox card instead, unless every row or step names an issue or PR (`scripts/hooks/README.md`).

Pick the kind by how its card closes (asks.md's `settle` and `resolve` lines): you settle a decision or a draft you decided another way, and you resolve your own update once it has settled: an alert that has fixed itself, a progress card whose last step is done.
A job in flight is a row on the dispatcher's one in-flight card, which the dispatcher posts and moves in place with `playground ask row`; every other session puts its ETA on its roster row and posts no progress card, a worker or a checker puts its progress on that row too, and a manager sends its own up the chain, so a new card is posted only for a decision or a finished result the owner comes back to; the daily ledger card, the dispatcher's card titled with the ledger prefix (`PLAYGROUND_LEDGER_TITLE`), posts beside it ([PROGRESS.md](references/PROGRESS.md)).
A card is for what the owner must decide, send or come back to, so it earns its place on his list: a chore he followed in chat ends in one or two plain chat lines with no card, and a factory health alert, a usage reading or a housekeeping result (a cleanup, freed disk) goes to the dispatcher or Ops alone, while an alert only the owner's own act can clear (a desktop sign-in to unlock the keyring) still reaches him as a card, the owner hearing of usage only when an account will cap before its reset and that changes what runs, in one or two chat lines with no table.
Research or a plan with choices across several areas reaches the owner as one plan doc, kept with `playground page` and as a `doc plan-<slug>` item, on one read-only update with no options, so he reads the whole picture before he answers in his own words; a single yes or no stays a decision.
A card that offers a new Claude start, or a resume, first runs that start with `spawn.sh --check`, states the measured result on the card, a pass or the gate's refusal line, and keeps `--priority`'s order: open the priority window (`playground priority on <session> --reason "<why>"`, on the owner's or the dispatcher's word) before a `--check --priority`, or check without `--priority`.
A card that offers a change to a setting, trust included, names that setting's current state, measured by app-install's step 1, **Prove before you propose**; done when the card states each store's measured state beside the change it offers.
Until you resolve it or the owner presses Dismiss, an update stays editable (below, Done), as an ask stays editable until it closes, except a decision the owner approved (step 10), so a card you will replace (a mock's first version) or a progress you carry takes `playground ask edit` before that.

Beside its choices, every card offers the owner its verbs (asks.md's footer line) and its band's pin: ✓ Seen, Later, Plan, Archive and Pin change only his view, as does a move of its place, so your item keeps waiting and nothing is typed to you; ✓✓ Done sends an update or an answered card to Done; and Dismiss sends any card to Done, typing you `set-aside` while it still waits, so you hold only its new step, and `dismiss`, drop it, once answered.
On an update, Done types you `done`: edit the same card for more, which brings it back to his list unread and prints `reopened it`, so a thread keeps one card. Dismiss types you `dismiss`: post a new card for more, since `ask edit` refuses this one.

## Steps

1. **Already open?** Run `playground ask open` before you write anything (asks.md). Done when no open item asks the same thing, or you have named that item's `#iN` in chat and stopped here.
2. **Picture and note.** Load [plain-words](../plain-words/SKILL.md) with the Skill tool, then pick the one picture asks.md's shape leads with, by its owner style, each line within the drawing width ([Fit the card](#fit-the-card)), which a `diff` block is free of, since the card wraps it, and a `progress` or `ui` block, which the card draws at its own width. Under it, write the picture's note: one sentence on the point. Attachments always show under the text, so an item whose picture is an attachment opens its text on the note, then the bullets. A work status card's `progress` block is its picture, and its note names the steps done of the total ([PROGRESS.md](references/PROGRESS.md)). Done when the text opens on that picture with its note under it, or, when the picture is an attachment, on the note.

   Beside asks.md's diff, ASCII flow and before and after pair, these fit:

   | The item is about                                      | Its picture                                                                                                            |
   | ------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------- |
   | A number or a short comparison                         | a markdown table of three columns or fewer                                                                             |
   | What changes where                                     | a fenced tree, a `# why` comment on the line under each branch, each branch led by an emoji on a card                  |
   | A current state beside a proposed one                  | a `\| Before \| After \|` table, one row per aspect (plain-words' owner style)                                         |
   | A live status of many items (a status board)           | the PR board's code block, as [pr-board](../pr-board/SKILL.md) draws it (below the table)                              |
   | A UI not yet built, or a demo                          | an ASCII sketch of the page; one `html` attachment built by [HTML.md](references/HTML.md)                              |
   | A PDF                                                  | the PDF itself as one `pdf` attachment, by [HTML.md's A PDF](references/HTML.md#a-pdf)                                 |
   | A code change past a few lines                         | its patch as a file, `git diff > x.diff`, which the viewer draws as a patch view                                       |
   | One job of several steps (a plan, a lane, a PR series) | the **work status** `progress` block, on the dispatcher's one in-flight card, by [PROGRESS.md](references/PROGRESS.md) |
   | A UI change in motion (a flash or a transition)        | its before and after video as a gif pair in one group, exported by the line below                                      |
   | A few steps and where each stands, or bars on any card | a `ui` block's `steps` list or `progress` bars, by [UI.md](references/UI.md)                                           |

   A card takes a video as a gif, an `image` attachment, which it plays in place: export each mp4 of ui-verify's Video at 30 fps and the size it was recorded at with `ffmpeg -i <video>.mp4 -vf "fps=30,split[a][b];[a]palettegen=stats_mode=diff[p];[b][p]paletteuse=dither=sierra2_4a" <video>.gif`, which kept an 11.9 s dashboard flow at 1366×768 at 1.8 MB, far under the 10 MB a card's file takes (measured).

   A status board, a live status or firefighting card that covers many items, takes the PR board's shape: one code block of group header rows with their live counts, then one row per item (its state emoji, number, short what, progress, ETA), then **Notes** bullets with links and an italic legend line, laid out by a script, since hand-padding drifts. Each row's progress is its real measure (CI 12/12, review round 2/5, a step count), with a percent only where one fits. A blocked row's last cell names its blocker, and one `> [!WARNING]` callout under the block says what blocks it and what clears it. PROGRESS.md's percent block stays for one job's steps.

   A diff on an approval card holds the exact words that will land, every path and phrase whole, since a reviewer checks the PR against the card word for word and reads a shortened line as a change the owner never approved; the card wraps a long `diff` line itself.

   Mermaid is to render once the Inbox takes it; until then, draw the flow in ASCII.

3. **Bullets.** Write three to five of asks.md's bullets, one fact each. On a card, lead a bullet with the legend's emoji where one fits and with none where none does, and keep the card lean, with no emoji beyond those markers and the tables its picture asks for. In chat, Slack, Yard or WhatsApp, write plain bullets or short sentences, with at most one emoji in the whole message, its picture included, and none by default, since a row of emoji reads as noise there. Done when no bullet holds two facts, and a message outside the Inbox holds one emoji or none.

   | Emoji | Marks                             |
   | ----- | --------------------------------- |
   | 🐛    | the problem                       |
   | ✅    | what is done or tested            |
   | ⚠️    | a risk                            |
   | ↩️    | how to undo it                    |
   | 📨    | who asks, or where it goes        |
   | 🕐    | a clock time, in the owner's zone |
   | ⏱️    | how long it takes                 |
   | 💰    | a cost or a usage figure          |
   | 🧪    | a test run                        |
   | 🖼️    | a shot or a picture               |

   A decision that needs more than one answer asks them as a `questions` list the card collects one pick at a time (step 7), where each answer is a choice; or, where the answers are freeform, as numbered questions in the text, the most important first, one idea each, with a one-line why only where a question could be misread.

4. **Links.** Link each PR, ticket, commit, chat thread, doc and page the item names, in markdown, so the owner opens it from the card; an Inbox ref (`#iN`) stays as written, since the card links it to that item itself. A table kept in a code block for its columns links its words too: put each word's page in `preview.links` (`{"#N": "https://..."}`), and the same word in the block opens that page with no Links section under it; for a link per row, map the row's anchor to its own map (`{"#N": {"<title>": "<PR>", "🟨": "<DiffsHub page>"}}`), whose texts link on that row alone. A decision card opens with one links line, the PR, the page it acts on and the tool's official docs, and a card about a tool gives what those docs recommend before your own change. Done when each one the item names is a link.

   | It names                  | Its link                                                                                                                                                                                    |
   | ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
   | A Playground PR           | `[#N](https://github.com/<factory.repo>/pull/N)`, the repo `playground settings get factory.repo` names                                                                                     |
   | Another repo's PR, commit | `[#N](https://github.com/<owner>/<repo>/pull/N)`, ``[`<sha>`](https://github.com/<owner>/<repo>/commit/<sha>)``                                                                             |
   | A ticket or a chat thread | its page in the org's tracker or chat, in the link form the org's extension gives                                                                                                           |
   | A dashboard page          | in an Inbox card or the dashboard's chat, its path alone, `[System page](/dashboard/system)`, which opens on the dashboard's own host; in a Slack or Yard message, the page's name in words |
   | A file in a repo          | its GitHub page at a commit, `https://github.com/<owner>/<repo>/blob/<sha>/<path>`                                                                                                          |

5. **Plain words.** Load [plain-words](../plain-words/SKILL.md) with the Skill tool, when step 2 has not, and write every sentence by its two rules. Done when each sentence passes them, and these two house rules too:
   - It speaks in the first person singular, "I", never "we" or the session's name: the poster's "I" in an ask, the owner's in a draft or a `slack` decision, which goes out in his voice (asks.md).
   - A time reads in the owner's zone (`clock.ownerZone`, which `playground rules clock` prints), am/pm, named by that zone ("9:30 pm UTC"); a now-time is `{now}`, which `bun run ask` fills with the time it posts at.

6. **Callout.** When one fact must not be missed, put it in one GitHub callout after the bullets. Done when the item holds one callout or none.

   | Callout          | For                                       |
   | ---------------- | ----------------------------------------- |
   | `> [!CAUTION]`   | a step that cannot be undone              |
   | `> [!WARNING]`   | a risk that can be undone                 |
   | `> [!IMPORTANT]` | the one thing the owner must do or decide |
   | `> [!NOTE]`      | context the choice depends on             |
   | `> [!TIP]`       | why the recommended option is the pick    |

7. **Choices.** Pick the shape, then label each option in the same plain words (asks.md's `options` and `deny`). A true yes or no takes one `options` row, what Approve does, and `deny`, what Deny means; a choice between real alternatives takes 2 to 5 rows, lettered A to E on the card, each a `label` and an optional `description`, with None of these after them; when the owner may pick several of those rows at once, add `multiSelect: true`, and the card shows them as checkboxes. For several independent calls at once, a `questions` list in place of `options`: 2 to 20 questions, each its own 1 to 5 labelled options and an optional `recommended` index, which the card asks one at a time and sends together. Put your pick first, its label ending `(Recommended)`, a single `options` row included when Approve is your pick, with one `> [!TIP]` callout on why (step 6), and mark it with `recommended` in a `questions` list, since the owner decides from the card alone. When Deny is your pick, end `deny` with `(Recommended)`. A row a gate reads word for word takes no `(Recommended)`: a preview card's `Merge #<n> as shown` (a batch's `Merge #<n>, #<n> as shown`), an extension merge's `Merge <owner>/<repo>#<n> as shown` and the ship waiver's `Ship everything now, skip the new-user check this once`. The card also says what it is about, where it came from and what harm it guards against. A card for a step only the owner can do (a switch in a host's dashboard, a delete no session may run) labels each option as his act done, in the past tense, `I turned the setting off`, its text saying the pick itself does nothing, the fastest GUI act first, since an imperative label reads as an order to the factory. Done when the shape fits the question, every fact the choice depends on is on the card, your pick leads with its why, and each label starts with a verb, or with `I` and a past-tense verb on an owner's-act card.

8. **Fake data.** Read the text and every attachment once more. Done when no part holds a token, a customer detail or a real database row, a demo's or screenshot's names and rows are made up, and a public post's draft (the `noLink` draft above) keeps to the **public** rule.

9. **Post.** Post it with `playground ask new`, which runs `bun run ask new` in the Dashboard's checkout from any worktree, as asks.md says, and read stderr. An update whose title matches one of your own updates still open to an edit edits that card in place, `ask new` printing its id with `edited #iN`, or `unchanged #iN` when the words match, so a repeat never makes a second card. Done when `playground ask` prints the item's id and no shape hint; on a hint, the item has already posted, so fix what the hint names and replace it in place with `playground ask edit <id> < item.json`, until edit prints no hint.

10. **Answer.** The owner's answer comes back as one line, `[inbox-answer] {json}` (asks.md): do what its `next` says, the way its `verb` names, then run its `close`. A multi-question ask's `comments` holds the owner's comment on single questions, keyed by number from `q1` (`q2` speaks to `picks[1]`), beside `comment`, the card-wide one: read each with its question's pick before you carry the pick out. The line names its item by `ref` and carries none of its text, so when you no longer hold what you asked, as after a compaction, read the item with `playground ask get <ref>` first. A `send` whose `next` is `carry-out` sends the message (its `text` when he changed it), and one whose `next` is `close` went with its files already, so you only run the close; a `draft` saves it with `slack_send_message_draft` and leaves it unsent, and a `pick` carrying `opened` rechecks the grant; a step the dashboard ran (`accepted`, `listed`, `opened`, `set`) whose `exitCode` is not 0 takes the follow-up asks.md names for it before the close. A reply in his own words (`re #iN: <words>`, from the card's Reply or his chat) asks for changes to the item: make them with `playground ask edit <id>`, which puts the card back before him marked Updated, or carry it out and close it with `playground ask ack <ref>`. An approved decision takes no new words or files: when what the owner approved has changed, post a new card with `playground ask new`, then close the old one with `playground ask ack <ref> --no-link "replaced by <new ref>"`. Done when `playground ask get <id>` shows the item closed, or edited for his reply.

## Fit the card

Draw each code or ASCII line up to `ASK_CODE_COLUMNS` (`packages/config/src/inbox.ts`), 72 columns, the owner's chosen drawing width, an emoji counted as two.
The card shows a drawing at its 12px code size, and on a card narrower than its widest line shrinks the font to fit, down to 10px, before it scrolls sideways.
Keep a drawing compact: several items or events go in a table, one row per item, over a tall chain of one event per line; a timeline takes one row per item with its stage times as columns, edited in place as a stage lands.
Line up a column of emoji with ⬛ (U+2B1B) as the blank in a row with no emoji, such as the header: it takes an emoji's width, and the card draws it invisible inside a code block.
In such a table, put one space after each emoji, then its right-aligned field (`🟥  120`), right-align every number and time, make each column as wide as its widest value with two spaces to the next, and sort a list of PRs by last update, newest first; lay it out with a script that checks the width, since spaces never match an emoji's drawn width by hand.
A picture that still runs past the width becomes a table of three columns or fewer, or bullets.
A `progress` block's lines, and a `ui` block's, are free of the width, since the card draws its bars and steps at the card's own width ([PROGRESS.md](references/PROGRESS.md), [UI.md](references/UI.md)).

## Example

An `ask` decision's text, as its card shows it to an owner whose `clock.ownerZone` is UTC, the setting's default:

````markdown
```
canary ──▶ main
   │
   ▼
Ops ships 3 PRs
```

Ops ships 3 PRs to main at 10:00 pm UTC.

- ✅ Checks pass on all 3 PRs.
- ⚠️ One PR changes the spawn gate.
- ↩️ One revert undoes the ship.
- 🕐 I start at 10:00 pm UTC.

> [!IMPORTANT]
> I need your yes before 10:00 pm UTC.
````

Options: `Ship canary to main at 10:00 pm UTC (Recommended)`; Deny: `Hold the ship until tomorrow`.

## Keep the skills learning

When an item reads badly despite these steps, or you find a format the card renders that this skill does not name, tell the `dispatcher` session: `SendMessage` to `dispatcher` with what happened, what worked, and which step it belongs in, in a few plain lines. That session turns findings into a reviewed change to the factory's repo. When `ListAgents` lists no `dispatcher` session, end your report with the finding instead, so the owner can pass it on. A finding never carries prod data, secrets or customer details.
