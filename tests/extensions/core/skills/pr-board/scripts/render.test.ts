import { expect, test } from "bun:test"

import type { Row } from "../../../../../../extensions/core/skills/pr-board/scripts/fetch"
import {
  build,
  etasOf,
  type Card,
  type Config,
  rabbitDone,
  refresh,
  square,
  width,
} from "../../../../../../extensions/core/skills/pr-board/scripts/render"
import { rabbitDone as readyReads } from "../../../../../../packages/scripts/src/pr-merge/reviewed"

const NOW = new Date("2026-12-12T00:00:00Z")
const CONFIG: Config = { later: [], never: [], repos: ["acme/app"], zone: "Asia/Kolkata" }

const row = (over: Partial<Row>): Row => ({
  base: "canary",
  code: 10,
  draft: false,
  head: `branch-${over.n ?? 1}`,
  last: "review 5/5",
  lastUrl: "https://github.com/acme/app/pull/1#issuecomment-1",
  merge: "CLEAN",
  n: 1,
  rabbit: null,
  repo: "acme/app",
  rollup: "SUCCESS",
  scored: true,
  tested: true,
  threads: 0,
  title: "feat: a change",
  updated: "2026-12-11T23:00:00Z",
  ...over,
})

const table = (card: Card): string[] => card.text.split("```")[1]!.trim().split("\n")

test("width counts an emoji as 2, a variation selector as 0 and an ellipsis as 1", () => {
  expect(width("ab")).toBe(2)
  expect(width("🟢 #1")).toBe(5)
  expect(width("⬛️ x")).toBe(4)
  expect(width("ab…")).toBe(3)
})

test("square marks the code size: 🟩 to 125, 🟨 to 250, 🟧 to 500, 🟥 over 500", () => {
  expect([0, 125, 126, 250, 251, 500, 501].map(square)).toEqual([
    "🟩",
    "🟩",
    "🟨",
    "🟨",
    "🟧",
    "🟧",
    "🟥",
  ])
})

test("the code and updated columns are only as wide as their widest value", () => {
  const card = build(
    {
      merged: [],
      rows: [row({ code: 12345, n: 1 }), row({ code: 7, n: 2 })],
      ship: null,
    },
    CONFIG,
    {},
    NOW,
  )
  const [head, , , first, second] = table(card)
  expect(head).toMatch(/⬛️  code  updated  last$/)
  expect(first).toContain("🟥 12345  4:30 am  review 5/5")
  expect(second).toContain("🟩     7  4:30 am  review 5/5")
})

test("every line holds to 72 columns, an emoji counted as 2", () => {
  const long = "feat: a title long enough to fill the what column and then some more"
  const card = build(
    {
      merged: [],
      rows: [
        row({ code: 1234567, last: "tester PASS", n: 12345, title: long }),
        row({ code: 3, n: 2, title: long, updated: "2026-12-05T10:00:00Z" }),
      ],
      ship: null,
    },
    CONFIG,
    {},
    NOW,
  )
  const lines = table(card)
  for (const line of lines) expect(width(line)).toBeLessThanOrEqual(72)
  expect(Math.max(...lines.map(width))).toBe(72)
})

test("only repos with a PR updated in the last 7 days are listed", () => {
  const card = build(
    {
      merged: [],
      rows: [
        row({ n: 1, repo: "acme/app", updated: "2026-12-05T01:00:00Z" }),
        row({ n: 2, repo: "outside/lib", updated: "2026-12-04T23:00:00Z" }),
      ],
      ship: null,
    },
    CONFIG,
    {},
    NOW,
  )
  expect(card.text).toContain("acme/app")
  expect(card.text).not.toContain("outside/lib")
})

test("the canary to main ship PR is hidden and every other author's PR is listed", () => {
  const card = build(
    {
      merged: [],
      rows: [row({ base: "main", head: "canary", n: 7 }), row({ n: 8, title: "fix: by anyone" })],
      ship: null,
    },
    CONFIG,
    {},
    NOW,
  )
  expect(card.text).not.toContain("#7")
  expect(card.text).toContain("#8")
})

test("each row takes its state, and later and never PRs move to their own groups", () => {
  const card = build(
    {
      merged: [],
      rows: [
        row({ n: 1 }),
        row({ draft: true, n: 2 }),
        row({ last: "review 3/5", n: 3, scored: false }),
        row({ n: 4, threads: 1 }),
        row({ n: 5 }),
        row({ n: 6 }),
        row({ merge: "DIRTY", n: 7 }),
        row({ n: 8, repo: "outside/lib", scored: false, tested: false }),
        row({ n: 9, rollup: "FAILURE" }),
      ],
      ship: null,
    },
    { ...CONFIG, later: ["acme/app#5"], never: ["acme/app#6"] },
    {},
    NOW,
  )
  const lines = table(card)
  const state = (n: number) => lines.find((line) => line.includes(`#${n} `))!.slice(0, 2)
  expect([1, 2, 3, 4, 5, 6, 7, 8, 9].map(state)).toEqual([
    "🟢",
    "📝",
    "🟠",
    "🟠",
    "💤",
    "🚫",
    "🟠",
    "🟢",
    "🟠",
  ])
  expect(lines.some((line) => line.includes("later") && line.endsWith("1 open"))).toBe(true)
  expect(lines.some((line) => line.includes("do not merge"))).toBe(true)
})

test("the notes hold the ready line, each ETA, the last ship, today's merges and the legend", () => {
  const card = build(
    {
      merged: [{ mergedAt: "2026-12-11T20:00:00Z", n: 40, repo: "acme/app" }],
      rows: [
        row({ n: 1, title: "feat: ready one" }),
        row({ draft: true, n: 2, title: "fix: draft" }),
      ],
      ship: {
        at: "2026-12-11T21:45:00Z",
        name: "v1.2.3",
        url: "https://github.com/acme/app/releases/tag/v1.2.3",
      },
    },
    CONFIG,
    { "acme/app#2": "2026-12-12T02:00:00Z" },
    NOW,
  )
  const notes = card.text.split("```")[2]!
  expect(notes).toContain("**Notes** (checked at {now})")
  expect(notes).toContain(
    "- 🟢 Ready on your word: [#1](https://github.com/acme/app/pull/1) ready one",
  )
  expect(notes).toContain("- 📝 [#2](https://github.com/acme/app/pull/2) draft: about 7:30 am")
  expect(notes).toContain(
    "- 🚀 Last ship: [v1.2.3](https://github.com/acme/app/releases/tag/v1.2.3), 3:15 am",
  )
  expect(notes).toContain("- ✅ Merged today: [#40](https://github.com/acme/app/pull/40)")
  expect(notes).toMatch(
    /\n_🟢 ready · 📝 draft · 🟠 in work · 💤 later · 🚫 do not merge · code 🟩 to 125 · 🟨 to 250 · 🟧 to 500 · 🟥 over 500 lines_\n?$/,
  )
})

test("an unchanged render skips ask edit, and a changed one edits once", async () => {
  const next = build({ merged: [], rows: [row({ n: 1 })], ship: null }, CONFIG, {}, NOW)
  const live: Card = { ...next, text: next.text.replace("{now}", "5:28 am IST") }
  const edits: Card[] = []
  const edit = async (card: Card) => {
    edits.push(card)
  }
  expect(await refresh(next, live, edit)).toBe("unchanged")
  expect(edits).toEqual([])
  const moved = build({ merged: [], rows: [row({ n: 1, code: 300 })], ship: null }, CONFIG, {}, NOW)
  expect(await refresh(moved, live, edit)).toBe("edited")
  expect(edits).toEqual([moved])
})

test("a live card whose text the Inbox trimmed of its final newline reads unchanged", async () => {
  const next = build({ merged: [], rows: [row({ n: 1 })], ship: null }, CONFIG, {}, NOW)
  const live: Card = { ...next, text: next.text.replace("{now}", "5:28 am IST").trimEnd() }
  const edits: Card[] = []
  expect(await refresh(next, live, async (card) => void edits.push(card))).toBe("unchanged")
  expect(edits).toEqual([])
})

test("etasOf takes each live row's ETA for every PR it holds through pr or prs", () => {
  expect(
    etasOf({
      agents: [
        {
          eta: "2026-12-12T02:00:00Z",
          pr: "https://github.com/acme/app/pull/1",
          prs: ["https://github.com/acme/app/pull/2", "https://github.com/acme/site/pull/3"],
          status: "working",
        },
        { eta: "2026-12-12T03:00:00Z", prs: ["https://github.com/acme/app/pull/4"] },
        { eta: "2026-12-12T04:00:00Z", pr: "https://github.com/acme/app/pull/5", status: "ended" },
        { pr: "https://github.com/acme/app/pull/6" },
      ],
    }),
  ).toEqual({
    "acme/app#1": "2026-12-12T02:00:00Z",
    "acme/app#2": "2026-12-12T02:00:00Z",
    "acme/app#4": "2026-12-12T03:00:00Z",
    "acme/site#3": "2026-12-12T02:00:00Z",
  })
})

test("one PR number in two repos links each row to its own PR", () => {
  const card = build(
    {
      merged: [],
      rows: [
        row({ n: 5, repo: "acme/app", title: "feat: app side" }),
        row({ n: 5, repo: "acme/site", title: "feat: site side" }),
      ],
      ship: null,
    },
    { ...CONFIG, repos: ["acme/app", "acme/site"] },
    {},
    NOW,
  )
  const lines = table(card)
  for (const repo of ["acme/app", "acme/site"]) {
    const side = repo.split("/")[1]
    const line = lines.find((l) => l.includes(`${side} side`))!
    const [key, links] = Object.entries(card.links).find(
      ([k]) => line.includes(k) && k.startsWith("#5"),
    )!
    expect(key).toContain(`${side} side`)
    expect(links["#5"]).toBe(`https://github.com/${repo}/pull/5`)
  }
})

test("a row whose label starts another row's label anchors its links on its own line alone", () => {
  const card = build(
    {
      merged: [],
      rows: [
        row({ n: 5, repo: "acme/app", title: "fix: sync" }),
        row({ n: 5, repo: "acme/site", title: "fix: sync bug" }),
      ],
      ship: null,
    },
    { ...CONFIG, repos: ["acme/app", "acme/site"] },
    {},
    NOW,
  )
  const line = table(card).find((l) => l.includes("sync bug"))!
  expect(Object.keys(card.links).filter((k) => line.includes(k))).toHaveLength(1)
})

test("a board of 70 rows keeps its links within ask's cap of 200, every row's number still linked", () => {
  const rows = Array.from({ length: 70 }, (_, i) =>
    row({ n: i + 1, repo: `acme/r${i % 7}`, title: `feat: change ${i + 1}` }),
  )
  const card = build({ merged: [], rows, ship: null }, CONFIG, {}, NOW)
  const total = Object.values(card.links).reduce((sum, map) => sum + Object.keys(map).length, 0)
  expect(total).toBeLessThanOrEqual(200)
  for (let n = 1; n <= 70; n++)
    expect(Object.values(card.links).some((map) => map[`#${n}`]?.endsWith(`/pull/${n}`))).toBe(true)
})

// CodeRabbit's status is a success whatever its text says, so a skipped or rate-limited review read as green (#3604).
test("a row whose CodeRabbit text is no finished review is in work", () => {
  const card = build(
    {
      merged: [],
      rows: [
        row({ n: 1, rabbit: "Review completed" }),
        row({ n: 2, rabbit: "Review skipped" }),
        row({ n: 3, rabbit: "Review rate limited" }),
        row({ n: 4, rabbit: "Path filters excluded 3 files from this review" }),
        row({ n: 5, rabbit: null }),
      ],
      ship: null,
    },
    CONFIG,
    {},
    NOW,
  )
  const lines = table(card)
  const state = (n: number) => lines.find((line) => line.includes(`#${n} `))!.slice(0, 2)
  expect([1, 2, 3, 4, 5].map(state)).toEqual(["🟢", "🟠", "🟠", "🟢", "🟢"])
})

// A skill's script imports nothing outside its folder, so the board keeps its own copy of pr:ready's reading.
test.each([
  "Review completed",
  "Path filters excluded 1 file from this review",
  "Review skipped",
  "Review skipped: bot user not eligible for review",
  "Review rate limited",
  "Review in progress",
  "",
])("the board reads %p as pr:ready does", (text) => {
  expect(rabbitDone(text)).toBe(readyReads(text))
})
