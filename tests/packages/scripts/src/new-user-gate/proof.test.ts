import { describe, expect, test } from "bun:test"

import {
  alphaChange,
  followsChange,
  installChange,
  type Proof,
  prove,
  routeChange,
  scriptsChange,
  usageChange,
} from "../../../../../packages/scripts/src/new-user-gate/proof"

// before, then after once act has run
const proof = <R>(before: R, after: R, change: Proof<R>["change"]): Proof<R> => {
  let acted = false
  return {
    act: () => {
      acted = true
    },
    after: () => (acted ? after : before),
    before: () => before,
    change,
  }
}

// A gate step once passed on a state that was true before it ran (#2809), so every step fails when its two readings match (#2811).
describe("each step proves its own action", () => {
  const rows: [string, { change: Proof<never>["change"]; good: unknown; was: unknown }][] = [
    [
      "the install",
      {
        change: installChange,
        good: { exit: 0, left: [] },
        was: { exit: null, left: [] },
      },
    ],
    [
      "Alpha on the Dashboard",
      {
        change: alphaChange,
        good: { alpha: true, firstRun: false },
        was: { alpha: false, firstRun: true },
      },
    ],
    ["the routed task", { change: routeChange(1000), good: 1, was: 0 }],
    [
      "Usage",
      {
        change: usageChange(37),
        good: "week 38% left, 5-hour 63% left",
        was: "week 90% left, 5-hour 95% left",
      },
    ],
    [
      "the Scripts group",
      {
        change: scriptsChange("Claude usage readings"),
        good: { broken: [], failing: [], listed: true },
        was: { broken: ["Claude usage readings"], failing: [], listed: true },
      },
    ],
    [
      "following main",
      {
        change: followsChange,
        good: { canary: false, moved: "b2b2b2b", upstream: "main" },
        was: { canary: false, moved: null, upstream: "main" },
      },
    ],
  ]

  test.each(rows)("%s passes on the change it names", async (_, { change, good, was }) => {
    expect(await prove(proof(was as never, good as never, change))).toEqual({
      detail: "",
      ok: true,
    })
  })

  test.each(rows)("%s fails when its good reading was there before it", async (_, row) => {
    const got = await prove(proof(row.good as never, row.good as never, row.change))
    expect(got.ok).toBe(false)
    expect(got.detail).not.toBe("")
  })

  test("a change that finds nothing wrong still fails on two equal readings", async () => {
    expect(await prove(proof({ a: [1] }, { a: [1] }, () => null))).toEqual({
      detail: 'the step changed nothing: it read {"a":[1]} before its action too',
      ok: false,
    })
  })

  test("a step written as a plain read does not type-check", () => {
    // @ts-expect-error a read of a state alone has no before, act or change
    const read: Proof<number> = { after: () => 1 }
    expect(read.before).toBeUndefined()
  })
})

describe("what each step says when it fails", () => {
  test("the install names its exit and what it left", () => {
    const before = { exit: null, left: [] }
    expect(installChange(before, { exit: 1, left: ["node: brew install node"] })).toBe(
      "exit 1; left for you: node: brew install node",
    )
    expect(installChange(before, { exit: null, left: [] })).toBe("exit -1")
  })

  test("Alpha names the first run that still shows, or the page with none", () => {
    const before = { alpha: false, firstRun: true }
    expect(alphaChange(before, { alpha: false, firstRun: true })).toContain(
      "first run still showed",
    )
    expect(alphaChange(before, { alpha: false, firstRun: false })).toContain(
      "no Alpha on /dashboard",
    )
  })

  test("Alpha fails on a page that showed neither it nor first run before Continue, a spinner's", () => {
    const blank = { alpha: false, firstRun: false }
    expect(alphaChange(blank, { alpha: true, firstRun: false })).toContain(
      "neither first run nor Alpha",
    )
  })

  test("Usage fails when the install's own job showed no reading before the step restarted it", () => {
    expect(usageChange(37)(null, "week 38% left, 5-hour 63% left")).toBe(
      "no usage reading on the dispatcher's row before the step restarted its job",
    )
  })

  test("Usage fails on no reading, and on one the step did not write", () => {
    expect(usageChange(37)("5% used", null)).toBe("no usage reading on the dispatcher's row")
    expect(usageChange(37)("5% used", "6% used")).toContain("it reads 6% used")
  })

  test("the Scripts group fails unlisted, on any Failing row, and on a stopped script never seen down or never back", () => {
    const change = scriptsChange("Usage")
    const down = { broken: ["Usage"], failing: [], listed: true }
    const fine = { broken: [], failing: [], listed: true }
    expect(change(down, { ...fine, listed: false })).toBe("no Scripts group on /dashboard")
    expect(change(down, { ...fine, failing: ["Sweep"] })).toBe("Failing: Sweep")
    expect(change(fine, fine)).toContain("never showed as down")
    expect(change(down, down)).toContain("still shows as down")
  })

  test("following main fails on another upstream, on a roll on canary, and on a push nothing saw", () => {
    const before = { canary: false, moved: null, upstream: "main" }
    const seen = { canary: false, moved: "b2b2b2b", upstream: "main" }
    expect(followsChange(before, { ...seen, upstream: "canary" })).toBe("upstream.sh reads canary")
    expect(followsChange(before, { ...seen, canary: true })).toContain("rolled on canary")
    expect(followsChange(before, before)).toContain("names no move of main")
  })
})
