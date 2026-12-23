import { afterAll, describe, expect, test } from "bun:test"
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { delimiter, join } from "node:path"

import { heldOf, readHeld } from "../../../../../packages/scripts/src/pr-merge/held"
import type { Run, RunResult } from "../../../../../packages/scripts/src/pr-merge/merge"
import {
  allButHold,
  hold,
  holdAllBut,
  lift,
  liftAllBut,
  sharedHold,
  type Target,
  targetsOf,
} from "../../../../../packages/scripts/src/pr-merge/shared-hold"
import "./scratch-config"

const REPO = "acme/factory"
const NOW = Date.parse("2026-11-23T12:00:00.000Z")
const AT = new Date(NOW).toISOString()
const WHY = "waits for the maintainer's yes"

const scratch = mkdtempSync(join(tmpdir(), "shared-hold-"))
afterAll(() => rmSync(scratch, { force: true, recursive: true }))
const heldFile = (file?: object) => {
  const path = join(mkdtempSync(join(scratch, "held-")), "held-prs.json")
  if (file) writeFileSync(path, JSON.stringify(file))
  return path
}
const fileAt = (path: string) =>
  existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : undefined

const of = (n: number, repo = REPO): Target => ({ n, repo, shared: repo === REPO })
const REFUSED: RunResult = { code: 1, stderr: "gh: Forbidden (HTTP 403)", stdout: "" }
const NONE: RunResult = { code: 1, stderr: "gh: Not Found (HTTP 404)", stdout: "" }
const ok = (stdout = ""): RunResult => ({ code: 0, stderr: "", stdout })

// GitHub's variables as one map every machine shares, recording each call; `refuse` answers the calls it matches
const github = (refuse: (joined: string) => boolean = () => false) => {
  const vars = new Map<string, string>()
  const calls: string[] = []
  const run: Run = async (args) => {
    const joined = args.join(" ")
    calls.push(joined)
    if (refuse(joined)) return REFUSED
    const name = joined.match(/variables\/(\w+)/)?.[1] ?? ""
    if (args[2] === "POST") {
      vars.set(args[5]!.replace("name=", ""), args[7]!.replace("value=", ""))
      return ok()
    }
    if (args[2] === "PATCH") {
      if (!vars.has(name)) return NONE
      vars.set(name, args[7]!.replace("value=", ""))
      return ok()
    }
    if (args[2] === "DELETE") return vars.delete(name) ? ok() : NONE
    return vars.has(name) ? ok(`${vars.get(name)}\n`) : NONE
  }
  return { calls, run, vars }
}

describe("a hold on a factory.repo PR (#4314)", () => {
  test("GitHub gets the number and the time, never the reason, which stays in the local file", async () => {
    const { calls, run, vars } = github()
    const path = heldFile({ held: { "acme/other#9": "own" } })
    expect(await hold(run, of(112), WHY, { now: NOW, path })).toMatchObject({ kind: "held" })
    expect([...vars]).toEqual([["HOLD_PR_112", AT]])
    expect(calls.join("\n")).not.toContain(WHY)
    expect(fileAt(path)).toEqual({
      held: { "acme/factory#112": WHY, "acme/other#9": "own" },
      shared: { "acme/factory#112": WHY },
    })
  })

  test("one lift from another machine lifts it everywhere, and it can be held anew with a new reason", async () => {
    const { run } = github()
    const [first, second] = [heldFile(), heldFile()]
    await hold(run, of(112), WHY, { now: NOW, path: first })
    expect(await sharedHold(run, REPO, 112)).toContain(AT)
    expect(await lift(run, of(112), second)).toMatchObject({ kind: "lifted" })
    expect(await sharedHold(run, REPO, 112)).toBeNull()
    expect(await hold(run, of(112), "again", { now: NOW, path: first })).toMatchObject({
      kind: "held",
    })
    expect(fileAt(first)).toEqual({
      held: { "acme/factory#112": "again" },
      shared: { "acme/factory#112": "again" },
    })
  })

  test("a PR held already keeps its first hold and reason, here or on another machine", async () => {
    const { run, vars } = github()
    const [first, second] = [heldFile(), heldFile()]
    await hold(run, of(112), WHY, { now: NOW, path: first })
    for (const path of [first, second])
      expect(await hold(run, of(112), "a batch", { now: NOW + 1, path })).toMatchObject({
        kind: "kept",
      })
    expect(fileAt(first).held).toEqual({ "acme/factory#112": WHY })
    expect(fileAt(second)).toBeUndefined()
    expect(vars.get("HOLD_PR_112")).toBe(AT)
  })

  test("a line written by hand is shared as it stands, keeping its reason", async () => {
    const { run, vars } = github()
    const path = heldFile({ held: { "Acme/Factory#112": WHY } })
    expect(await hold(run, of(112), "a batch", { now: NOW, path })).toMatchObject({
      kind: "kept",
      line: expect.stringContaining("now on every one"),
    })
    expect(vars.has("HOLD_PR_112")).toBe(true)
    expect(fileAt(path)).toEqual({
      held: { "acme/factory#112": WHY },
      shared: { "acme/factory#112": WHY },
    })
  })

  test("a hold GitHub refuses, at the read or the write, still holds here and says it failed", async () => {
    for (const part of ["--jq .value", "-X POST"]) {
      const { run } = github((joined) => joined.includes(part))
      const path = heldFile()
      const done = await hold(run, of(112), WHY, { now: NOW, path })
      expect(done).toMatchObject({ kind: "failed", line: expect.stringContaining("HTTP 403") })
      expect(fileAt(path)).toEqual({ held: { "acme/factory#112": WHY } })
    }
  })

  test("a hold set again while GitHub does not answer, over a line lifted elsewhere, holds here once GitHub says 404", async () => {
    let down = false
    const { run } = github((joined) => down && joined.includes("--jq .value"))
    const path = heldFile()
    await hold(run, of(5), WHY, { now: NOW, path })
    await lift(run, of(5), heldFile())
    expect(await readHeld(path, REPO, 5, NOW, true)).toBeNull()
    down = true
    expect(await hold(run, of(5), "second", { now: NOW, path })).toMatchObject({ kind: "failed" })
    down = false
    expect(await sharedHold(run, REPO, 5)).toBeNull()
    expect(await readHeld(path, REPO, 5, NOW, true)).toBe(WHY)
    expect(await hold(run, of(5), "third", { now: NOW, path })).toMatchObject({ kind: "kept" })
    expect(fileAt(path).shared).toEqual({ "acme/factory#5": WHY })
  })

  test("a lift GitHub refuses changes nothing", async () => {
    const { run, vars } = github((joined) => joined.includes("-X DELETE"))
    const path = heldFile()
    await hold(run, of(112), WHY, { now: NOW, path })
    const before = fileAt(path)
    expect(await lift(run, of(112), path)).toMatchObject({ kind: "failed" })
    expect(fileAt(path)).toEqual(before)
    expect(vars.has("HOLD_PR_112")).toBe(true)
  })

  test("a held-prs.json that does not read is left as it is, and nothing goes to GitHub", async () => {
    const { calls, run } = github()
    const path = heldFile()
    writeFileSync(path, "{")
    await expect(hold(run, of(112), WHY, { now: NOW, path })).rejects.toThrow("does not read")
    expect(readFileSync(path, "utf8")).toBe("{")
    expect(calls).toEqual([])
  })
})

test("a line written by hand in another case, beside a shared one, holds through a 404 (#4314)", () => {
  const file = (reason: string) =>
    JSON.stringify({
      held: { "acme/factory#5": WHY, "Acme/Factory#5": reason },
      shared: { "acme/factory#5": WHY },
    })
  expect(heldOf(file("by hand"), REPO, 5, NOW, true)).toBe("by hand")
  expect(heldOf(file(WHY), REPO, 5, NOW, true)).toBeNull()
})

test("a hold on another repo's PR stays in the local file and calls GitHub for nothing (#4314)", async () => {
  const { calls, run } = github()
  const path = heldFile()
  const other = of(9, "acme/other")
  expect(await hold(run, other, WHY, { now: NOW, path })).toMatchObject({ kind: "held" })
  expect(fileAt(path)).toEqual({ held: { "acme/other#9": WHY } })
  expect(await lift(run, other, path)).toMatchObject({ kind: "lifted" })
  expect(await lift(run, other, path)).toMatchObject({ kind: "none" })
  expect(calls).toEqual([])
})

test("targetsOf reads a bare number as factory.repo's, once each, and refuses any other word", () => {
  expect(targetsOf(["112", "acme/other#9", "ACME/Factory#112"], REPO)).toEqual([
    { n: 112, repo: "ACME/Factory", shared: true },
    { n: 9, repo: "acme/other", shared: false },
  ])
  for (const word of ["0", "#112", "acme/other#*", "*", "x"])
    expect(targetsOf(["112", word], REPO)).toBeNull()
})

describe("a hold on every factory.repo PR but the ones named", () => {
  const UNTIL = NOW + 4 * 60 * 60_000
  const END = new Date(UNTIL).toISOString()

  test("a PR it does not name is held, with the time it ends, and one it names is let through", async () => {
    const { run, vars } = github()
    expect(await holdAllBut(run, REPO, [112, 114], UNTIL)).toMatchObject({ kind: "held" })
    expect([...vars]).toEqual([["HOLD_ALL_BUT", `${END} 112 114`]])
    expect(await allButHold(run, REPO, 113, NOW)).toContain(END)
    for (const n of [112, 114]) expect(await allButHold(run, REPO, n, NOW)).toBeNull()
  })

  test("it lapses at the time in the record, with no call to lift it", async () => {
    const { run, vars } = github()
    await holdAllBut(run, REPO, [112], UNTIL)
    expect(await allButHold(run, REPO, 113, UNTIL - 1)).not.toBeNull()
    expect(await allButHold(run, REPO, 113, UNTIL)).toBeNull()
    expect(vars.has("HOLD_ALL_BUT")).toBe(true)
  })

  test("a failed read holds every PR, a named one too, and so does a value that does not parse", async () => {
    const failing = github((joined) => joined.includes("HOLD_ALL_BUT"))
    expect(await allButHold(failing.run, REPO, 112, NOW)).toContain("HTTP 403")
    for (const value of ["", "112", END, `soon 112`, `${END} all`, `${END} 112,113`]) {
      const { run, vars } = github()
      vars.set("HOLD_ALL_BUT", value)
      expect(await allButHold(run, REPO, 112, NOW)).toContain("does not read")
    }
  })

  test("a new one replaces the standing one", async () => {
    const { run, vars } = github()
    await holdAllBut(run, REPO, [112], UNTIL)
    expect(await holdAllBut(run, REPO, [113], UNTIL + 1)).toMatchObject({ kind: "held" })
    expect(vars.get("HOLD_ALL_BUT")).toEndWith(" 113")
  })

  test("a replace GitHub refuses leaves the standing one, and says so", async () => {
    let refusing = false
    const { run, vars } = github((joined) => refusing && joined.includes("-X PATCH"))
    await holdAllBut(run, REPO, [112], UNTIL)
    const before = vars.get("HOLD_ALL_BUT")
    refusing = true
    expect(await holdAllBut(run, REPO, [113], UNTIL + 1)).toMatchObject({
      kind: "failed",
      line: expect.stringContaining("a standing one, if any, holds as before"),
    })
    expect(vars.get("HOLD_ALL_BUT")).toBe(before)
  })

  test("its lift and one PR's lift leave each other as they were", async () => {
    const { run, vars } = github()
    const path = heldFile()
    await hold(run, of(113), WHY, { now: NOW, path })
    await holdAllBut(run, REPO, [113], UNTIL)
    const file = fileAt(path)
    expect(await lift(run, of(113), path)).toMatchObject({ kind: "lifted" })
    expect(vars.has("HOLD_ALL_BUT")).toBe(true)
    await hold(run, of(113), WHY, { now: NOW, path })
    expect(await liftAllBut(run, REPO)).toMatchObject({ kind: "lifted" })
    expect(vars.has("HOLD_PR_113")).toBe(true)
    expect(fileAt(path)).toEqual(file)
    expect(await liftAllBut(run, REPO)).toMatchObject({ kind: "none" })
  })

  test("a write or a lift GitHub refuses says it failed", async () => {
    for (const part of ["-X PATCH", "-X POST"]) {
      const { run } = github((joined) => joined.includes(part))
      expect(await holdAllBut(run, REPO, [112], UNTIL)).toMatchObject({ kind: "failed" })
    }
    const { run } = github((joined) => joined.includes("-X DELETE"))
    expect(await liftAllBut(run, REPO)).toMatchObject({ kind: "failed" })
  })
})

describe("bun run pr:hold", () => {
  const CLI = join(import.meta.dir, "../../../../../packages/scripts/src/pr-merge/hold-cli.ts")
  // a gh of the test's own, first on PATH, so no call reaches GitHub: it keeps each variable as a file and refuses every write of PR 113
  const bin = mkdtempSync(join(scratch, "bin-"))
  const gh = join(bin, "gh")
  writeFileSync(
    gh,
    `#!/usr/bin/env bun
import { existsSync, readFileSync, unlinkSync, writeFileSync } from "node:fs"
const args = process.argv.slice(2)
const fail = (text) => { console.error(text); process.exit(1) }
const name = args[2] === "POST" ? args[5].slice(5) : args.join(" ").match(/variables\\/(\\w+)/)[1]
const file = import.meta.dir + "/" + name
if (args[2] === "POST" && name === "HOLD_PR_113") fail("gh: Forbidden (HTTP 403)")
if (args[2] === "POST") writeFileSync(file, args[7].slice(6))
else if (!existsSync(file)) fail("gh: Not Found (HTTP 404)")
else if (args[2] === "PATCH") writeFileSync(file, args[7].slice(6))
else if (args[2] === "DELETE") unlinkSync(file)
else console.log(readFileSync(file, "utf8"))
`,
  )
  chmodSync(gh, 0o755)

  const cli = async (path: string, ...args: string[]) => {
    const child = Bun.spawn([process.execPath, "--no-env-file", CLI, ...args], {
      env: {
        ...process.env,
        PATH: `${bin}${delimiter}${process.env.PATH}`,
        PLAYGROUND_HELD_PRS: path,
      },
      stderr: "pipe",
      stdout: "pipe",
    })
    const [out, err, code] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ])
    return { code, err, out }
  }

  test("holds several PRs, prints the lift for the newly held alone, and lifts them", async () => {
    const path = heldFile()
    expect(await cli(path, "111", WHY)).toMatchObject({ code: 0 })
    const batch = await cli(path, "111", "112", "114", "a batch")
    expect(batch).toMatchObject({
      code: 0,
      err: "",
      out: expect.stringContaining("to lift these alone: bun run pr:hold 112 114 --lift"),
    })
    expect(existsSync(join(bin, "HOLD_PR_114"))).toBe(true)
    expect(await cli(path, "112", "114", "--lift")).toMatchObject({ code: 0 })
    expect(existsSync(join(bin, "HOLD_PR_112"))).toBe(false)
    expect(fileAt(path)).toEqual({
      held: { "acme/factory#111": WHY },
      shared: { "acme/factory#111": WHY },
    })
  })

  test("works through every number, names each that failed and exits 1", async () => {
    const path = heldFile()
    const done = await cli(path, "113", "115", WHY)
    expect(done).toMatchObject({ code: 1, err: expect.stringContaining("failed for 113") })
    expect(existsSync(join(bin, "HOLD_PR_115"))).toBe(true)
    expect(Object.keys(fileAt(path).held)).toEqual(["acme/factory#113", "acme/factory#115"])
  })

  test("--all-but holds for 4 hours, or --hours, and --all-but --lift lifts it alone", async () => {
    const path = heldFile()
    const record = join(bin, "HOLD_ALL_BUT")
    // the spawned CLI keeps the real clock under CLOCK_AHEAD_DAYS, so these bounds read it too, with a second for its drift from Date
    const realNow = () => performance.timeOrigin + performance.now()
    for (const [args, hours] of [
      [[], 4],
      [["--hours", "1.5"], 1.5],
    ] as const) {
      const before = realNow() - 1000
      expect(await cli(path, "--all-but", "112", "114", ...args)).toMatchObject({
        code: 0,
        err: "",
      })
      const [until, ...but] = readFileSync(record, "utf8").split(" ")
      expect(but).toEqual(["112", "114"])
      expect(Date.parse(until!)).toBeGreaterThanOrEqual(before + hours * 3_600_000)
      expect(Date.parse(until!)).toBeLessThanOrEqual(realNow() + 1000 + hours * 3_600_000)
    }
    expect(await cli(path, "--all-but", "--lift")).toMatchObject({ code: 0 })
    expect(existsSync(record)).toBe(false)
    for (const args of [
      ["--all-but"],
      ["--all-but", "acme/other#9"],
      ["--all-but", "112", "a reason"],
      ["--all-but", "112", "--hours", "0"],
      ["--all-but", "112", "--hours", "soon"],
      ["--all-but", "112", "--lift"],
      ["112", WHY, "--hours", "1"],
    ])
      expect(await cli(path, ...args)).toMatchObject({
        code: 1,
        out: expect.stringContaining("Usage: bun run pr:hold"),
      })
    expect(existsSync(record)).toBe(false)
    expect(fileAt(path)).toBeUndefined()
  })

  test("a missing reason, a blank one or a word that is no PR prints the usage and writes nothing", async () => {
    const path = heldFile()
    for (const args of [[], ["112"], ["112", "113"], ["112", " "], ["112", "x", WHY], ["--lift"]])
      expect(await cli(path, ...args)).toMatchObject({
        code: 1,
        out: expect.stringContaining("Usage: bun run pr:hold"),
      })
    expect(fileAt(path)).toBeUndefined()
  })
})
