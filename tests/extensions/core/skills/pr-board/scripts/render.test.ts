import { expect, test } from "bun:test"

import {
  countsOn,
  type Row,
  rowOf,
} from "../../../../../../extensions/core/skills/pr-board/scripts/fetch"
import {
  draftClear,
  mergeClear,
} from "../../../../../../extensions/core/skills/pr-board/scripts/go"
import {
  type Ask,
  asksOf,
  build,
  etasOf,
  readTasks,
  type Card,
  type Config,
  refresh,
  settingOr,
  square,
  width,
} from "../../../../../../extensions/core/skills/pr-board/scripts/render"

const NOW = new Date("2026-12-12T00:00:00Z")
const CONFIG: Config = {
  hide: [],
  later: [],
  manual: [],
  never: [],
  order: [],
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
  red: [],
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
      ships: [],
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
      ships: [],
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
      ships: [],
    },
    CONFIG,
    {},
    NOW,
  )
  expect(card.text).toContain("acme/app")
  expect(card.text).not.toContain("outside/lib")
})

test("a PR not updated in the last 7 days is left out of a listed repo, open, later and never rows alike", () => {
  const at = (n: number, days: number) =>
    row({ n, updated: new Date(NOW.getTime() - days * 24 * 3600_000).toISOString() })
  const card = build(
    { merged: [], rows: [at(1, 6), at(2, 8), at(3, 6), at(4, 8), at(5, 6), at(6, 8)], ships: [] },
    { ...CONFIG, later: ["acme/app#3", "acme/app#4"], never: ["acme/app#5", "acme/app#6"] },
    {},
    NOW,
  )
  expect(
    [
      ...table(card)
        .join("\n")
        .matchAll(/#(\d+) /g),
    ].map((m) => m[1]),
  ).toEqual(["1", "5", "3"])
  expect(card.text).not.toMatch(/pull\/[246]\)/)
})

test("PG-4284 the board and the go check agree on a draft: ready only where prBoard.manual holds it", () => {
  for (const manual of [[], ["acme/app"]]) {
    const config = { ...CONFIG, manual, repos: ["acme/app"] }
    const card = build(
      { merged: [], rows: [row({ draft: true, n: 9 })], ships: [] },
      config,
      {},
      NOW,
    )
    expect(/^- (🔔|🟢) Ready/mu.test(card.text)).toBe(draftClear(true, manual.length > 0))
  }
})

test("PG-4091 a row is 🟢 exactly when the go check's rule clears it", () => {
  const cases: [string, string[]][] = [
    ["CLEAN", []],
    ["UNSTABLE", ["CodeRabbit"]],
    ["UNSTABLE", ["CodeRabbit", "test"]],
    ["UNSTABLE", ["test"]],
    ["UNSTABLE", []],
    ["BLOCKED", ["CodeRabbit"]],
  ]
  for (const [merge, red] of cases) {
    const rollup = merge === "CLEAN" ? "SUCCESS" : "PENDING"
    const card = build(
      { merged: [], rows: [row({ merge, n: 9, red, rollup })], ships: [] },
      CONFIG,
      {},
      NOW,
    )
    const ready = card.text.includes("🟢 Ready:")
    expect(ready).toBe(mergeClear(merge, red))
  }
})

test("a row is ready only on CLEAN, or on UNSTABLE with CodeRabbit the only check not green", () => {
  const pending = { merge: "UNSTABLE", rollup: "PENDING" }
  const rows = [
    row({ merge: "UNKNOWN", n: 1 }),
    row({ n: 2 }),
    row({ ...pending, n: 3, red: ["CodeRabbit"] }),
    row({ ...pending, n: 4, red: ["CodeRabbit", "test"] }),
    row({ merge: "UNKNOWN", n: 5, repo: "outside/lib" }),
    row({ merge: "BLOCKED", n: 6 }),
  ]
  const card = build({ merged: [], rows, ships: [] }, CONFIG, {}, NOW)
  const ready = card.text.split("\n").find((l) => l.includes("🟢 Ready:"))!
  expect([...ready.matchAll(/\[#(\d+)\]/g)].map((m) => m[1])).toEqual(["2", "3"])
  const state = (n: number) =>
    table(card)
      .find((l) => l.includes(`#${n} `))!
      .slice(0, 2)
  expect([1, 2, 3, 4, 5, 6].map(state)).toEqual(["🟠", "🟢", "🟢", "🟠", "🟠", "🟠"])
})

test("the canary to main ship PR is hidden and every other author's PR is listed", () => {
  const card = build(
    {
      merged: [],
      rows: [row({ base: "main", head: "canary", n: 7 }), row({ n: 8, title: "fix: by anyone" })],
      ships: [],
    },
    CONFIG,
    {},
    NOW,
  )
  expect(card.text).not.toContain("#7")
  expect(card.text).toContain("#8")
})

test("a repo in prBoard.hide leaves the card, its rows and merges gone, and every other repo's group is unchanged", () => {
  const shown = [
    row({ n: 1, title: "feat: shown one" }),
    row({ n: 2, repo: "outside/lib", title: "fix: elsewhere" }),
  ]
  const hidden = [
    row({ n: 12345, repo: "acme/factory", title: "feat: hidden one" }),
    row({ draft: true, n: 6, repo: "acme/factory", title: "fix: hidden draft" }),
  ]
  const merged = [{ mergedAt: "2026-12-11T20:00:00Z", n: 40, repo: "acme/app" }]
  const config = { ...CONFIG, repos: ["acme/factory", "acme/app"] }
  const card = build(
    {
      merged: [...merged, { mergedAt: "2026-12-11T20:30:00Z", n: 41, repo: "acme/factory" }],
      rows: [...shown, ...hidden],
      ships: [],
    },
    { ...config, hide: ["acme/factory"] },
    { "acme/factory#6": "2026-12-12T02:00:00Z" },
    NOW,
  )
  expect(card.text).not.toContain("acme/factory")
  expect(card.text).not.toContain("hidden")
  expect(card).toEqual(build({ merged, rows: shown, ships: [] }, config, {}, NOW))
})

test("Last ship names the newest ship of a repo not in prBoard.hide, and leaves the line out when every ship's repo is hidden", () => {
  const ship = (repo: string, at: string, name: string) => ({
    at,
    name,
    repo,
    url: `https://github.com/${repo}/releases/tag/${name}`,
  })
  const ships = [
    ship("acme/app", "2026-12-11T20:00:00Z", "v1.0.0"),
    ship("acme/factory", "2026-12-11T21:45:00Z", "v2.0.0"),
    ship("outside/lib", "2026-12-10T10:00:00Z", "v0.1.0"),
  ]
  const notes = (hide: string[], set = ships) =>
    build(
      { merged: [], rows: [row({ n: 1 })], ships: set },
      { ...CONFIG, hide },
      {},
      NOW,
    ).text.split("```")[2]!
  expect(notes([])).toContain(
    "- 🚀 Last ship: [v2.0.0](https://github.com/acme/factory/releases/tag/v2.0.0), 3:15 am",
  )
  expect(notes(["acme/factory"])).toContain(
    "- 🚀 Last ship: [v1.0.0](https://github.com/acme/app/releases/tag/v1.0.0), 1:30 am",
  )
  expect(notes(["acme/factory"], ships.slice(1, 2))).not.toContain("Last ship")
})

test("settingOr reads a key the dashboard does not know yet as its default, and throws every other error", () => {
  const fails = (message: string) => () => {
    throw new Error(message)
  }
  expect(settingOr("prBoard.hide", [], () => ["acme/factory"])).toEqual(["acme/factory"])
  expect(
    settingOr(
      "prBoard.hide",
      [],
      fails("playground settings get: playground settings: 404 no setting prBoard.hide"),
    ),
  ).toEqual([])
  expect(() =>
    settingOr(
      "prBoard.hide",
      [],
      fails("playground settings get: playground settings: 404 no setting prBoard.hidden"),
    ),
  ).toThrow("prBoard.hidden")
  expect(() =>
    settingOr("prBoard.hide", [], fails("playground settings get: connection refused")),
  ).toThrow("connection refused")
})

test("each row takes its state, later and never rows marked in place", () => {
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
      ships: [],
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
})

// Each group's header and rows as the board draws them: a header's words, a row's state, tree glyph and number.
const groupsOf = (card: Card): string[] =>
  table(card)
    .slice(1)
    .filter(Boolean)
    .map((l) =>
      l.startsWith("⬛️")
        ? l.replaceAll("⬛️", "").trim().replace(/ +/g, " ")
        : l.replace(/^(\S+) +#(\d+)  ([├└│ ]*).*/u, "$1 $3#$2"),
    )

test("later rows stand in a group of their own under every live one, and 🚫 rows stay with their repo", () => {
  const card = build(
    {
      merged: [],
      rows: [
        row({ n: 1, updated: "2026-12-11T23:30:00Z" }),
        row({ n: 2, updated: "2026-12-11T23:20:00Z" }),
        row({ n: 3, updated: "2026-12-11T20:00:00Z" }),
        row({ n: 4, updated: "2026-12-11T19:00:00Z" }),
        row({ n: 5, repo: "outside/lib" }),
        row({ n: 6, repo: "outside/tool", updated: "2026-12-11T22:00:00Z" }),
        row({ n: 7, repo: "outside/tool", updated: "2026-12-11T21:00:00Z" }),
      ],
      ships: [],
    },
    {
      ...CONFIG,
      later: ["acme/app#2", "acme/app#4", "outside/lib#5", "outside/tool#6"],
      manual: ["acme/app"],
      never: ["acme/app#1", "acme/app#4"],
      order: ["acme/app#2", "acme/app#3"],
    },
    {},
    NOW,
  )
  expect(groupsOf(card)).toEqual([
    "acme/app (manual) 3 open",
    "🔔 #3",
    "🚫 #1",
    "🚫 #4",
    "outside/tool (agentic) 1 open",
    "🟢 #7",
    "acme/app (later) 1 open",
    "💤 #2",
    "outside/lib (later) 1 open",
    "💤 #5",
    "outside/tool (later) 1 open",
    "💤 #6",
  ])
})

test("later rows keep their own stack, and one stacked on a live row stands alone among them", () => {
  const card = build(
    {
      merged: [],
      rows: [
        row({ head: "one", n: 1 }),
        row({ base: "one", head: "two", n: 2 }),
        row({ base: "two", head: "three", n: 3 }),
        row({ base: "three", n: 4 }),
        row({ base: "one", n: 5 }),
      ],
      ships: [],
    },
    { ...CONFIG, later: ["acme/app#2", "acme/app#3", "acme/app#4"] },
    {},
    NOW,
  )
  expect(groupsOf(card)).toEqual([
    "acme/app (agentic) 2 open",
    "🟢 #1",
    "🟢 └ #5",
    "acme/app (later) 3 open",
    "💤 #2",
    "💤 └ #3",
    "💤   └ #4",
  ])
})

test("a repo's live and later headers each link their own count", () => {
  const card = build(
    {
      merged: [],
      rows: [row({ n: 1 }), row({ n: 2 }), row({ n: 3 })],
      ships: [],
    },
    { ...CONFIG, later: ["acme/app#3"] },
    {},
    NOW,
  )
  expect(card.links["acme/app"]).toEqual({
    "1 open": "https://github.com/acme/app/pulls",
    "2 open": "https://github.com/acme/app/pulls",
    "acme/app": "https://github.com/acme/app",
  })
})

test("a board with no later row draws no later group", () => {
  const card = build(
    { merged: [], rows: [row({ n: 1 }), row({ n: 2 })], ships: [] },
    { ...CONFIG, never: ["acme/app#2"] },
    {},
    NOW,
  )
  expect(card.text.split("```")[1]).toBe(`
⬛️    PR  what                          ⬛️ code  updated  last

⬛️        acme/app (agentic)                           ⬛️ 2 open
🟢    #1  a change                      🟩   10  4:30 am  review 5/5
🚫    #2  a change                      🟩   10  4:30 am  review 5/5
`)
})

test("a row under many parents holds to 72 columns, its tree cut before the line runs past", () => {
  const rows = Array.from({ length: 11 }, (_, i) =>
    row({
      base: i ? `b${i}` : "canary",
      code: 123456,
      head: `b${i + 1}`,
      last: "tester PASS",
      n: i + 1,
      title: "feat: a title long enough to fill the what column and then some more",
    }),
  )
  const card = build(
    { merged: [], rows, ships: [] },
    { ...CONFIG, manual: rows.map((r) => `acme/app#${r.n}`) },
    {},
    NOW,
  )
  for (const line of table(card)) expect(width(line)).toBeLessThanOrEqual(72)
  expect(table(card).at(-1)).toContain("└ ")
})

const ask = (over: Partial<Ask>): Ask => ({
  answer: null,
  kind: "decision",
  preview: { text: "Merge #3 now?" },
  ref: 12,
  title: "A merge call",
  ...over,
})
const asked = (cards: Ask[], config: Partial<Config> = {}) =>
  build(
    {
      merged: [],
      rows: [
        row({ n: 3 }),
        row({ merge: "DIRTY", n: 39 }),
        row({ draft: true, n: 4 }),
        row({ n: 5, repo: "outside/lib" }),
      ],
      ships: [],
    },
    { ...CONFIG, ...config },
    {},
    NOW,
    "",
    cards,
    "acme/app",
  )
const rowLine = (card: Card, n: number) => table(card).find((l) => l.includes(`#${n}  `))!

test("a row an open card names waits on you and shows the card, until the card is answered", () => {
  const open = asked([ask({})])
  expect(rowLine(open, 3)).toMatch(/^🔔 .*  #i12$/)
  expect(rowLine(open, 39)).toStartWith("🟠")
  for (const gone of [ask({ answer: { at: "2026-12-11T00:00:00Z" } }), ask({ kind: "update" })])
    expect(asked([gone])).toEqual(asked([]))
  expect(rowLine(asked([ask({ answer: { snoozedUntil: "2027" } })]), 3)).toStartWith("🔔")
})

test("💤, 🚫 and 📝 win over 🔔", () => {
  const cards = [ask({ preview: { text: "#3 #39 #4" } })]
  const card = asked(cards, { later: ["acme/app#3"], never: ["acme/app#39"] })
  expect([3, 39, 4].map((n) => rowLine(card, n).slice(0, 2))).toEqual(["💤", "🚫", "📝"])
})

test("PG-4666 a manual row at its gates waits on you with no card, and keeps its own last event until a card names it", () => {
  const manual = ["acme/app"]
  const card = asked([], { manual })
  expect([3, 39, 4, 5].map((n) => rowLine(card, n).slice(0, 2))).toEqual(["🔔", "🟠", "🔔", "🟢"])
  expect(rowLine(card, 3)).toEndWith("  review 5/5")
  expect(rowLine(asked([ask({})], { manual }), 3)).toMatch(/^🔔 .*  #i12$/)
  const aside = asked([], { later: ["acme/app#3"], manual, never: ["acme/app#4"] })
  expect([3, 4].map((n) => rowLine(aside, n).slice(0, 2))).toEqual(["💤", "🚫"])
  const cards = [ask({ preview: { text: "#3 #39 outside/lib#5" } })]
  const named = asked(cards, { later: ["acme/app#3"], manual })
  expect([3, 39, 4, 5].map((n) => rowLine(named, n).slice(0, 2))).toEqual(["💤", "🔔", "🔔", "🔔"])
  const ready = named.text.split("\n").find((l) => l.includes("Ready on your word"))!
  expect(ready.match(/\[#\d+\]/g)).toEqual(["[#4]"])
})

test("PG-4666 the ready notes split by the row's mark, each in the merge order, and a row at its gates takes no ETA line", () => {
  const notes = (cards: Ask[]) => {
    const card = build(
      {
        merged: [],
        rows: [1, 2, 3, 4].map((n) => row({ n, repo: n > 2 ? "acme/site" : "acme/app" })),
        ships: [],
      },
      {
        ...CONFIG,
        manual: ["acme/app"],
        order: ["acme/app#2", "acme/app#1"],
        repos: ["acme/app", "acme/site"],
      },
      { "acme/app#1": "2026-12-12T02:00:00Z", "acme/site#3": "2026-12-12T02:00:00Z" },
      NOW,
      "",
      cards,
      "acme/app",
    )
    const lines = card.text.split("\n").filter((l) => l.startsWith("- "))
    return lines.map((l) => [l.split(":")[0], ...(l.match(/\[#\d+\]/g) ?? [])])
  }
  expect(notes([])).toEqual([
    ["- 🔔 Ready on your word", "[#2]", "[#1]"],
    ["- 🟢 Ready", "[#3]", "[#4]"],
  ])
  expect(notes([ask({ preview: { text: "acme/site#4" } })])).toEqual([
    ["- 🔔 Ready on your word", "[#2]", "[#1]", "[#4]"],
    ["- 🟢 Ready", "[#3]"],
  ])
})

test("a card names a row by its whole number on the factory repo, or by its repo or link", () => {
  const states = (text: string) =>
    [3, 39, 5].map((n) => rowLine(asked([ask({ preview: { text } })]), n).slice(0, 2))
  expect(states("#39")).toEqual(["🟢", "🔔", "🟢"])
  expect(states("_waits on #39_")).toEqual(["🟢", "🔔", "🟢"])
  expect(states("#3952 #i3 other/lib#3")).toEqual(["🟢", "🟠", "🟢"])
  expect(states("#5")).toEqual(["🟢", "🟠", "🟢"])
  expect(states("outside/lib#5")).toEqual(["🟢", "🟠", "🔔"])
  expect(states("outside/lib: merge #5?")).toEqual(["🟢", "🟠", "🔔"])
  expect(states("https://github.com/outside/lib/pull/5")).toEqual(["🟢", "🟠", "🔔"])
  expect(states("https://github.com/outside/lib/pull/51")).toEqual(["🟢", "🟠", "🟢"])
})

test("a number that labels a link or colours something names a PR only through the link", () => {
  const states = (preview: Record<string, unknown>) =>
    [3, 39, 5].map((n) => rowLine(asked([ask({ preview })]), n).slice(0, 2))
  const other = "https://github.com/other/lib/pull/3"
  expect(states({ text: `[#3](${other}) and #39a0ff` })).toEqual(["🟢", "🟠", "🟢"])
  expect(states({ text: "[#5](https://github.com/outside/lib/issues/5)" })).toEqual([
    "🟢",
    "🟠",
    "🟢",
  ])
  expect(states({ text: "outside/lib and [#5](https://github.com/acme/app/pull/5)" })).toEqual([
    "🟢",
    "🟠",
    "🟢",
  ])
  expect(states({ text: "[#3](https://github.com/acme/app/pull/3)" })).toEqual(["🔔", "🟠", "🟢"])
})

test("a card still in the list is named over an older one put away", () => {
  const card = asked([ask({ ref: 2, view: "archived" }), ask({ ref: 9, view: "awake" })])
  expect(rowLine(card, 3)).toEndWith("#i9")
  expect(rowLine(asked([ask({ ref: 2, view: "later" })]), 3)).toEndWith("#i2")
})

test("a failed read of the open cards leaves the board as it was", () => {
  expect(
    asksOf(() => {
      throw new Error("no database")
    }),
  ).toEqual([])
  expect(asksOf(() => `$ bun echo\n${JSON.stringify(ask({}))}\n`)).toEqual([ask({})])
})

test("the notes hold the ready line, each ETA, the last ship, today's merges and the legend", () => {
  const card = build(
    {
      merged: [{ mergedAt: "2026-12-11T20:00:00Z", n: 40, repo: "acme/app" }],
      rows: [
        row({ n: 1, title: "feat: ready one" }),
        row({ draft: true, n: 2, title: "fix: draft" }),
      ],
      ships: [
        {
          at: "2026-12-11T21:45:00Z",
          name: "v1.2.3",
          repo: "acme/app",
          url: "https://github.com/acme/app/releases/tag/v1.2.3",
        },
      ],
    },
    CONFIG,
    { "acme/app#2": "2026-12-12T02:00:00Z" },
    NOW,
  )
  const notes = card.text.split("```")[2]!
  expect(notes).toContain("**Notes** (checked at {now})")
  expect(notes).toContain("- 🟢 Ready: [#1](https://github.com/acme/app/pull/1) ready one")
  expect(notes).toContain("- 📝 [#2](https://github.com/acme/app/pull/2) draft: about 7:30 am")
  expect(notes).toContain(
    "- 🚀 Last ship: [v1.2.3](https://github.com/acme/app/releases/tag/v1.2.3), 3:15 am",
  )
  expect(notes).toContain("- ✅ Merged today: [#40](https://github.com/acme/app/pull/40)")
  expect(notes).toMatch(
    /\n_🟢 ready · 🔔 waits on you · 📝 draft · 🟠 in work · 💤 later · 🚫 do not merge · code 🟩 to 125 · 🟨 to 250 · 🟧 to 500 · 🟥 over 500 lines, no tests, docs, lockfiles or generated files_\n?$/,
  )
})

test("an unchanged render skips ask edit, and a changed one edits once", async () => {
  const next = build({ merged: [], rows: [row({ n: 1 })], ships: [] }, CONFIG, {}, NOW)
  const live: Card = { ...next, text: next.text.replace("{now}", "5:28 am IST") }
  const edits: Card[] = []
  const edit = async (card: Card) => {
    edits.push(card)
  }
  expect(await refresh(next, live, edit)).toBe("unchanged")
  expect(edits).toEqual([])
  const moved = build({ merged: [], rows: [row({ n: 1, code: 300 })], ships: [] }, CONFIG, {}, NOW)
  expect(await refresh(moved, live, edit)).toBe("edited")
  expect(edits).toEqual([moved])
})

test("a live card whose text the Inbox trimmed of its final newline reads unchanged", async () => {
  const next = build({ merged: [], rows: [row({ n: 1 })], ships: [] }, CONFIG, {}, NOW)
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
      ships: [],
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
      ships: [],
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
  const card = build({ merged: [], rows, ships: [] }, CONFIG, {}, NOW)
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
      ships: [],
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
      ships: [],
    },
    CONFIG,
    {},
    NOW,
  )
  const rows = table(card).slice(3)
  expect(rows[0]).toMatch(/#2  a change/)
  expect(rows[1]).toMatch(/#1  a change/)
})

test("prBoard.order's live rows sit together as a tree in that order, closing up past a merged one, and lead the ready note", () => {
  const long = "feat: a title long enough to fill the what column and then some more"
  const card = build(
    {
      merged: [],
      rows: [
        row({ code: 1234567, n: 1130, title: long, updated: "2026-12-11T23:00:00Z" }),
        row({ n: 1163, title: long, updated: "2026-12-11T20:00:00Z" }),
        row({ n: 5, title: "feat: plain", updated: "2026-12-11T21:00:00Z" }),
      ],
      ships: [],
    },
    { ...CONFIG, order: ["acme/app#1163", "acme/app#1138", "acme/app#1130"] },
    {},
    NOW,
  )
  const [, , , ...rows] = table(card)
  expect(rows[0]).toMatch(/^🟢 +#1163  a title/)
  expect(rows[1]).toMatch(/^🟢 +#1130  └ a title/)
  expect(rows[2]).toMatch(/^🟢 +#5  plain/)
  for (const line of table(card)) expect(width(line)).toBeLessThanOrEqual(72)
  expect(card.text).not.toMatch(/1️⃣|2️⃣/)
  expect(card.text).toContain(
    "- 🟢 Ready: [#1163](https://github.com/acme/app/pull/1163) a title long enough to fill… · [#1130](https://github.com/acme/app/pull/1130) a title long enough to fill… · [#5](https://github.com/acme/app/pull/5) plain",
  )
})

test("an ordered row that is also a stack parent keeps its child under it, and a key listed twice counts once", () => {
  const long = "feat: a title long enough to fill the what column and then some more"
  const card = build(
    {
      merged: [],
      rows: [
        row({ code: 1234567, draft: true, n: 1130, title: long }),
        row({ head: "fix/audit", n: 1138, title: "fix: the audit" }),
        row({ base: "fix/audit", n: 1162, title: "fix: the deferrals" }),
        row({ n: 1163, title: long }),
      ],
      ships: [],
    },
    {
      ...CONFIG,
      order: ["acme/app#1163", "acme/app#1163", "acme/app#1138", "acme/app#1130"],
    },
    {},
    NOW,
  )
  const [, , , ...rows] = table(card)
  expect(rows).toHaveLength(4)
  expect(rows[0]).toMatch(/^🟢 +#1163  a title/)
  expect(rows[1]).toMatch(/^🟢 +#1138  ├ the audit/)
  expect(rows[2]).toMatch(/^🟢 +#1162  │ └ the deferrals/)
  expect(rows[3]).toMatch(/^📝 +#1130  └ a title/)
  for (const line of table(card)) expect(width(line)).toBeLessThanOrEqual(72)
})

test("three children of one row take ├ ├ └, in a stack and in prBoard.order alike", () => {
  const glyphs = (order: string[], rows: Row[]) =>
    table(build({ merged: [], rows, ships: [] }, { ...CONFIG, order }, {}, NOW))
      .slice(3)
      .map((l) => /#\d+  [├└│ ]*/.exec(l)![0])
  const stack = [
    row({ head: "p", n: 1, updated: "2026-12-11T23:00:00Z" }),
    row({ base: "p", n: 2, updated: "2026-12-11T22:00:00Z" }),
    row({ base: "p", n: 3, updated: "2026-12-11T21:00:00Z" }),
    row({ base: "p", n: 4, updated: "2026-12-11T20:00:00Z" }),
  ]
  expect(glyphs([], stack)).toEqual(["#1  ", "#2  ├ ", "#3  ├ ", "#4  └ "])
  const plain = [1, 2, 3, 4].map((n) => row({ n }))
  expect(glyphs(["acme/app#4", "acme/app#2", "acme/app#3", "acme/app#1"], plain)).toEqual([
    "#4  ",
    "#2  ├ ",
    "#3  ├ ",
    "#1  └ ",
  ])
})

test("rows in a loop of parents still print once each", () => {
  const card = build(
    {
      merged: [],
      rows: [
        row({ base: "y", head: "x", n: 1 }),
        row({ base: "x", head: "y", n: 2 }),
        row({ base: "x", n: 3 }),
      ],
      ships: [],
    },
    CONFIG,
    {},
    NOW,
  )
  const rows = table(card).slice(3)
  expect(rows).toHaveLength(3)
  for (const n of [1, 2, 3]) expect(rows.filter((l) => l.includes(`#${n}  `))).toHaveLength(1)
})

test("a PR from canary or main into a feature branch parents nothing", () => {
  const card = build(
    {
      merged: [],
      rows: [
        row({ base: "feat-x", head: "canary", n: 1, updated: "2026-12-11T20:00:00Z" }),
        row({ base: "feat-x", head: "main", n: 2, updated: "2026-12-11T21:00:00Z" }),
        row({ n: 3, updated: "2026-12-11T22:00:00Z" }),
        row({ base: "main", n: 4, updated: "2026-12-11T23:00:00Z" }),
      ],
      ships: [],
    },
    CONFIG,
    {},
    NOW,
  )
  const rows = table(card).slice(3)
  expect(rows.map((l) => /#(\d+)  ([├└│ ]*)a change/.exec(l)!.slice(1))).toEqual([
    ["4", ""],
    ["3", ""],
    ["2", ""],
    ["1", ""],
  ])
})

test("a later PR in prBoard.order keeps 💤 and leaves the order, so the next live one leads it", () => {
  const card = build(
    {
      merged: [],
      rows: [
        row({ n: 1, title: "feat: later one" }),
        row({ draft: true, n: 2, title: "feat: waiting one" }),
      ],
      ships: [],
    },
    { ...CONFIG, later: ["acme/app#1"], order: ["acme/app#1", "acme/app#2"] },
    { "acme/app#2": "2026-12-12T02:00:00Z" },
    NOW,
  )
  expect(table(card).find((l) => l.includes("#1  "))).toMatch(/^💤 +#1  later one/)
  expect(table(card).find((l) => l.includes("#2  "))).toMatch(/^📝 +#2  waiting one/)
  expect(card.text).toContain(
    "- 📝 [#2](https://github.com/acme/app/pull/2) waiting one: about 7:30 am",
  )
})

// CodeRabbit's review is optional: a row reads no CodeRabbit status, and CodeRabbit's open thread holds it as any thread does.
test("a row is green with no CodeRabbit review, and in work with an open thread", () => {
  // Row 3 carries CodeRabbit's text as a board.json the earlier fetch wrote still does
  const limited = { ...row({ n: 3 }), rabbit: "Review rate limited" } as Row
  const card = build(
    { merged: [], rows: [row({ n: 1 }), row({ n: 2, threads: 1 }), limited], ships: [] },
    CONFIG,
    {},
    NOW,
  )
  const lines = table(card)
  const state = (n: number) => lines.find((line) => line.includes(`#${n} `))!.slice(0, 2)
  expect([1, 2, 3].map(state)).toEqual(["🟢", "🟠", "🟢"])
})

const blocks = (card: Card): string[] => card.text.split("```").filter((_, i) => i % 2)

const taskRows = (tasks: string): string[] =>
  blocks(build({ merged: [], rows: [row({})], ships: [] }, CONFIG, {}, NOW, tasks))[1]!
    .trim()
    .split("\n")

test("no tasks file, or one with no rows, adds no block under the table", async () => {
  const tasks = await readTasks("/nonexistent/pr-board/tasks.txt")
  expect(tasks).toBe("")
  for (const text of [tasks, "\n  \n"])
    expect(
      blocks(build({ merged: [], rows: [row({})], ships: [] }, CONFIG, {}, NOW, text)),
    ).toHaveLength(1)
})

test("task rows sit in their own block, active first then the rest in file order, ETAs in the owner's zone", () => {
  const rows = taskRows(
    [
      "review | 90% | round 2 | 2026-12-12T03:00:00Z | waiting",
      "build | 40% | tests next | 2026-12-12T02:00:00Z | active",
      "docs | 0% |  |  | waiting",
      "ship | 10% | on canary | soon | active",
    ].join("\n"),
  )
  expect(rows.map((l) => l.split(" ")[0])).toEqual(["build", "ship", "review", "docs"])
  expect(rows[0]).toMatch(/^build +40% +7:30 am +active +tests next$/)
  expect(rows[1]).toMatch(/soon +active/)
  expect(rows[3]).toMatch(/^docs +0% +waiting$/)
})

test("a long task row is cut to 72 columns and keeps its progress, ETA and state", () => {
  const long = "a task name long enough to fill every column the row has and then more 🚀🚀"
  const rows = taskRows(`${long} | 100% | ${long} | 2026-12-12T02:00:00Z | active`)
  expect(width(rows[0]!)).toBeLessThanOrEqual(72)
  expect(rows[0]).toMatch(/… +100% +7:30 am +active +a task.*…$/)
})

test("a long ETA or state in one row costs no row its state or note", () => {
  const rows = taskRows(
    [
      "a task name that is quite long here | 50% | note | after the CI migration lands | waiting on review",
      "b | 10% | tests next | 2026-12-12T02:00:00Z | active",
    ].join("\n"),
  )
  expect(rows[0]).toMatch(/^b +10% +7:30 am +active +tests next$/)
  expect(rows[1]).toMatch(/50% +after the CI m… +waiting… +note$/)
})

test("an ETA is a time only as ISO with a zone, and another day's keeps its time", () => {
  const rows = taskRows(
    [
      "a | 5% | n | 5 | active",
      "b | 5% | n | 2026-12-13T09:30:00Z | active",
      "c | 5% | n | 2026-12-13T09:30 | active",
      "d | 5% | n | 2026-11-30T05:00:00Z | active",
    ].join("\n"),
  )
  expect(rows[0]).toMatch(/^a +5% +5 +active +n$/)
  expect(rows[1]).toMatch(/13 Dec 3:00 pm +active/)
  expect(rows[2]).toMatch(/2026-12-13T09:… +active/)
  expect(rows[3]).toMatch(/30 Nov 10:30 am +active/)
})

test("each repo header reads (manual) or (agentic), and a manual repo's draft that passes every gate waits on you", () => {
  const draft = (over: Partial<Row>) => row({ draft: true, ...over })
  const card = build(
    {
      merged: [],
      rows: [
        draft({ n: 1 }),
        draft({ n: 2, scored: false }),
        draft({ n: 3, tested: false }),
        draft({ n: 4, threads: 1 }),
        draft({ n: 5, rollup: "FAILURE" }),
        draft({ n: 6, merge: "DIRTY" }),
        draft({ n: 7, repo: "acme/site" }),
      ],
      ships: [],
    },
    { ...CONFIG, manual: ["acme/app"], repos: ["acme/app", "acme/site"] },
    {},
    NOW,
  )
  expect(card.text).toContain("acme/app (manual)")
  expect(card.text).toContain("acme/site (agentic)")
  const lines = table(card)
  const state = (n: number) => lines.find((line) => line.includes(`#${n} `))!.slice(0, 2)
  expect([1, 2, 3, 4, 5, 6, 7].map(state)).toEqual(["🔔", "📝", "📝", "📝", "📝", "📝", "📝"])
  expect(lines.filter((l) => l.includes("(manual)"))).toHaveLength(1)
  const ready = card.text.split("\n").find((l) => l.includes("Ready on your word"))!
  expect([...ready.matchAll(/\[#(\d+)\]/g)].map((m) => m[1])).toEqual(["1"])
  for (const line of lines) expect(width(line)).toBeLessThanOrEqual(72)
})

test("a PR listed alone is marked on its row and waits on you at its gates, its repo still (agentic)", () => {
  const long = "feat: a title long enough to fill the what column and then some more"
  const card = build(
    {
      merged: [],
      rows: [
        row({ code: 1234567, draft: true, n: 1, repo: "outside/lib", title: long }),
        row({ draft: true, n: 2, repo: "outside/lib" }),
        row({ n: 3, repo: "outside/lib", scored: false }),
      ],
      ships: [],
    },
    { ...CONFIG, manual: ["outside/lib#1", "outside/lib#3"] },
    {},
    NOW,
  )
  expect(card.text).toContain("outside/lib (agentic)")
  const lines = table(card)
  const line = (n: number) => lines.find((l) => l.includes(`#${n} `))!
  expect(line(1)).toMatch(/^🔔 .*… \(manual\) +🟥/)
  expect(line(2)).toMatch(/^📝 /)
  expect(line(2)).not.toContain("(manual)")
  expect(line(3)).toMatch(/^🟠 .*a change \(manual\)/)
  expect(card.text).toContain(
    "- 🔔 Ready on your word: [#1](https://github.com/outside/lib/pull/1)",
  )
  for (const l of lines) expect(width(l)).toBeLessThanOrEqual(72)
})

test("a reviewer login's 5/5 and PASS at the head on an owned repo render ready", () => {
  const said = (body: string) => ({
    author: { login: "dalonic-ai" },
    body,
    createdAt: "2026-12-11T12:00:00Z",
    url: "https://github.com/acme/app/pull/1#issuecomment-1",
  })
  const node = {
    comments: {
      nodes: [said("## Review · round 2: 5/5 at abc1234"), said("## Tester · PASS at abc1234")],
    },
    commits: { nodes: [{ commit: { committedDate: "2026-12-11T10:00:00Z", oid: "abc1234" } }] },
    files: { nodes: [{ additions: 1, deletions: 0, path: "web/next/src/a.ts" }] },
    mergeStateStatus: "CLEAN",
    number: 1,
    repository: { nameWithOwner: "acme/app" },
    reviewThreads: { nodes: [] },
    title: "feat: a change",
    updatedAt: "2026-12-11T23:00:00Z",
  }
  const logins = countsOn([], "acme", "acme/app") ? ["dalonic-ai"] : []
  const card = (reviewers: string[]) =>
    build(
      { merged: [], rows: [rowOf(node, "acme", undefined, reviewers)], ships: [] },
      CONFIG,
      {},
      NOW,
    ).text
  expect(card(logins)).toContain("🟢 Ready:")
  expect(card([])).not.toContain("🟢 Ready:")
})
