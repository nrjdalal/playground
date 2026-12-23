import { afterAll, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { spendLog } from "../../../../../packages/scripts/src/gh-spend"
import { ghSpend } from "../../../../../packages/scripts/src/ops-tick/gh-spend"
import { BEATS, type Context } from "../../../../../packages/scripts/src/ops-tick/tick"
import { type Answers, fakeRun } from "./fake-run"

const dir = mkdtempSync(join(tmpdir(), "gh-spend-beat-"))
afterAll(() => rmSync(dir, { force: true, recursive: true }))

const NOW = new Date("2026-12-23T07:53:10Z")
const answer = (used: number, remaining: number) => {
  const limit = { limit: 5000, remaining, reset: 1798010382, used }
  return JSON.stringify({ resources: { core: limit, graphql: limit } })
}
const beat = async (name: string, answers: Answers) => {
  const data = join(dir, name)
  mkdirSync(join(data, "ops", "tick"), { recursive: true })
  const { run, runs } = fakeRun(answers)
  const sent: string[] = []
  const ctx: Context = {
    now: NOW,
    ops: join(data, "ops"),
    repo: "/repo",
    run,
    send: async (_to, text) => sent.push(text) > 0,
  }
  await ghSpend(() => "me")(ctx)
  return { runs, sent }
}
const linesOf = (name: string) =>
  readFileSync(spendLog(join(dir, name)), "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line))

test("the beat runs once an hour and adds one line of GitHub's count, marked suspect when it cannot be true", async () => {
  expect(BEATS.find((b) => b.name === "gh-spend")?.cron).toBe("53 * * * *")
  const { runs, sent } = await beat("two", { rate_limit: answer(700, 4300) })
  expect(runs).toEqual([["gh", "api", "rate_limit"]])
  await beat("two", { rate_limit: answer(0, 0) })
  const [good, bad] = linesOf("two")
  expect(good).toMatchObject({
    at: NOW.toISOString(),
    limits: { core: { used: 700 } },
    login: "me",
  })
  expect(good.suspect).toBeUndefined()
  expect(bad.suspect).toBe(true)
  expect(sent).toEqual([])
})

test("a read that fails writes no line and names why, and none starts while gh reads as failing", async () => {
  await expect(beat("fails", { rate_limit: { code: 1, err: "no network" } })).rejects.toThrow(
    "gh api rate_limit: no network",
  )
  mkdirSync(join(dir, "down", "ops", "tick"), { recursive: true })
  writeFileSync(
    join(dir, "down", "ops", "tick", "gh-auth.json"),
    JSON.stringify({ at: NOW.toISOString(), ok: false, reason: "gh hangs" }),
  )
  expect((await beat("down", { rate_limit: answer(1, 4999) })).runs).toEqual([])
})

test("lines over 7 days old go once the first is over 8", async () => {
  const path = spendLog(join(dir, "old"))
  mkdirSync(join(dir, "old", "ops", "log"), { recursive: true })
  const line = (days: number) =>
    `${JSON.stringify({ at: new Date(NOW.getTime() - days * 24 * 3600_000).toISOString(), caller: `d${days}`, core: 1, graphql: 0, login: "me" })}\n`
  writeFileSync(path, line(7.5) + line(1))
  await beat("old", { rate_limit: answer(1, 4999) })
  expect(linesOf("old").map((l) => l.caller)).toEqual(["d7.5", "d1", undefined])
  writeFileSync(path, line(8.5) + line(7.5) + line(1))
  await beat("old", { rate_limit: answer(1, 4999) })
  expect(linesOf("old").map((l) => l.caller)).toEqual(["d1", undefined])
  writeFileSync(path, `{"at":"2026-12-2\n${line(1)}`)
  await beat("old", { rate_limit: answer(1, 4999) })
  expect(linesOf("old").map((l) => l.caller)).toEqual(["d1", undefined])
})
