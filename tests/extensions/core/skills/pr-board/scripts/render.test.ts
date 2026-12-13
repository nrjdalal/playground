import { expect, test } from "bun:test"

import type { Row } from "../../../../../../extensions/core/skills/pr-board/scripts/fetch"
import {
  build,
  etasOf,
  type Card,
  type Config,
  refresh,
  square,
  width,
} from "../../../../../../extensions/core/skills/pr-board/scripts/render"

const NOW = new Date("2026-12-12T00:00:00Z")
const CONFIG: Config = {
  after: {},
  later: [],
  never: [],
  repos: ["acme/app"],
  zone: "Asia/Kolkata",
}

const row = (over: Partial<Row>): Row => ({
  base: "canary",
  code: 10,
  draft: false,
  fork: false,
  head: `branch-${over.n ?? 1}`,
  last: "review 5/5",
  lastUrl: "https://github.com/acme/app/pull/1#issuecomment-1",
  merge: "CLEAN",
  n: 1,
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

test("width counts an emoji as 2, a variation selector as 0, an ellipsis and a tree glyph as 1", () => {
  expect(width("├│└")).toBe(3)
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
    /\n_🟢 ready · 📝 draft · 🟠 in work · ⛓️ after another PR · 💤 later · 🚫 do not merge · code 🟩 to 125 · 🟨 to 250 · 🟧 to 500 · 🟥 over 500 lines_\n?$/,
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

test("a stacked PR sits under its parent with a tree glyph, a child's child one level deeper", () => {
  const long = "feat: a stacked change long enough to fill the what column"
  const card = build(
    {
      merged: [],
      rows: [
        row({ n: 14, updated: "2026-12-11T23:30:00Z" }),
        row({ head: "p", n: 10, title: long, updated: "2026-12-11T20:00:00Z" }),
        row({
          base: "p",
          code: 300,
          draft: true,
          head: "c1",
          n: 11,
          title: long,
          updated: "2026-12-11T23:50:00Z",
        }),
        row({ base: "c1", n: 12, title: long, updated: "2026-12-11T22:00:00Z" }),
        row({ base: "p", n: 13, title: long, updated: "2026-12-11T21:00:00Z" }),
      ],
      ship: null,
    },
    CONFIG,
    {},
    NOW,
  )
  const lines = table(card)
  const rows = lines.slice(3)
  expect(rows).toHaveLength(5)
  expect(rows[0]).toMatch(/#14  a change/)
  expect(rows[1]).toMatch(/#10  a stacked/)
  expect(rows[2]).toMatch(/^📝 +#11  ├ a stacked.*🟧  300  5:20 am  review 5\/5$/)
  expect(rows[3]).toMatch(/#12  │ └ a stacked/)
  expect(rows[4]).toMatch(/#13  └ a stacked/)
  for (const line of lines) expect(width(line)).toBeLessThanOrEqual(72)
})

test("a fork's head branch takes no PR under it, though it shares a base's name", () => {
  const card = build(
    {
      merged: [],
      rows: [
        row({ base: "canary", fork: true, head: "canary", n: 1, updated: "2026-12-11T20:00:00Z" }),
        row({ n: 2, updated: "2026-12-11T22:00:00Z" }),
      ],
      ship: null,
    },
    CONFIG,
    {},
    NOW,
  )
  const rows = table(card).slice(3)
  expect(rows[0]).toMatch(/#2  a change/)
  expect(rows[1]).toMatch(/#1  a change/)
})

test("a PR set to merge after another reads ⛓️ with its target in the what column and the ready line", () => {
  const card = build(
    {
      merged: [],
      rows: [row({ n: 1130, title: "feat: form pattern" }), row({ n: 1138, title: "fix: web" })],
      ship: null,
    },
    { ...CONFIG, after: { "acme/app#1130": "acme/app#1138" } },
    {},
    NOW,
  )
  const line = table(card).find((l) => l.includes("#1130"))!
  expect(line).toMatch(/^⛓️ +#1130  after #1138: form pattern/)
  expect(width(line)).toBeLessThanOrEqual(72)
  expect(card.text).toContain(
    "[#1130](https://github.com/acme/app/pull/1130) after [#1138](https://github.com/acme/app/pull/1138)",
  )
})

test("an after entry whose target has merged or closed drops away", () => {
  const card = build(
    { merged: [], rows: [row({ n: 1130, title: "feat: form pattern" })], ship: null },
    { ...CONFIG, after: { "acme/app#1130": "acme/app#1138" } },
    {},
    NOW,
  )
  const line = table(card).find((l) => l.includes("#1130"))!
  expect(line).toMatch(/^🟢 +#1130  form pattern/)
  expect(card.text).toContain("[#1130](https://github.com/acme/app/pull/1130) form pattern")
})

test("rows in a loop of parents still print once each, as a canary-into-feature PR makes", () => {
  const card = build(
    {
      merged: [],
      rows: [
        row({ base: "feat-x", head: "canary", n: 1 }),
        row({ base: "canary", head: "feat-x", n: 2 }),
        row({ n: 3 }),
        row({ n: 4 }),
      ],
      ship: null,
    },
    CONFIG,
    {},
    NOW,
  )
  const rows = table(card).slice(3)
  expect(rows).toHaveLength(4)
  for (const n of [1, 2, 3, 4]) expect(rows.filter((l) => l.includes(`#${n}  `))).toHaveLength(1)
})

test("a later PR in prBoard.after keeps 💤 and its own title, and an ETA note shows ⛓️", () => {
  const card = build(
    {
      merged: [],
      rows: [
        row({ n: 1, title: "feat: later one" }),
        row({ draft: true, n: 2, title: "feat: waiting one" }),
        row({ n: 3 }),
      ],
      ship: null,
    },
    {
      ...CONFIG,
      after: { "acme/app#1": "acme/app#3", "acme/app#2": "acme/app#3" },
      later: ["acme/app#1"],
    },
    { "acme/app#2": "2026-12-12T02:00:00Z" },
    NOW,
  )
  expect(table(card).find((l) => l.includes("#1  "))).toMatch(/^💤 +#1  later one/)
  expect(card.text).toContain(
    "- ⛓️ [#2](https://github.com/acme/app/pull/2) waiting one: about 7:30 am",
  )
})

test("prBoard.order numbers its open PRs with keycaps, closing up past a merged one, and leads the ready note in that order", () => {
  const long = "feat: a title long enough to fill the what column and then some more"
  const card = build(
    {
      merged: [],
      rows: [
        row({ code: 1234567, n: 1130, title: long, updated: "2026-12-11T23:00:00Z" }),
        row({ n: 1163, title: long, updated: "2026-12-11T20:00:00Z" }),
        row({ n: 5, title: "feat: plain", updated: "2026-12-11T21:00:00Z" }),
      ],
      ship: null,
    },
    { ...CONFIG, order: ["acme/app#1163", "acme/app#1138", "acme/app#1130"] },
    {},
    NOW,
  )
  const lines = table(card)
  expect(lines.find((l) => l.includes("#1163"))).toMatch(/^1️⃣ +#1163  a title/)
  expect(lines.find((l) => l.includes("#1130"))).toMatch(/^2️⃣ +#1130  a title/)
  expect(lines.find((l) => l.includes("#5 "))).toMatch(/^🟢 +#5  plain/)
  for (const line of lines) expect(width(line)).toBeLessThanOrEqual(72)
  expect(width("1️⃣ 🔟")).toBe(5)
  expect(card.text).toContain(
    "- 🟢 Ready on your word: 1️⃣ [#1163](https://github.com/acme/app/pull/1163) · 2️⃣ [#1130](https://github.com/acme/app/pull/1130) · [#5](https://github.com/acme/app/pull/5) plain",
  )
})
