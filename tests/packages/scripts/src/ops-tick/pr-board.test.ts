import { afterAll, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { prBoard } from "../../../../../packages/scripts/src/ops-tick/pr-board"
import { BEATS, type Context } from "../../../../../packages/scripts/src/ops-tick/tick"
import { storeWith } from "../../../../scripts/hooks/render-set"
import { type Answers, fakeRun } from "./fake-run"

const dir = mkdtempSync(join(tmpdir(), "pr-board-beat-"))
afterAll(() => rmSync(dir, { force: true, recursive: true }))

const LEFT = { rate_limit: "4000\n" }
const EDITED = { "render.ts": "the board\ncard abc edited" }
const beat = async (
  name: string,
  answers: Answers,
  card = "0b0c6a52-6f1e-4a53-9a51-3f4b8a1c2d3e",
) => {
  const data = join(dir, name)
  mkdirSync(join(data, "ops"), { recursive: true })
  storeWith(data, {}, { "prBoard.card": card })
  const { run, runs } = fakeRun(answers)
  const sent: { text: string; to: string }[] = []
  const ctx: Context = {
    now: new Date("2026-12-23T07:55:10Z"),
    ops: join(data, "ops"),
    repo: "/repo",
    run,
    send: async (to, text) => sent.push({ text, to }) > 0,
  }
  await prBoard(ctx)
  return { runs, sent }
}
const logOf = (name: string) => readFileSync(join(dir, name, "ops/log/pr-board.log"), "utf8")
const scripts = "/repo/extensions/core/skills/pr-board/scripts"

test("every 5 minutes the beat runs the skill's fetch, then its render with --edit", async () => {
  expect(BEATS.find((b) => b.name === "pr-board")?.cron).toBe("*/5 * * * *")
  const { runs, sent } = await beat("edit", { ...LEFT, ...EDITED })
  expect(runs.slice(1)).toEqual([
    ["bun", "--no-env-file", `${scripts}/fetch.ts`],
    ["bun", "--no-env-file", `${scripts}/render.ts`, "--edit"],
  ])
  expect(sent).toEqual([])
  expect(logOf("edit")).toContain("card abc edited")
})

test("an unchanged card logs its run too, and no card set runs nothing", async () => {
  await beat("same", { ...LEFT, "render.ts": "card abc unchanged: no edit" })
  expect(logOf("same")).toBe("2026-12-23T07:55:10.000Z card abc unchanged: no edit\n")
  expect((await beat("none", { ...LEFT, ...EDITED }, "")).runs).toEqual([])
})

test("under 50 points left it waits, and an unread count does not stop it", async () => {
  expect((await beat("low", { rate_limit: "49\n", ...EDITED })).runs).toHaveLength(1)
  expect(logOf("low")).toContain("waits: 49 GraphQL points left")
  expect((await beat("unread", { rate_limit: "", ...EDITED })).runs).toHaveLength(3)
})

test("no gh starts while the gh-auth beat reads it as failing, and the log says it waits", async () => {
  mkdirSync(join(dir, "down", "ops", "tick"), { recursive: true })
  writeFileSync(
    join(dir, "down", "ops", "tick", "gh-auth.json"),
    JSON.stringify({ at: "2026-12-23T07:55:00Z", ok: false, reason: "gh hangs" }),
  )
  expect(await beat("down", { ...LEFT, ...EDITED })).toEqual({ runs: [], sent: [] })
  expect(logOf("down")).toContain("waits: gh hangs")
})

// Bun's own stderr for a script that throws, as measured: its version is the last line.
const threw = (message: string) =>
  `1 | throw new Error("x")\n          ^\nerror: ${message}\n      at /repo/fetch.ts:1:11\n\nBun v1.5.0 (Linux arm64)\n`

test("ops hears of the second failure in a row, once, and of the first run that works again", async () => {
  const bad = { ...LEFT, "fetch.ts": { code: 1, err: threw("gh api failed: HTTP 502") } }
  const first = await beat("fail", bad)
  expect(first.sent).toEqual([])
  expect(first.runs).toHaveLength(2)
  expect((await beat("fail", bad)).sent).toEqual([
    {
      text: "the PR board refresh failed twice in a row (exit 1): error: gh api failed: HTTP 502",
      to: "ops",
    },
  ])
  expect((await beat("fail", bad)).sent).toEqual([])
  expect((await beat("fail", { ...LEFT, ...EDITED })).sent).toEqual([
    { text: "the PR board refresh works again: card abc edited", to: "ops" },
  ])
  expect((await beat("fail", { ...LEFT, ...EDITED })).sent).toEqual([])
})
