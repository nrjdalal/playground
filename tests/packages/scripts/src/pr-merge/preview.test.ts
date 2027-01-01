import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"

import { approvedWords } from "../../../../../api/hono/src/lib/dashboard/approved-words"
import {
  gatesOf,
  type Comment,
  type PrFacts,
} from "../../../../../packages/scripts/src/pr-merge/gates"
import type { InboxItem } from "../../../../../packages/scripts/src/pr-merge/inbox-card"
import { runGit, type Run } from "../../../../../packages/scripts/src/pr-merge/merge"
import {
  previewLine,
  previewOf,
  sameAt,
  visibleFiles,
} from "../../../../../packages/scripts/src/pr-merge/preview"
import { SKILL_BODY } from "./bodies"
import "./scratch-config"
import { greenChecks } from "./suite"

const HEAD = "69a6a4c5e6caf46c4abda6a89de4ce6f3b309e88"
const SHOT = "5740ceaa347f9c0f4e5a2f109f433e7838468b1f"
const REPO = "acme/factory"
const ID = "5f0c2a7e-3b1d-4c8e-9a6f-2d4b8e1c7a90"
const PAGE = "web/next/src/app/page.tsx"

let clock = 0
const said = (body: string): Comment => ({
  author: "acme",
  body,
  createdAt: new Date(Date.UTC(2026, 11, 22, 19, 0, clock++)).toISOString(),
})
const tested = (rest: string, sha = HEAD, word = "PASS") =>
  said(`## TesterBot · ${word} at ${sha.slice(0, 7)} · ${rest}`)
const reviewed = said(`## ReviewBot · round 1: 5/5 at ${HEAD.slice(0, 7)} · 0 blocking`)

const link = (n: number) => `https://github.com/${REPO}/pull/${n}`
// The dispatcher's card for PR 12, or for a batch, as playground ask get prints it once the owner has picked a row, its answer keeping the words it was given to.
const proven = (item: InboxItem): InboxItem => ({
  ...item,
  answer: item.answer && {
    words: approvedWords({ preview: item.preview!, title: item.title! }),
    ...item.answer,
  },
})
const card = (patch: Partial<InboxItem> = {}): InboxItem =>
  proven({
    answer: { at: "2026-12-22T19:30:00.000Z", choice: "approve", option: 0 },
    from: "dispatcher",
    id: ID,
    kind: "decision",
    preview: {
      options: [{ label: "Merge #12 as shown" }],
      text: `The new page.\n\n- ${link(12)} at ${SHOT}`,
      type: "ask",
    },
    status: "approved",
    title: "Merge the new page?",
    ...patch,
  })
const asked = (labels: string[], text: string, option = 0): InboxItem =>
  card({
    answer: { choice: "approve", option },
    preview: { options: labels.map((label) => ({ label })), text, type: "ask" },
  })

const withLine = (line: string) => `${SKILL_BODY}\n${line}\n`
const CARD_LINE = previewLine(SHOT, `Inbox ${ID}`)
const SAME_LINE = previewLine(HEAD, "no visible change")

const facts = (patch: Partial<PrFacts> = {}): PrFacts => ({
  aheadBy: 0,
  author: "acme",
  base: "canary",
  body: withLine(CARD_LINE),
  canary: "6f3db1ea4cb7ea4072e0d5454da0026c89635cab",
  checks: greenChecks(),
  comments: [reviewed, tested("both shots attached")],
  draft: false,
  files: [PAGE],
  head: HEAD,
  held: null,
  lost: [],
  reverted: [],
  mergeTree: "1bd05088cad7c561f74d8912abe76184760003d9",
  n: 12,
  owner: "acme",
  state: "OPEN",
  ...patch,
})
const gate = (patch: Partial<PrFacts> = {}) =>
  gatesOf(facts(patch)).find((g) => g.name === "preview")
const onCard = (
  item: InboxItem | string,
  { n = 12, same = true }: { n?: number; same?: boolean | string } = {},
) => gate({ n, preview: { card: item, dispatcher: "dispatcher", repo: REPO, same } })

// a visible web change once merged on its review, its checks and its tester alone, so the owner first saw it live (PG-3949).
describe("the preview gate holds a visible web change for the owner's yes", () => {
  test("a visible diff with no line in its body refuses, naming the missing preview and both lines", () => {
    const refused = gate({ body: SKILL_BODY })
    expect(refused?.ok).toBe(false)
    expect(refused?.detail).toContain(`no "${previewLine(HEAD, "Inbox <id>")}" line`)
    expect(refused?.detail).toContain(SAME_LINE)
  })

  test("a yes kept when files counted by their ids still passes (#4512)", () => {
    const shot = { id: "a.png", kind: "image", name: "after.png", sha256: "a".repeat(64) }
    const preview = { ...card().preview, attachments: [shot] }
    const words = "d65b65afed7f655529b558f63b5a65520d8fd6e8db5eb72c34f894cc0d7d4cdd"
    expect(onCard(card({ answer: { choice: "approve", option: 0, words }, preview }))?.ok).toBe(
      true,
    )
  })

  test("a card the owner approved passes, naming it", () => {
    expect(onCard(card())).toEqual({
      detail: `the owner approved it on Inbox ${ID}`,
      name: "preview",
      ok: true,
    })
  })

  test("a yes given on WhatsApp is read as any other pick", () => {
    expect(onCard(card({ answer: { choice: "approve", option: 0, via: "whatsapp" } }))?.ok).toBe(
      true,
    )
  })

  test.each([
    ["still open", { answer: undefined, status: "open" }, "reads open, not approved"],
    ["denied", { answer: { choice: "deny" }, status: "denied" }, "reads denied, not approved"],
    [
      "dismissed by the owner",
      { answer: { choice: "dismiss", dismissed: true }, status: "done" },
      "reads done, not approved",
    ],
    [
      "closed by a session's settle",
      { answer: { by: "dispatcher", choice: "settled" }, status: "done" },
      "reads done, not approved",
    ],
    [
      "approved in the owner's own words",
      { answer: { choice: "edit", editedText: "merge it" } },
      "was approved by edit, whose own words name no row",
    ],
    [
      "answered on a Dashboard that keeps no record of its words",
      { answer: { choice: "approve", option: 0, words: undefined } },
      "does not record what the owner approved, so an edit since would not show",
    ],
    [
      "approved on WhatsApp with no record of the version it showed",
      { answer: { choice: "approve", option: 0, via: "whatsapp", words: undefined } },
      "post a new card and have it approved in the Inbox",
    ],
    ["posted by another session", { from: "builder" }, "is from builder, not dispatcher"],
  ] as [string, Partial<InboxItem>, string][])("a card %s refuses", (_, patch, why) => {
    expect(onCard(card(patch))).toMatchObject({ detail: expect.stringContaining(why), ok: false })
  })

  // an older Dashboard's edit leaves no mark of its own, so the gate reads the card itself against what the yes was given to
  test("a card edited after its yes refuses, its title, its text, a row or a picture swapped under one name alike", () => {
    const files = (id: string) => [{ id, name: "after.png" }]
    const shown = card({ preview: { ...card().preview, attachments: files("one") } as never })
    expect(onCard(shown)?.ok).toBe(true)
    for (const edited of [
      { title: "Merge the other page?" },
      { preview: { ...shown.preview, text: `${shown.preview?.text}\nAnd more.` } },
      { preview: { ...shown.preview, options: [{ label: "Merge #12, #13 as shown" }] } },
      { preview: { ...shown.preview, attachments: files("two") } },
    ] as Partial<InboxItem>[])
      expect(onCard({ ...shown, ...edited })).toMatchObject({
        detail: `Inbox ${ID} was edited after the owner's yes: post a new card`,
        ok: false,
      })
  })

  test("an Inbox that does not answer refuses, saying so", () => {
    expect(onCard("playground ask get exited 1: the Dashboard is down")).toMatchObject({
      detail: `Inbox ${ID} did not read (playground ask get exited 1: the Dashboard is down)`,
      ok: false,
    })
    expect(gate()).toMatchObject({ detail: `Inbox ${ID} was not read`, ok: false })
  })

  // playground ask reads the Inbox of the machine it runs on, so a PR built on a second machine merges from the one holding its card
  test("a card this machine's Inbox does not hold refuses, naming the machine to merge from", () => {
    const missing = `playground ask get ${ID} exited 1: ask: no inbox item ${ID}`
    expect(onCard(missing)).toEqual({
      detail: `Inbox ${ID} is not in this machine's Inbox: merge from the machine whose Dashboard holds the card, or correct the id in the body (${missing})`,
      name: "preview",
      ok: false,
    })
  })

  test("a card for another PR refuses, a number that only starts with this one's included", () => {
    const other = asked(["Merge #123 as shown"], `- ${link(123)} at ${SHOT}`)
    expect(onCard(other)?.detail).toBe(
      `Inbox ${ID} names no ${link(12)} with ${SHOT} on one line of its text; Inbox ${ID} approved option 0 "Merge #123 as shown", not "Merge #12 as shown"`,
    )
  })

  const batch = `- ${link(12)} at ${SHOT}\n- ${link(13)} at ${HEAD}`
  test("a batch card passes each PR its picked row and its text both name", () => {
    const both = asked(["Merge #12, #13 as shown", "Merge #13 as shown"], batch)
    expect(onCard(both)?.ok).toBe(true)
    // the second row, for part of the batch, leaves the other PR out
    const part = asked(["Merge #12, #13 as shown", "Merge #13 as shown"], batch, 1)
    expect(onCard(part)).toMatchObject({
      detail: `Inbox ${ID} approved option 1 "Merge #13 as shown", not "Merge #12 as shown"`,
      ok: false,
    })
  })

  test("a PR in the text but not in the row refuses, and one in the row but not in the text", () => {
    expect(onCard(asked(["Merge #13 as shown"], batch))?.ok).toBe(false)
    expect(onCard(asked(["Merge #12, #13 as shown"], `- ${link(13)} at ${HEAD}`))).toMatchObject({
      detail: expect.stringContaining(`names no ${link(12)}`),
      ok: false,
    })
  })

  test("a sha beside another PR's link refuses, since a batch's shots are each their own PR's", () => {
    const swapped = `- ${link(12)} at ${HEAD}\n- ${link(13)} at ${SHOT}`
    expect(onCard(asked(["Merge #12, #13 as shown"], swapped))?.ok).toBe(false)
  })

  test("a row that ends (Recommended), as playground ask tells its poster to end a pick, passes", () => {
    for (const label of ["Merge #12 as shown", "Merge #12, #13 as shown"])
      expect(onCard(asked([`${label} (Recommended)`], batch))?.ok).toBe(true)
  })

  test("a row in any other words refuses", () => {
    for (const label of [
      "Merge #12",
      "Do not merge #12 as shown",
      "Merge #12 as shown later",
      "Merge #12 as shown (Recommended) later",
      "Merge #12 as shown (Risky)",
    ])
      expect(onCard(asked([label], batch))?.ok).toBe(false)
  })

  test("a visible file changed since the shots refuses and asks for new ones, and a failed read says why", () => {
    expect(onCard(card(), { same: false })).toMatchObject({
      detail: expect.stringContaining("take new shots and post a new card"),
      ok: false,
    })
    expect(onCard(card(), { same: "git merge-base exited 128" })).toMatchObject({
      detail: expect.stringContaining("could not be read: git merge-base exited 128"),
      ok: false,
    })
  })

  test("two UI preview lines refuse, since they could name two answers", () => {
    expect(gate({ body: withLine(`${CARD_LINE}\n${SAME_LINE}`) })?.detail).toContain(
      "holds 2 UI preview lines",
    )
  })
})

describe("the preview gate takes no visible change on the tester's word alone", () => {
  const body = withLine(SAME_LINE)

  test("the line passes with a PASS at the head that says the same", () => {
    expect(gate({ body, comments: [reviewed, tested("no visible change")] })?.ok).toBe(true)
  })

  test.each([
    ["no verdict", []],
    ["a plain PASS", [tested("both shots attached")]],
    ["a PASS that adds a but", [tested("no visible change but the header moved")]],
    ["a FAIL", [tested("no visible change", HEAD, "FAIL")]],
    ["a PASS at an older head", [tested("no visible change", SHOT)]],
  ])("the line with %s refuses", (_, verdicts) => {
    expect(gate({ body, comments: [reviewed, ...verdicts] })?.ok).toBe(false)
  })

  test("a line naming an older head refuses, though the PASS is at this one", () => {
    const old = withLine(previewLine(SHOT, "no visible change"))
    expect(gate({ body: old, comments: [reviewed, tested("no visible change")] })?.ok).toBe(false)
  })
})

describe("what counts as visible", () => {
  test("a changed docs page, a .ts file, a config and an API diff meet no preview gate", () => {
    for (const path of [
      "web/next/content/docs/setup.mdx",
      "web/next/src/lib/inbox.ts",
      "web/next/package.json",
      "api/hono/src/routers/inbox.ts",
      "packages/emails/src/welcome.tsx",
    ])
      expect(gate({ body: SKILL_BODY, files: [path] })).toBe(undefined)
  })

  test("a docs component, a style, an image, a font and a new docs page do", () => {
    const page = "web/next/content/docs/new.mdx"
    const files = [
      "web/next/src/components/docs/callout.tsx",
      "web/next/src/app/globals.css",
      "web/next/public/logo.svg",
      "web/next/public/fonts/inter.woff2",
      "web/next/content/docs/shot.png",
      page,
    ]
    expect(visibleFiles({ added: [page], files })).toEqual(files)
  })
})

// The yes covers what the card showed: the visible files' change, whatever canary or a test adds around it.
describe("sameAt compares the visible change at the card's sha and at the head", () => {
  const root = mkdtempSync(join(tmpdir(), "preview-gate-"))
  afterAll(() => rmSync(root, { force: true, recursive: true }))
  const git: Run = (args) => runGit(["-C", root, ...args])
  const must = async (...args: string[]) => {
    const { code, stderr, stdout } = await git(args)
    if (code !== 0) throw new Error(`git ${args.join(" ")}: ${stderr}`)
    return stdout.trim()
  }
  const commit = async (files: Record<string, Uint8Array | string>) => {
    for (const [path, content] of Object.entries(files)) {
      mkdirSync(dirname(join(root, path)), { recursive: true })
      writeFileSync(join(root, path), content)
    }
    await must("add", "-A")
    await must("commit", "-q", "--no-verify", "-m", "x")
    return must("rev-parse", "HEAD")
  }
  const lines = (last: string) =>
    [...Array.from({ length: 20 }, (_, k) => `line ${k}`), last, ""].join("\n")
  const png = (byte: number) => new Uint8Array([137, 80, 78, 71, 0, byte])
  const LOGO = "web/next/public/logo.png"
  const DOC = "web/next/content/docs/setup.mdx"

  let shot = ""
  beforeAll(async () => {
    await must("init", "-q", "-b", "canary")
    await must("config", "user.email", "t@example.com")
    await must("config", "user.name", "t")
    await commit({ [DOC]: "old\n", [LOGO]: png(1), [PAGE]: lines("old") })
    await must("checkout", "-q", "-b", "pr")
    shot = await commit({ [LOGO]: png(2), [PAGE]: lines("new") })
  })

  test("a merge of canary, a test fix and a docs text edit keep the yes; a visible edit, an image, a new page and a dropped change do not", async () => {
    const same = async (sha: string) => sameAt(git, "canary", shot, sha)
    const reset = () => must("checkout", "-q", "-B", "pr", shot)
    expect(await same(shot)).toBe(true)

    await must("checkout", "-q", "canary")
    await commit({ [PAGE]: `first\n${lines("old")}`, "web/next/src/other.tsx": "x\n" })
    await must("checkout", "-q", "pr")
    await must("merge", "-q", "--no-edit", "canary")
    expect(await same(await must("rev-parse", "HEAD"))).toBe(true)
    expect(await same(await commit({ [DOC]: "new\n", "tests/a.test.ts": "x\n" }))).toBe(true)

    await reset()
    expect(await same(await commit({ [PAGE]: lines("newer") }))).toBe(false)
    await reset()
    expect(await same(await commit({ [LOGO]: png(3) }))).toBe(false)
    await reset()
    expect(await same(await commit({ "web/next/content/docs/new.mdx": "page\n" }))).toBe(false)
    await reset()
    expect(await same(await commit({ [LOGO]: png(1) }))).toBe(false)
  })

  test.each([
    ["a class name", '<p className="flexgap-2">Sign in</p>'],
    ["a visible text", '<p className="flex gap-2">Signin</p>'],
  ])("%s that differs by spaces alone loses the yes", async (_, edited) => {
    await must("checkout", "-q", "-B", "pr", shot)
    const spaced = await commit({ [PAGE]: lines('<p className="flex gap-2">Sign in</p>') })
    expect(await sameAt(git, "canary", spaced, spaced)).toBe(true)
    expect(await sameAt(git, "canary", spaced, await commit({ [PAGE]: lines(edited) }))).toBe(false)
  })

  test("a sha git cannot read answers why", async () => {
    expect(await sameAt(git, "canary", "0".repeat(40), "pr")).toMatch(/^git merge-base exited/)
  })
})

describe("previewOf reads the Inbox only for a visible diff whose body names a card", () => {
  const read = async (body: string, files: string[]) => {
    const calls: string[][] = []
    const ask: Run = async (args) => {
      calls.push(args)
      return { code: 1, stderr: "$ bun run ask\nask: no inbox item", stdout: "" }
    }
    const git: Run = async () => ({ code: 128, stderr: "no repo", stdout: "" })
    const preview = await previewOf(
      { body, canary: "c", files, head: HEAD },
      { ask, dispatcher: "dispatcher", git, repo: REPO },
    )
    return { calls, preview }
  }

  test("it hands the gate the card's read error and the git error, each in words", async () => {
    const { calls, preview } = await read(withLine(CARD_LINE), [PAGE])
    expect(calls).toEqual([["ask", "get", ID]])
    expect(preview).toEqual({
      card: `playground ask get ${ID} exited 1: ask: no inbox item`,
      dispatcher: "dispatcher",
      repo: REPO,
      same: "git merge-base exited 128: no repo",
    })
  })

  test("a diff with no visible file, or a body with no card, reads none", async () => {
    for (const [body, files] of [
      [withLine(CARD_LINE), ["AGENTS.md"]],
      [withLine(SAME_LINE), [PAGE]],
    ] as [string, string[]][])
      expect(await read(body, files)).toEqual({ calls: [], preview: undefined })
  })
})
