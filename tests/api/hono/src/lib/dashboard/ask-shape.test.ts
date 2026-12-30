import { describe, expect, test } from "bun:test"
import { join } from "node:path"

import {
  ASK_EXAMPLES,
  isAskExampleKind,
  isDispatcher,
  isLedgerTitle,
  progressCardRefusal,
  progressRefusal,
  progressRow,
  PROSE_LIMIT,
  shapeHints,
  uiRefusal,
} from "../../../../../../api/hono/src/lib/dashboard/ask-shape"
import { deleteRefusal } from "../../../../../../api/hono/src/lib/dashboard/delete-targets"
import {
  attachmentSourceSchema,
  type InboxItem,
  inboxInputSchema,
  inflightOf,
} from "../../../../../../api/hono/src/lib/dashboard/inbox"
import { targetWords } from "../../../../../../packages/config/src/delete-targets"
import { ASK_CODE_COLUMNS } from "../../../../../../packages/config/src/inbox"
import { ownerGate } from "../../../../../../packages/scripts/src/ext-merge/owner"
import { mergedBy } from "../../../../../../packages/scripts/src/pr-merge/merged-by"
import { WAIVER_LABEL } from "../../../../../../packages/scripts/src/pr-merge/ship-lines"

const PROSE =
  "The export job ends at a hundred rows because the limit is fixed in the query, and the fix reads the real row count instead; it has run on dev since the twenty-fourth with no errors, and a single commit reverts it if anything goes wrong once it reaches staging or main, so I would like to port it to both today."

const ask = (text: string, extra: object = {}) => ({
  from: "builder",
  preview: { approve: "Port it", text, type: "ask", ...extra },
  title: "Port the export fix?",
})

describe("shapeHints", () => {
  test("hints at the shape on an ask that is one block of prose past the limit", () => {
    expect(PROSE.length).toBeGreaterThan(PROSE_LIMIT)
    expect(shapeHints(ask(PROSE))).toEqual([{ kind: "prose" }])
  })

  test("stays quiet on a structured ask: a list, a code block or attachments", () => {
    expect(shapeHints(ask(`${PROSE}\n\n- One commit reverts it.`))).toEqual([])
    expect(shapeHints(ask(`${PROSE}\n\n1. Port to staging.`))).toEqual([])
    expect(shapeHints(ask(`\`\`\`diff\n- a\n+ b\n\`\`\`\n\n${PROSE}`))).toEqual([])
    expect(shapeHints(ask(PROSE, { attachments: [{ src: "/tmp/after.png" }] }))).toEqual([])
  })

  test("hints at an ask that labels no options, and stays quiet on one labelled in options or approve (#873)", () => {
    const short = "Port the export fix to staging and main."
    expect(shapeHints({ ...ask(short), preview: { text: short, type: "ask" } })).toEqual([
      { kind: "unlabelled" },
    ])
    expect(
      shapeHints({
        ...ask(short),
        preview: { options: [{ label: "Port it (Recommended)" }], text: short, type: "ask" },
      }),
    ).toEqual([])
    expect(shapeHints(ask(short))).toEqual([])
    // a questions ask labels each question's own options, so it needs no top-level label
    expect(
      shapeHints({
        ...ask(short),
        preview: {
          questions: [
            { options: [{ label: "A" }, { label: "B" }], question: "Which?", recommended: 0 },
          ],
          text: short,
          type: "ask",
        },
      }),
    ).toEqual([])
  })

  test("hints at options that name no recommended pick, and stays quiet once one does", () => {
    const short = "Port the export fix to staging and main."
    const asked = (extra: object) =>
      shapeHints({ ...ask(short), preview: { text: short, type: "ask", ...extra } })
    const rows = (...labels: string[]) => labels.map((label) => ({ label }))
    const hint = [{ kind: "unrecommended" as const }]
    expect(asked({ options: rows("Port it", "Hold it") })).toEqual(hint)
    expect(asked({ options: rows("Port it (Recommended)", "Hold it") })).toEqual([])
    expect(asked({ deny: "Hold it (Recommended)", options: rows("Port it") })).toEqual([])
    // an owner's-act card's labels report what the owner did, so none is a pick
    expect(asked({ options: rows("I turned it off", "I left it on") })).toEqual([])
    // a row a gate reads draws no hint without the mark, each label read from its gate
    for (const [label, prs] of [
      ["Merge #12 as shown", [12]],
      ["Merge #12, #13 as shown", [12, 13]],
    ] as const) {
      expect(mergedBy(label)).toEqual([...prs])
      expect(asked({ options: rows(label) })).toEqual([])
    }
    const owner = ownerGate({
      head: "a".repeat(40),
      n: 7,
      owner: {
        body: "",
        changes: [{ after: null, before: null, path: "scripts/run.sh" }],
        dispatcher: "dispatcher",
      },
      repo: "acme/app-extensions",
    })
    const extRow = /approve row reads "([^"]+)"/.exec(owner.detail)![1]!
    expect(asked({ options: rows(extRow) })).toEqual([])
    expect(asked({ options: rows(WAIVER_LABEL, "Hold the ship") })).toEqual([])
    const question = (recommended?: number) => ({
      options: rows("A", "B"),
      question: "Which?",
      recommended,
    })
    expect(asked({ questions: [question(0), question()] })).toEqual(hint)
    expect(asked({ questions: [question(0), question(1)] })).toEqual([])
  })

  test("stays quiet on short prose and on every kind but an ask", () => {
    expect(shapeHints(ask("Port the export fix to staging and main."))).toEqual([])
    expect(
      shapeHints({ ...ask(PROSE), preview: { text: PROSE, to: "@Merritt", type: "slack" } }),
    ).toEqual([])
    expect(shapeHints({ kind: "draft", preview: { text: PROSE, to: "@Merritt" } })).toEqual([])
    expect(shapeHints(null)).toEqual([])
  })

  test("hints at a code or ASCII line past the drawing width, and not at a wide line outside code", () => {
    const wide = "─".repeat(ASK_CODE_COLUMNS + 1)
    expect(shapeHints(ask(`\`\`\`\n${wide}\n\`\`\`\n\n- One line.`))).toEqual([
      { kind: "wide", longest: ASK_CODE_COLUMNS + 1 },
    ])
    expect(shapeHints(ask(`\`\`\`\n${"─".repeat(ASK_CODE_COLUMNS)}\n\`\`\``))).toEqual([])
    expect(shapeHints(ask(`- ${"word ".repeat(ASK_CODE_COLUMNS)}`))).toEqual([])
  })

  test("takes a drawing up to 72 columns, so a 60-column line posts quiet and a 73-column one still hints (#2050)", () => {
    const drawing = (columns: number) =>
      ask(`\`\`\`\n${"─".repeat(columns)}\n\`\`\`\n\n- One line.`)
    expect(shapeHints(drawing(60))).toEqual([])
    expect(shapeHints(drawing(72))).toEqual([])
    expect(shapeHints(drawing(73))).toEqual([{ kind: "wide", longest: 73 }])
  })

  test("skips a diff block's lines, which wrap on the card, and still hints at the same line in any other code block", () => {
    const wide = `+ ${"x".repeat(ASK_CODE_COLUMNS)}`
    for (const fence of ["```diff", "```Diff"])
      expect(shapeHints(ask(`${fence}\n${wide}\n\`\`\`\n\n- One line.`))).toEqual([])
    for (const fence of ["```", "```ts", "```text", "```diffstat"])
      expect(shapeHints(ask(`${fence}\n${wide}\n\`\`\`\n\n- One line.`))).toEqual([
        { kind: "wide", longest: ASK_CODE_COLUMNS + 2 },
      ])
    expect(shapeHints(ask(`\`\`\`diff\n${wide}\n\`\`\`\n\n\`\`\`\n${wide}\n\`\`\``))).toEqual([
      { kind: "wide", longest: ASK_CODE_COLUMNS + 2 },
    ])
  })

  test("skips a progress block's lines, which the card draws at its own width (PG-2617)", () => {
    const wide = `Sign-in | 40 | ${"x".repeat(ASK_CODE_COLUMNS)} | 1:00 am`
    expect(shapeHints(ask(`\`\`\`progress\n${wide}\n\`\`\`\n\n- One line.`))).toEqual([])
    expect(shapeHints(ask(`\`\`\`progress\n${wide}\n\`\`\`\n\n\`\`\`\n${wide}\n\`\`\``))).toEqual([
      { kind: "wide", longest: [...wide].length },
    ])
  })

  test("skips a ui block's lines, which the card draws from its catalog at its own width (PG-2722)", () => {
    const wide = JSON.stringify({
      type: "steps",
      steps: [{ label: "x".repeat(ASK_CODE_COLUMNS), status: "done" }],
    })
    expect(shapeHints(ask(`\`\`\`ui\n${wide}\n\`\`\`\n\n- One line.`))).toEqual([])
    expect(shapeHints(ask(`\`\`\`ui\n${wide}\n\`\`\`\n\n\`\`\`\n${wide}\n\`\`\``))).toEqual([
      { kind: "wide", longest: [...wide].length },
    ])
  })

  test("hints at a wide code line on a read-only update too, and never at its prose (PG-2489)", () => {
    const update = (text: string) => ({ kind: "update", preview: { outcome: "finding", text } })
    expect(shapeHints(update(`\`\`\`\n${"─".repeat(ASK_CODE_COLUMNS + 1)}\n\`\`\``))).toEqual([
      { kind: "wide", longest: ASK_CODE_COLUMNS + 1 },
    ])
    expect(shapeHints(update(PROSE))).toEqual([])
    expect(shapeHints({ kind: "update", preview: { outcome: "merged" } })).toEqual([])
  })
})

describe("shapeHints: unlinked refs (#1020)", () => {
  const update = (text: string) => ({ kind: "update", preview: { outcome: "finding", text } })
  const unlinked = (text: string) =>
    shapeHints(update(text)).find((hint) => hint.kind === "unlinked")

  test("hints at a bare PR ref, tracker ID or commit sha, each named once", () => {
    expect(unlinked("Merged #1000 and PR 1001.")).toEqual({
      kind: "unlinked",
      refs: ["#1000", "PR 1001"],
    })
    expect(unlinked("MADECEDAR-2779 and MADEBRAVO-1322 are done; MADEBRAVO-1322 again.")).toEqual({
      kind: "unlinked",
      refs: ["MADECEDAR-2779", "MADEBRAVO-1322"],
    })
    expect(unlinked("Landed at d05240d6.")).toEqual({ kind: "unlinked", refs: ["d05240d6"] })
    expect(
      shapeHints(
        ask("Port it.\n\n- See #1000.", { options: [{ label: "Port it (Recommended)" }] }),
      ),
    ).toEqual([{ kind: "unlinked", refs: ["#1000"] }])
  })

  test("stays quiet on a ref linked in its line, inside a code block, or an Inbox ref", () => {
    expect(unlinked("Merged [#1000](https://github.com/acme/app/pull/1000).")).toBeUndefined()
    expect(
      unlinked("MADECEDAR-2779 is at https://linear.app/acme/issue/MADECEDAR-2779"),
    ).toBeUndefined()
    expect(
      unlinked("[`d05240d6`](https://github.com/acme/app/commit/d05240d6) landed."),
    ).toBeUndefined()
    expect(unlinked("```\nmerged #1000 at d05240d6 for MADEBRAVO-1322\n```")).toBeUndefined()
    expect(unlinked("Answered on #i369 and #i41.")).toBeUndefined()
  })

  test("leaves plain words, numbers, times, encodings and ids alone", () => {
    expect(
      unlinked("The export added 1234567 rows in UTF-8 at 15:46Z on 2026-11-05."),
    ).toBeUndefined()
    expect(unlinked("A defaced facade, step #1, and ISO-8601 dates.")).toBeUndefined()
    expect(unlinked("Item 019ff17e-8ecb-0000-0dba-f7ab1c805ec1 and page#1234.")).toBeUndefined()
  })

  test("reads a key followed by a dot and a digit as a version, never a ticket, and still reads a ticket ending a sentence", () => {
    expect(unlinked("The worker runs on GLM-4.7-Flash, then GPT-5.1.")).toBeUndefined()
    expect(unlinked("See ABC-123.")).toEqual({ kind: "unlinked", refs: ["ABC-123"] })
    expect(unlinked("ABC-123 is done")).toEqual({ kind: "unlinked", refs: ["ABC-123"] })
    expect(unlinked("Moved GLM-4.7 off ABC-123.")).toEqual({ kind: "unlinked", refs: ["ABC-123"] })
    // a dot and a letter is a file name after the ID, which still names the ticket
    expect(unlinked("Notes are in ABC-123.md")).toEqual({ kind: "unlinked", refs: ["ABC-123"] })
  })

  test("hints on a draft, a slack decision and other kinds never", () => {
    expect(shapeHints({ kind: "draft", preview: { text: "See #1000.", to: "@Merritt" } })).toEqual(
      [],
    )
    expect(
      shapeHints({
        ...ask("See #1000."),
        preview: { text: "See #1000.", to: "@Merritt", type: "slack" },
      }),
    ).toEqual([])
  })
})

describe("ASK_EXAMPLES", () => {
  test("each template is a valid ask with the shape, so no hint fires on it", () => {
    for (const kind of ["code", "decision", "ui"] as const) {
      expect(isAskExampleKind(kind)).toBe(true)
      const example = ASK_EXAMPLES[kind]
      // attachments name files by path, which bun run ask new copies in before the item is checked
      const { attachments, ...preview } = example.preview as typeof example.preview & {
        attachments?: unknown[]
      }
      expect(inboxInputSchema.safeParse({ ...example, preview }).error?.issues ?? []).toEqual([])
      for (const source of attachments ?? [])
        expect(attachmentSourceSchema.safeParse(source).success).toBe(true)
      expect(shapeHints(example)).toEqual([])
      expect(example.preview.options[0]?.label).toBeTruthy()
      expect(example.preview.deny).toBeTruthy()
    }
    expect(isAskExampleKind("toString")).toBe(false)
  })

  // PG-1607: an owner message opens on its smallest picture with a short note beside it (the plain-words skill's owner style), so a template's picture leads and its one-sentence note follows; the UI template's picture is its attachments, so its text opens on the note
  test("each ask template leads with its picture, then a one-sentence note", () => {
    const note = /^[A-Z][^`]*\.$/
    for (const kind of ["code", "decision"] as const) {
      const lines = ASK_EXAMPLES[kind].preview.text.split("\n")
      expect(lines[0]).toMatch(/^```/)
      const close = lines.indexOf("```", 1)
      expect(close).toBeGreaterThan(0)
      expect(lines.slice(close + 1, close + 4)).toEqual(["", expect.stringMatching(note), ""])
    }
    const [first, gap] = ASK_EXAMPLES.ui.preview.text.split("\n")
    expect(first).toMatch(note)
    expect(gap).toBe("")
  })

  test("the UI template carries its before and after pictures as attachments by absolute path", () => {
    expect(
      ASK_EXAMPLES.ui.preview.attachments.map(({ label, src }) => [label, src.startsWith("/")]),
    ).toEqual([
      ["before", true],
      ["after", true],
    ])
  })

  // PG-1066: a delete names its worktree by the full path, so the template leads with one
  test("the delete template is a valid delete decision naming its worktree by the full path ask new reads", () => {
    const example = ASK_EXAMPLES.delete
    expect(inboxInputSchema.safeParse(example).error?.issues ?? []).toEqual([])
    expect(example.preview.type).toBe("delete")
    const [path] = targetWords(example.preview.what)
    expect(path).toMatch(/^\/.+\/\.claude\/worktrees\/[^/]+$/)
    const worktrees = path!.slice(0, path!.lastIndexOf("/"))
    const machine = { cwd: "/", exists: () => true, home: "/Users/you", worktrees }
    expect(deleteRefusal(example, machine)).toBeNull()
    // the card shows "Why: " before the first line, so a sentence leads and its bullets follow a blank line
    expect(example.preview.why.split("\n").slice(0, 2)).toEqual([
      expect.stringMatching(/^[^-]/),
      "",
    ])
  })

  test("the slack template is a valid slack decision led by its thread so far (#2287)", () => {
    expect(inboxInputSchema.safeParse(ASK_EXAMPLES.slack).error?.issues ?? []).toEqual([])
    expect(ASK_EXAMPLES.slack.preview.thread.length).toBeGreaterThan(0)
  })
})

test("asks.md shows each template's text as it is", async () => {
  const doc = (
    await Bun.file(join(import.meta.dir, "../../../../../../.agents/dashboard/asks.md")).text()
  )
    .split("\n")
    .map((line) => line.replace(/^ {2}/, ""))
    .join("\n")
  for (const { preview } of Object.values(ASK_EXAMPLES)) {
    if (preview.type !== "ask") continue
    expect(doc).toContain(preview.text)
    if ("questions" in preview) {
      for (const q of preview.questions) {
        expect(doc).toContain(q.question)
        for (const option of q.options) expect(doc).toContain(option.label)
      }
    } else {
      expect(doc).toContain(
        `Options: \`${preview.options?.[0]?.label}\`; Deny: \`${preview.deny}\`.`,
      )
    }
  }
})

describe("progressRefusal", () => {
  const update = (text: string) => ({ kind: "update", preview: { outcome: "merged", text } })
  const block = (...lines: string[]) =>
    ["```progress", ...lines, "```", "", "- One line."].join("\n")

  test("passes a block whose every line reads, on an ask and a read-only update (PG-2617)", () => {
    const good = block("Mac reads | 100 | Reads every Mac | 9:10 pm", "Sign-in | 0 | Next | ")
    expect(progressRefusal(ask(good))).toBeNull()
    expect(progressRefusal(update(good))).toBeNull()
    expect(progressRefusal(ask("```\nA | 500 | not a progress block\n```"))).toBeNull()
  })

  test("passes a line whose name is a markdown link, on an ask and a read-only update (PG-2982)", () => {
    const linked = block(
      "[ABC-12](https://example.com/issue/ABC-12) | 40 | Fixing the export | 2:00 pm | active",
    )
    expect(progressRefusal(ask(linked))).toBeNull()
    expect(progressRefusal(update(linked))).toBeNull()
  })

  test("names the block and line with other than 4 or 5 fields, and the line itself", () => {
    const refusal = progressRefusal(update(block("A | 10 | x | y", "B | 20 | no eta")))
    expect(refusal).toContain(
      'progress block 1, line 2, holds 3 fields, not 4 or 5: "B | 20 | no eta"',
    )
    expect(refusal).toContain("name | percent | what's going on | ETA | state")
    expect(progressRefusal(ask(block("A | 10 | x | y | active | z")))).toContain(
      'progress block 1, line 1, holds 6 fields, not 4 or 5: "A | 10 | x | y | active | z"',
    )
  })

  test("passes a line with a state, and names a line whose state is unknown, on an ask and an edit's update (PG-2730)", () => {
    expect(
      progressRefusal(ask(block("A | 10 | x | y | active", "B | 20 | x | y | held"))),
    ).toBeNull()
    for (const input of [
      ask(block("A | 10 | x | y", "B | 20 | x | y | busy")),
      update(block("A | 10 | x | y", "B | 20 | x | y | busy")),
    ])
      expect(progressRefusal(input)).toContain(
        'progress block 1, line 2, has the state "busy", not active, done, held or waiting: "B | 20 | x | y | busy"',
      )
  })

  test("names a percent outside 0 to 100, in the second block", () => {
    const text = `${block("A | 10 | x | y")}\n\n${block("A | 10 | x | y", "B | 140 | x | y")}`
    expect(progressRefusal(ask(text))).toContain(
      'progress block 2, line 2, has a percent outside 0 to 100: "B | 140 | x | y"',
    )
  })

  test("refuses an empty block, and leaves a draft's plain words alone", () => {
    expect(progressRefusal(ask("```progress\n```"))).toContain("progress block 1 holds no line")
    expect(
      progressRefusal({
        kind: "draft",
        preview: { text: block("B | 140 | x | y"), type: "draft" },
      }),
    ).toBeNull()
  })
})

describe("progressRow", () => {
  const block = (...lines: string[]) =>
    ["```progress", ...lines, "```", "", "- 1 of 3 steps done."].join("\n")
  const ROWS = [
    "Mac reads    | 100 | Reads every Mac              | 9:10 pm",
    "Yard channel | 40  | Posts land in the channel    | 1:00 am | active",
    "Sign-in      | 0   | Waits on the channel       | 3:00 am | waiting",
  ]

  test("changes one field of one row, leaving every other line byte-identical", () => {
    expect(progressRow(block(...ROWS), { name: "Yard channel", pct: 70 })).toEqual({
      ok: true,
      text: block(
        ROWS[0]!,
        "Yard channel | 70 | Posts land in the channel | 1:00 am | active",
        ROWS[2]!,
      ),
    })
  })

  test("keeps each field a change does not name on a changed row", () => {
    expect(
      progressRow(block(...ROWS), {
        eta: "4:00 am",
        name: "Sign-in",
        words: "Waits on the ledger",
      }),
    ).toEqual({
      ok: true,
      text: block(ROWS[0]!, ROWS[1]!, "Sign-in | 0 | Waits on the ledger | 4:00 am | waiting"),
    })
  })

  test("adds a row last in the block, with a state only when one is named", () => {
    const added = { eta: "2:00 am", name: "Ledger", pct: 10, words: "Writes the ledger" }
    expect(progressRow(block(...ROWS), added)).toEqual({
      ok: true,
      text: block(...ROWS, "Ledger | 10 | Writes the ledger | 2:00 am"),
    })
    expect(progressRow(block(...ROWS), { ...added, state: "active" })).toEqual({
      ok: true,
      text: block(...ROWS, "Ledger | 10 | Writes the ledger | 2:00 am | active"),
    })
  })

  test("drops one row, leaving the rest byte-identical", () => {
    expect(progressRow(block(...ROWS), { drop: true, name: "Yard channel" })).toEqual({
      ok: true,
      text: block(ROWS[0]!, ROWS[2]!),
    })
  })

  test("matches a row whose name is a markdown link by its label", () => {
    const text = block(
      "[ABC-12](https://example.com/i/12) | 40 | Fixing the export | 2:00 pm | active",
      ROWS[2]!,
    )
    expect(progressRow(text, { name: "ABC-12", pct: 100 })).toEqual({
      ok: true,
      text: block(
        "[ABC-12](https://example.com/i/12) | 100 | Fixing the export | 2:00 pm | active",
        ROWS[2]!,
      ),
    })
  })

  test("matches a linked row by its whole first field or a padded name, never adding a twin", () => {
    const link = "[ABC-12](https://example.com/i/12)"
    const text = block(`${link} | 40 | Fixing the export | 2:00 pm | active`, ROWS[2]!)
    for (const name of [link, " ABC-12 "])
      expect(progressRow(text, { name, pct: 100 })).toEqual({
        ok: true,
        text: block(`${link} | 100 | Fixing the export | 2:00 pm | active`, ROWS[2]!),
      })
  })

  test("reads a fence by its first word, as progressRefusal does", () => {
    const text = ["```progress extra", ROWS[0]!, "```"].join("\n")
    expect(progressRow(text, { name: "Mac reads", pct: 90 })).toEqual({
      ok: true,
      text: ["```progress extra", "Mac reads | 90 | Reads every Mac | 9:10 pm", "```"].join("\n"),
    })
  })

  test("refuses a change on an existing row that names no field", () => {
    expect(progressRow(block(...ROWS), { name: "Sign-in" })).toEqual({
      ok: false,
      refusal: expect.stringContaining("needs a field to change"),
    })
  })

  test("edits the first progress block alone", () => {
    const after = `${block(
      ROWS[0]!,
      "Yard channel | 70 | Posts land in the channel | 1:00 am | active",
      ROWS[2]!,
    )}\n\n${block("Ledger | 0 | Waits | 5:00 pm")}`
    expect(
      progressRow(`${block(...ROWS)}\n\n${block("Ledger | 0 | Waits | 5:00 pm")}`, {
        name: "Yard channel",
        pct: 70,
      }),
    ).toEqual({ ok: true, text: after })
  })

  test("refuses a card with no progress block", () => {
    expect(progressRow("# Hi\n\n- One line.\n", { name: "Yard channel", pct: 70 })).toEqual({
      ok: false,
      refusal: expect.stringContaining("this card holds no progress block"),
    })
  })

  test("refuses a block that does not read, in the words ask edit uses", () => {
    expect(progressRow(block("B | 20 | no eta"), { name: "B", pct: 1 })).toEqual({
      ok: false,
      refusal: expect.stringContaining("progress block 1, line 1, holds 3 fields, not 4 or 5"),
    })
  })

  test("refuses a name two rows share", () => {
    const text = block(
      "Yard channel | 40 | Posts land | 1:00 am",
      "Yard channel | 0 | Waits | 3:00 am",
    )
    expect(progressRow(text, { name: "Yard channel", pct: 70 })).toEqual({
      ok: false,
      refusal: expect.stringContaining('two rows are named "Yard channel"'),
    })
  })

  test("refuses a pipe or a line break in a value", () => {
    for (const change of [
      { name: "A|b", pct: 1 },
      { name: "Yard channel", words: "Posts | land" },
      { eta: "2:00\npm", name: "Yard channel" },
    ])
      expect(progressRow(block(...ROWS), change)).toEqual({
        ok: false,
        refusal: expect.stringContaining("holds a | or a line break"),
      })
  })

  test("refuses a drop of a name no row holds", () => {
    expect(progressRow(block(...ROWS), { drop: true, name: "Ledger" })).toEqual({
      ok: false,
      refusal: expect.stringContaining('no row is named "Ledger"'),
    })
  })

  test("refuses the drop of a block's last row", () => {
    expect(
      progressRow(block("Yard channel | 40 | Posts land | 1:00 am"), {
        drop: true,
        name: "Yard channel",
      }),
    ).toEqual({
      ok: false,
      refusal: expect.stringContaining("no line left"),
    })
  })

  test("refuses an added row that names no percent, words or ETA", () => {
    for (const change of [
      { name: "Ledger", words: "Writes it" },
      { name: "Ledger", pct: 10 },
      { eta: "2:00 am", name: "Ledger" },
    ])
      expect(progressRow(block(...ROWS), change)).toEqual({
        ok: false,
        refusal: expect.stringContaining("a new row needs a percent, what's going on and an ETA"),
      })
  })
})

describe("uiRefusal", () => {
  const update = (text: string) => ({ kind: "update", preview: { outcome: "merged", text } })
  const block = (...json: string[]) => ["```ui", ...json, "```", "", "- One line."].join("\n")

  test("passes a good steps and progress spec, and a plain prose or progress card, on an ask and an update", () => {
    const steps = block(
      JSON.stringify({ type: "steps", steps: [{ label: "Write it", status: "done" }] }),
    )
    expect(uiRefusal(ask(steps))).toBeNull()
    expect(uiRefusal(update(steps))).toBeNull()

    const progress = block(
      JSON.stringify({
        type: "progress",
        items: [{ name: "Sign-in", on: "Login", percent: 40, state: "active" }],
      }),
    )
    expect(uiRefusal(ask(progress))).toBeNull()
    expect(uiRefusal(update(progress))).toBeNull()

    // a ```progress block is not a ui block, so it passes, and a block that does not parse is refused
    expect(uiRefusal(ask("```progress\nA | 100 | done\n```"))).toBeNull()
    expect(uiRefusal(ask("```ui\n{ not json\n```"))).toContain("no JSON")
  })

  test("names the first bad block's type, prop, percent, or status, on an ask and an edit's update", () => {
    expect(uiRefusal(ask(block(JSON.stringify({ type: "bogus" }))))).toContain(
      'ui block 1 holds an unknown type "bogus"',
    )

    expect(
      uiRefusal(
        update(
          block(
            JSON.stringify({
              type: "steps",
              steps: [{ label: "Write it", status: "done", bogus: true }],
            }),
          ),
        ),
      ),
    ).toContain('step 1 has an unknown prop "bogus"')

    expect(
      uiRefusal(
        ask(
          block(
            JSON.stringify({
              type: "progress",
              items: [{ name: "Sign-in", on: "Login", percent: 40, bogus: true }],
            }),
          ),
        ),
      ),
    ).toContain('line 1 has an unknown prop "bogus"')

    expect(
      uiRefusal(
        update(
          block(
            JSON.stringify({
              type: "progress",
              items: [{ name: "Sign-in", on: "Login", percent: 140 }],
            }),
          ),
        ),
      ),
    ).toContain("line 1 has a percent outside 0 to 100")

    expect(
      uiRefusal(
        ask(
          block(
            JSON.stringify({
              type: "steps",
              steps: [{ label: "Write it", status: "nope" }],
            }),
          ),
        ),
      ),
    ).toContain('step 1 has an unknown status "nope"')
  })

  test("refuses a progress line's state the shorthand refuses, naming it, before the card posts (PG-2722)", () => {
    expect(
      uiRefusal(
        ask(
          block(
            JSON.stringify({
              type: "progress",
              items: [{ name: "a", on: "b", percent: 50, state: "actve" }],
            }),
          ),
        ),
      ),
    ).toContain('line 1 has the state "actve", not active, done, held or waiting')
  })

  test("names the bad block by its place among the card's ui blocks (PG-2722)", () => {
    const good = JSON.stringify({ type: "steps", steps: [{ label: "a", status: "done" }] })
    expect(uiRefusal(ask(block(JSON.stringify({ type: "bogus" }))))).toBe(
      'ui block 1 holds an unknown type "bogus", one of progress or steps',
    )
    expect(uiRefusal(ask([block(good), block('{"type":"progress"}')].join("\n")))).toBe(
      "ui block 2's items is missing or not a list",
    )
    expect(
      uiRefusal(update(block('{"type":"steps","steps":[{"label":"a","status":"nope"}]}'))),
    ).toBe(
      'ui block 1, step 1 has an unknown status "nope", one of approval, done, fixing, gated, parked, ready, waiting or working',
    )
  })
})

describe("isDispatcher", () => {
  test("reads the dispatcher from a roster name, a set name, or the second slot, never another kind", () => {
    expect(isDispatcher("dispatcher")).toBe(true)
    expect(isDispatcher("b7k2mq-dispatcher")).toBe(true)
    expect(isDispatcher("dispatcher-2")).toBe(true)
    expect(isDispatcher("builder")).toBe(false)
    expect(isDispatcher("worker-envy")).toBe(false)
    expect(isDispatcher("")).toBe(false)
    expect(isDispatcher(null)).toBe(false)
  })
})

describe("progressCardRefusal", () => {
  const update = (text: string, title = "Job", from = "dispatcher") => ({
    from,
    kind: "update",
    preview: { outcome: "finding", text },
    title,
  })
  const ask = (text: string, from = "dispatcher") => ({
    from,
    preview: { text, type: "ask" },
    title: "Job",
  })
  const block = (...lines: string[]) =>
    ["```progress", ...lines, "```", "", "- One step landed."].join("\n")

  test("passes a card with no progress block, from any poster", () => {
    expect(progressCardRefusal(update("The job is done."), null)).toBeNull()
    expect(progressCardRefusal(update("The job is done."), { ref: 5, title: "Job" })).toBeNull()
    expect(
      progressCardRefusal(ask("The job is done.", "worker-envy"), { ref: 5, title: "Job" }),
    ).toBeNull()
  })

  test("passes the dispatcher's first card, then a twin of the open one (same title) still edits (PG-2720)", () => {
    expect(
      progressCardRefusal(update(block("Mac reads | 100 | done | 9:10 pm"), "Job"), null),
    ).toBeNull()
    expect(
      progressCardRefusal(update(block("Mac reads | 100 | done | 9:10 pm"), "Job"), {
        ref: 5,
        title: "Job",
      }),
    ).toBeNull()
  })

  test("refuses the dispatcher's second card, a different title, naming the open one", () => {
    const refusal = progressCardRefusal(update(block("Yard reads | 40 | x | 1:00 pm"), "Other"), {
      ref: 5,
      title: "Job",
    })
    expect(refusal).toContain("#i5")
    expect(refusal).toContain(
      "add this job as a row on it with `playground ask row #i5 <name> --pct N",
    )
    expect(refusal).toContain('post under its title, "Job"')
  })

  test("refuses a non-dispatcher's progress card, naming the open card when one is open", () => {
    const refusal = progressCardRefusal(
      update(block("Yard reads | 40 | x | 1:00 pm"), "Job", "worker-envy"),
      { ref: 5, title: "Job" },
    )
    expect(refusal).toContain("#i5")
    expect(refusal).toContain("not one a poster may start")
    expect(refusal).toContain(
      "put its progress on your roster row, or, as a manager, send it up the chain, for the dispatcher to add as a row on",
    )
  })

  test("refuses a non-dispatcher's progress card when no card is open, and says send it up the chain", () => {
    const refusal = progressCardRefusal(
      update(block("Yard reads | 40 | x | 1:00 pm"), "Job", "worker-envy"),
      null,
    )
    expect(refusal).toContain("not one a poster may start")
    expect(refusal).not.toContain("#i5")
    expect(refusal).toContain("not as its own card")
  })

  test("refuses a non-dispatcher's progress block on an ask, naming the open card", () => {
    const refusal = progressCardRefusal(
      ask(block("Yard reads | 40 | x | 1:00 pm"), "worker-envy"),
      {
        ref: 5,
        title: "Job",
      },
    )
    expect(refusal).toContain("#i5")
  })

  test("passes the daily ledger card, its title the ledger prefix or the prefix and a day, while the dispatcher's own card is open", () => {
    const open = { ref: 5, title: "Job" }
    const card = block("Mac reads | 40 | x | 1:00 pm")
    expect(progressCardRefusal(update(card, "Ledger: 20 Nov"), open, "Ledger")).toBeNull()
    expect(progressCardRefusal(update(card, "Ledger"), open, "Ledger")).toBeNull()
  })

  test("still refuses a second ordinary card from the dispatcher, and a ledger-titled card from any other poster", () => {
    const open = { ref: 5, title: "Job" }
    const card = block("Mac reads | 40 | x | 1:00 pm")
    expect(progressCardRefusal(update(card, "Other"), open, "Ledger")).toContain("#i5")
    expect(progressCardRefusal(update(card, "Ledgers"), open, "Ledger")).toContain("#i5")
    expect(
      progressCardRefusal(update(card, "Ledger: 20 Nov", "worker-envy"), open, "Ledger"),
    ).toContain("not one a poster may start")
  })
})

describe("isLedgerTitle", () => {
  test("is the prefix alone or the prefix, a colon and a space, then more", () => {
    expect(isLedgerTitle("Ledger", "Ledger")).toBe(true)
    expect(isLedgerTitle("Ledger: 20 Nov", "Ledger")).toBe(true)
    expect(isLedgerTitle("Ledgers", "Ledger")).toBe(false)
    expect(isLedgerTitle("Ledger:20 Nov", "Ledger")).toBe(false)
    expect(isLedgerTitle("The Ledger", "Ledger")).toBe(false)
  })
})

describe("inflightOf", () => {
  const item = (ref: number, title: string, from = "dispatcher") =>
    ({
      answer: null,
      from,
      kind: "update",
      preview: { outcome: "finding", text: "```progress\nMac reads | 40 | x | 1:00 pm\n```" },
      ref,
      title,
    }) as unknown as InboxItem

  test("skips the daily ledger card, so the dispatcher's own card behind it is the one in flight", () => {
    expect(inflightOf([item(9, "Ledger: 20 Nov"), item(5, "Job")], "Ledger")).toEqual({
      ref: 5,
      title: "Job",
    })
  })

  test("is null when the ledger card is the dispatcher's only progress card, another poster's card never counting", () => {
    expect(inflightOf([item(9, "Ledger"), item(7, "Job", "worker-envy")], "Ledger")).toBeNull()
  })

  test("with the ledger card open, the dispatcher's own next card posts, and a second one after it is refused", () => {
    const first = {
      from: "dispatcher",
      kind: "update",
      preview: { outcome: "finding", text: "```progress\nMac reads | 40 | x | 1:00 pm\n```" },
      title: "Job",
    }
    expect(
      progressCardRefusal(first, inflightOf([item(9, "Ledger")], "Ledger"), "Ledger"),
    ).toBeNull()
    const open = inflightOf([item(10, "Job"), item(9, "Ledger")], "Ledger")
    expect(progressCardRefusal({ ...first, title: "Other" }, open, "Ledger")).toContain("#i10")
  })

  const answered = (ref: number, answer: object) => ({ ...item(ref, "Job"), answer }) as InboxItem
  const next = {
    from: "dispatcher",
    kind: "update",
    preview: { outcome: "finding", text: "```progress\nYard reads | 40 | x | 1:00 pm\n```" },
    title: "Other",
  }

  test("is null when the dispatcher's only progress card is in Done, so a new card under another title posts", () => {
    const done = inflightOf([answered(5, { dismissedAt: "2026-11-18T10:00:00.000Z" })], "Ledger")
    expect(done).toBeNull()
    expect(progressCardRefusal(next, done, "Ledger")).toBeNull()
  })

  test("is null on a card the owner dismissed, and names an open card behind a Done one", () => {
    const at = "2026-11-18T10:00:00.000Z"
    expect(inflightOf([answered(5, { dismissed: true, dismissedAt: at })], "Ledger")).toBeNull()
    const open = inflightOf([answered(6, { dismissedAt: at }), item(5, "Job")], "Ledger")
    expect(open).toEqual({ ref: 5, title: "Job" })
    expect(progressCardRefusal(next, open, "Ledger")).toContain("#i5")
  })
})
