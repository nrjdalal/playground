import { describe, expect, test } from "bun:test"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import {
  answerOf,
  type Card,
  cardOf,
  goesOut,
  HIDDEN,
  oneEmoji,
  ownerCase,
  POLL_MAX,
  pollOf,
  redact,
  replyOf,
  termsOf,
  waitingLine,
  yesNoOf,
  waits,
} from "../../../../../packages/scripts/src/ops-wa/cards"
import { reposOf } from "../../../../../packages/scripts/src/trace-count/kinds"
import { originCheckout } from "../../../../machine"

// A made-up list for no-public-leak: none of its words is a real person, handle, company, channel or ticket key.
const LIST = {
  companies: ["Acmeworks"],
  handles: ["zed-handle"],
  linearKeys: ["ABC"],
  names: ["Quillon Barr"],
  slackIds: ["C0FAKE0001"],
}
// A stub origin list, the same on every machine, so the terms row names a made-up repo, not the running checkout's, which a clone with none lacks.
const REPOS = reposOf(
  { schemaVersion: 1, values: {} },
  originCheckout(mkdtempSync(join(tmpdir(), "pg-2616-origin")), "example-owner/example-repo"),
)

const TERMS = termsOf(LIST, REPOS)

const ask = (over: Partial<Card> = {}, preview: Partial<Card["preview"]> = {}): Card => ({
  answer: null,
  from: "builder",
  id: "00000000-0000-4000-8000-000000000012",
  kind: "decision",
  preview: { scope: "factory", text: "Merge the fix tonight?", type: "ask", ...preview },
  ref: 12,
  status: "open",
  title: "Merge tonight",
  ...over,
})

describe("which cards go to WhatsApp", () => {
  test("an open ask decision and an update from a factory session go", () => {
    expect(goesOut(ask(), TERMS)).toBe(true)
    expect(
      goesOut(ask({ kind: "update" }, { outcome: "merged", type: undefined } as never), TERMS),
    ).toBe(true)
    expect(goesOut(ask({ from: "k3m9px-worker" }), TERMS)).toBe(true)
  })

  // door 2: an allowlist, so every other kind stays in the Inbox whatever its words
  test.each([
    ["a delete decision", { preview: { type: "delete", what: "/tmp/x", why: "old" } }],
    ["a secret ask", { preview: { key: "FAKE_KEY", type: "secret" } }],
    ["a reveal card", { preview: { type: "reveal", why: "to read it" } }],
    ["a budget decision", { preview: { amount: "$5", type: "budget", why: "a run" } }],
    ["a ship decision", { preview: { sha: "abcdef1", type: "ship" } }],
    ["a schema decision", { preview: { shape: "a table", type: "schema" } }],
    ["a ticket decision", { preview: { team: "Core", title: "x", type: "ticket" } }],
    ["a slack decision", { preview: { text: "hi", to: "a thread", type: "slack" } }],
    ["a guard decision", { preview: { key: "jobs.opsWa", type: "guard" } }],
    ["a draft", { kind: "draft", preview: { text: "a reply", to: "a thread" } }],
    ["a multi-question ask", { preview: { questions: [{}, {}], text: "two", type: "ask" } }],
  ] as [string, Partial<Card>][])("%s stays in the Inbox", (_, over) => {
    expect(goesOut({ ...ask(), ...over } as Card, TERMS)).toBe(false)
  })

  // door 2, failing closed: the poster's scope says whose work it is, so a card goes only when it names the factory's
  test.each([
    ["no scope", { scope: undefined }],
    ["an org's scope, though its words hold no listed term", { scope: "zyx-org" }],
  ])("a card with %s stays", (_, preview) => {
    expect(goesOut(ask({}, preview), TERMS)).toBe(false)
    expect(goesOut(ask({ kind: "update" }, { ...preview, type: undefined }), TERMS)).toBe(false)
  })

  test("a card from a session that is no factory session's, as an org's own job posts, stays", () => {
    expect(goesOut(ask({ from: "acme-sync" }), TERMS)).toBe(false)
  })

  test("a card whose words hold an org's term stays, in its title, text or a choice", () => {
    expect(goesOut(ask({ title: "Acmeworks deploy" }), TERMS)).toBe(false)
    expect(goesOut(ask({}, { text: "for acmeworks" }), TERMS)).toBe(false)
    expect(
      goesOut(ask({}, { options: [{ label: "Ship Acmeworks" }, { label: "Hold" }] }), TERMS),
    ).toBe(false)
  })

  test("an answered card stays", () => {
    expect(goesOut(ask({ status: "approved" }), TERMS)).toBe(false)
  })
})

describe("which kept cards count as waiting", () => {
  const NOW = Date.parse("2026-11-11T03:00:00Z")
  test("an open card counts, one the owner replied to or put away until a later time does not", () => {
    expect(waits(ask(), NOW)).toBe(true)
    expect(waits(ask({ answer: { choice: "replied" } }), NOW)).toBe(false)
    expect(waits(ask({ answer: { snoozedUntil: "2026-11-12T00:00:00Z" } }), NOW)).toBe(false)
  })
  test("a put-away counts once its time passes, and an archived one only after a dismissal", () => {
    expect(waits(ask({ answer: { snoozedUntil: "2026-11-11T00:00:00Z" } }), NOW)).toBe(true)
    expect(waits(ask({ answer: { archivedAt: "2026-11-10T00:00:00Z" } }), NOW)).toBe(false)
    expect(
      waits(
        ask({
          answer: { archivedAt: "2026-11-10T00:00:00Z", dismissedAt: "2026-11-11T00:00:00Z" },
        }),
        NOW,
      ),
    ).toBe(true)
    expect(waits(ask({ status: "approved" }), NOW)).toBe(false)
  })
})

describe("the redactor", () => {
  test.each([
    ["a person's name", "ask Quillon Barr first"],
    ["a handle", "ping zed-handle"],
    ["a company term", "the Acmeworks build"],
    ["a Slack id", "see C0FAKE0001"],
    ["an email", "mail made.up@example.com"],
    ["a GitHub token", `token ghp_${"a".repeat(36)}`],
    ["a Slack token", "token xoxb-1234567890-fake"],
    ["an Anthropic key", `key sk-ant-${"b".repeat(24)}`],
    ["a URL with a password", "db postgres://user:pw@127.0.0.1/x"],
  ])("hides %s", (_, text) => {
    const said = redact(text, TERMS)
    expect(said).toContain(HIDDEN)
    expect(said).not.toBe(text)
  })

  test("hides a private key's whole block", () => {
    const said = redact(
      "-----BEGIN RSA PRIVATE KEY-----\nMIIfake\n-----END RSA PRIVATE KEY-----",
      TERMS,
    )
    expect(said).toBe(HIDDEN)
  })

  test("leaves plain factory status as it is", () => {
    expect(redact("#1828 merged; the suite is green", TERMS)).toBe(
      "#1828 merged; the suite is green",
    )
  })

  test("keeps a tracker id and hides an email in the same card", () => {
    const { text } = cardOf(
      ask({ title: "Claim ABC-123" }, { text: "Mail made.up@example.com about ABC-123?" }),
      TERMS,
    )
    expect(text).toContain("claim ABC-123")
    expect(text).toContain(`mail ${HIDDEN} about ABC-123?`)
    expect(text).not.toContain("made.up@example.com")
  })
})

describe("a card as WhatsApp shows it", () => {
  test("a yes or no ask: its title and words, and apart from them two numbered lines naming its id, since its poll holds the choices (PG-3319)", () => {
    const { replies, rows, text } = cardOf(ask({}, { approve: "Merge it", deny: "Hold it" }), TERMS)
    expect(text).toBe("merge tonight\nmerge the fix tonight?")
    expect(replies).toBe("reply 1 #i12 to merge it\nreply 2 #i12 to hold it")
    expect(rows).toEqual([
      { go: true, label: "merge it" },
      { go: false, label: "hold it" },
    ])
  })

  test("a lettered ask numbers each option, then None of these", () => {
    const { replies, text } = cardOf(
      ask({}, { options: [{ label: "Tonight" }, { label: "Tomorrow" }] }),
      TERMS,
    )
    expect(replies).toBe(
      "reply 1 #i12 to tonight\nreply 2 #i12 to tomorrow\nreply 3 #i12 to none of these",
    )
    expect(text).not.toContain("reply")
  })

  test("a card of more than POLL_MAX rows has no poll, so its text keeps every numbered line (PG-3319)", () => {
    const options = Array.from({ length: POLL_MAX }, (_, i) => ({ label: `Plan ${i + 1}` }))
    const { poll, replies, rows, text } = cardOf(ask({}, { options }), TERMS)
    expect(rows).toHaveLength(POLL_MAX + 1)
    expect(poll).toBeUndefined()
    expect(text).toBe(`merge tonight\nmerge the fix tonight?\n${replies}`)
    expect(text).toEndWith(`reply 12 #i12 to plan 12\nreply 13 #i12 to none of these`)
  })

  test("files stay in the Inbox, and the text says so", () => {
    expect(cardOf(ask({}, { attachments: [{}, {}] }), TERMS).text).toContain(
      "it holds 2 files: open it in the Inbox.",
    )
  })

  test("an update asks nothing and has no rows", () => {
    const card = cardOf(
      ask({ kind: "update", title: "#1828 merged" }, { text: "CI is green", type: undefined }),
      TERMS,
    )
    expect(card).toEqual({
      poll: undefined,
      replies: "#i12 is an update: it asks nothing.",
      rows: [],
      text: "#1828 merged\nCI is green\n#i12 is an update: it asks nothing.",
    })
  })

  test("the redactor runs over the rows too", () => {
    const { replies, rows, text } = cardOf(
      ask({}, { approve: "Tell Quillon Barr", deny: "Hold" }),
      TERMS,
    )
    expect(rows[0]!.label).toBe(`tell ${HIDDEN}`)
    expect(text).not.toContain("Quillon")
    expect(replies).toBe(`reply 1 #i12 to tell ${HIDDEN}\nreply 2 #i12 to hold`)
  })

  test("its poll names the card's id and redacted title, one numbered option per row, and fits WhatsApp's 2 to 12 options (#2752)", () => {
    const { poll } = cardOf(
      ask({ title: "Tell Quillon Barr?" }, { approve: "Merge it", deny: "Hold it" }),
      TERMS,
    )
    expect(poll).toEqual({
      name: `#i12 tell ${HIDDEN}?`,
      values: ["1. merge it", "2. hold it"],
    })
    const row = (label: string) => ({ go: true, label })
    expect(pollOf(3, "x", [row("only")])).toBeUndefined()
    expect(
      pollOf(
        3,
        "x",
        Array.from({ length: 13 }, (_, i) => row(`r${i}`)),
      ),
    ).toBeUndefined()
    expect(pollOf(3, "x", [row("same"), row("same")])!.values).toEqual(["1. same", "2. same"])
  })

  test("the waiting part names each kept card by its #iN and its title, in the owner's casing, with no emoji (PG-3888)", () => {
    const titled = (...titles: string[]) => titles.map((title, i) => ({ ref: 12 + i, title }))
    expect(waitingLine(titled("Add the second number", "Merge #12?"), TERMS)).toBe(
      "2 in the Inbox: #i12 add the second number, #i13 merge #12?",
    )
    expect(waitingLine([], TERMS)).toBe("")
  })

  test("past 5 cards it names 5, then counts the rest", () => {
    const seven = Array.from({ length: 7 }, (_, i) => ({ ref: 20 + i, title: `Card ${i + 1}` }))
    expect(waitingLine(seven, TERMS)).toBe(
      "7 in the Inbox: #i20 card 1, #i21 card 2, #i22 card 3, #i23 card 4, #i24 card 5, +2",
    )
  })

  test("a title's token or hide term reads [hidden], and a title holding a kept-back term shows only in the count, with no #iN", () => {
    const line = waitingLine(
      [
        { ref: 30, title: `Rotate ghp_${"a".repeat(36)}` },
        { ref: 31, title: "Ask Quillon Barr" },
        { ref: 32, title: "Acmeworks renewal" },
      ],
      TERMS,
    )
    expect(line).toBe("3 in the Inbox: #i30 rotate [hidden], #i31 ask [hidden], +1")
    expect(line).not.toContain("Acmeworks")
    expect(line).not.toContain("#i32")
    expect(waitingLine([{ ref: 32, title: "Acmeworks renewal" }], TERMS)).toBe("1 in the Inbox")
  })

  test("while the terms cannot be read, the count alone goes", () => {
    expect(
      waitingLine(
        [
          { ref: 1, title: "a" },
          { ref: 2, title: "b" },
        ],
        undefined,
      ),
    ).toBe("2 in the Inbox")
  })
})

describe("the owner's chat style (PG-3888)", () => {
  test.each([
    ["Merge the fix tonight? Then ship it.", "merge the fix tonight? then ship it."],
    [
      "I think GitHub is up. I'll ship. PR 12 is green.",
      "I think GitHub is up. I'll ship. PR 12 is green.",
    ],
    ["- Ship it\n- Hold\n1. Tonight", "- ship it\n- hold\n1. tonight"],
    ["Ask Ana about WhatsApp: Done", "ask Ana about WhatsApp: done"],
    ["✅ Merged", "✅ merged"],
    ["Merge it tonight? 🚀 It needs a restart.", "merge it tonight? 🚀 it needs a restart."],
    [
      "Run `Make` now. See https://example.com/Path",
      "run `Make` now. see https://example.com/Path",
    ],
  ])("%j reads lowercase but I, names, product names, code and links", (text, said) => {
    expect(ownerCase(text)).toBe(said)
  })

  test("a message keeps its first emoji alone", () => {
    expect(oneEmoji("✅ merged 🎉 and shipped 🚀 👍🏽")).toBe("✅ merged and shipped")
    expect(oneEmoji("no emoji here")).toBe("no emoji here")
  })

  test("a card keeps one emoji across its title, words and rows", () => {
    const { rows, text } = cardOf(
      ask({ title: "🚀 Ship it?" }, { approve: "🎉 Yes", deny: "Not now", text: "All green ✅" }),
      TERMS,
    )
    expect(text).toBe("🚀 ship it?\nall green")
    expect(rows.map((row) => row.label)).toEqual(["🎉 yes", "not now"])
  })

  test("a word the casing turns into a token's shape is hidden too", () => {
    const token = `Ghp_${"a".repeat(36)}`
    const { text } = cardOf(ask({}, { text: `Rotate it. ${token}` }), TERMS)
    expect(text).not.toContain("a".repeat(36))
  })
})

describe("a quoted yes or no (PG-3888)", () => {
  const go = (label: string) => ({ go: true, label })
  const stop = (label: string) => ({ go: false, label })

  test.each([
    ["yes", 0],
    ["Yes!", 0],
    [" NO. ", 1],
    ["no", 1],
  ])("%j on a card of one go and one no-go row picks row %d", (text, row) => {
    expect(yesNoOf(text, [go("merge it"), stop("hold it")])).toBe(row)
    expect(yesNoOf(text, [stop("hold it"), go("merge it")])).toBe(1 - row)
  })

  test("any other words, or a card of other rows, pick none", () => {
    expect(yesNoOf("yes please", [go("a"), stop("b")])).toBeUndefined()
    expect(yesNoOf("yes", [go("a"), go("b"), stop("none of these")])).toBeUndefined()
    expect(yesNoOf("yes", [go("a"), go("b")])).toBeUndefined()
  })
})

describe("reading a reply", () => {
  test.each([
    ["1 #i12", { number: 1, ref: 12 }],
    ["2#i12", { number: 2, ref: 12 }],
    ["#i12 2", { number: 2, ref: 12 }],
    [" 1 #I12 ", { number: 1, ref: 12 }],
    ["1", { number: 1 }],
    ["#i12", { ref: 12 }],
  ])("%s", (text, reply) => {
    expect(replyOf(text)).toEqual(reply)
  })

  test.each(["is #i12 merged?", "1 and 2", "status?", "#1828"])("%s is no card reply", (text) => {
    expect(replyOf(text)).toBeNull()
  })

  test("a go row approves, the place naming the option only when there are several, and the no-go row denies", () => {
    const yesNo = [
      { go: true, label: "Merge" },
      { go: false, label: "Hold" },
    ]
    expect(answerOf(yesNo, 0)).toEqual({ action: "approve" })
    expect(answerOf(yesNo, 1)).toEqual({ action: "deny" })
    const letters = [
      { go: true, label: "A" },
      { go: true, label: "B" },
      { go: false, label: "None" },
    ]
    expect(answerOf(letters, 1)).toEqual({ action: "approve", option: 1 })
    expect(answerOf(letters, 2)).toEqual({ action: "deny" })
  })
})

test("the repo list its origin rows read names the stub repo, so a clone with no origin still checks them", () => {
  expect(REPOS.public).toEqual(["example-owner/example-repo"])
})

describe("a multiSelect ask on WhatsApp (PG-3177)", () => {
  const several = ask(
    {},
    { multiSelect: true, options: [{ label: "Nudge Ana" }, { label: "Nudge Bo" }] },
  )

  test("its card's reply lines say several numbers pick more than one, apart from its text, and its poll takes several answers", () => {
    const { poll, replies, text, ticking } = cardOf(several, TERMS)
    expect(ticking).toBe(true)
    expect(text).toBe("merge tonight\nmerge the fix tonight?")
    expect(replies).toBe(
      "reply 1 #i12 to nudge Ana\nreply 2 #i12 to nudge Bo\nreply 3 #i12 to none of these\nreply several numbers, as 1 2 #i12, to pick more than one.",
    )
    expect(poll?.values).toEqual(["1. nudge Ana", "2. nudge Bo", "3. none of these"])
    expect(
      cardOf(ask({}, { options: [{ label: "A" }, { label: "B" }] }), TERMS),
    ).not.toHaveProperty("ticking")
  })

  test.each([
    ["1 3 #i12", { numbers: [1, 3], ref: 12 }],
    ["1,3 #i12", { numbers: [1, 3], ref: 12 }],
    ["#i12 1, 2, 3", { numbers: [1, 2, 3], ref: 12 }],
  ])("%s reads as several numbers for one card", (text, reply) => {
    expect(replyOf(text)).toEqual(reply)
  })

  test("several numbers with no card id are no card reply", () => {
    expect(replyOf("1 3")).toBeNull()
  })
})
