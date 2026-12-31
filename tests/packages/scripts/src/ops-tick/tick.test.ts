import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test"
import {
  appendFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs"
import { tmpdir, userInfo } from "node:os"
import { dirname, join } from "node:path"

import { setSessionNames } from "../../../../../packages/config/src/kinds"
import {
  GH_HANGS,
  GH_TIMEOUT_MS,
  ghTimedOut,
  KEYRING_LOCKED,
} from "../../../../../packages/scripts/src/gh-read"
import { cycle as flowCycle, readProcs } from "../../../../../packages/scripts/src/ops-flow/flow"
import { run as realRun } from "../../../../../packages/scripts/src/ops-job/job"
import {
  autoEnd,
  beat as heartbeat,
  type Beat,
  BEATS,
  CHILD_LINES,
  type Context,
  cronMatches,
  cycle,
  flowBeat,
  GH_OFFLINE,
  GH_OFFLINE_WAIT_MS,
  ghAuth,
  leadOf,
  nextDue,
  once,
  resultOf,
  runSlotHold,
  runner,
  switchAccount,
  TOKEN_INVALID,
  trashPurge,
} from "../../../../../packages/scripts/src/ops-tick/tick"
import type { Line } from "../../../../../scripts/ops/optimizer/auto_end"
import { procDir, withProc } from "../../../../scripts/fixtures/proc"
import { storeWith } from "../../../../scripts/hooks/render-set"
import { OLD, OLD_AS_NAMES, SEEDED_NAMES } from "../../../../session-names"
import { watchTorn } from "../torn-reads"
import { type Answers, fakeRun } from "./fake-run"

// A machine whose sessions.names keep the old names, which this file's fallbacks name.
beforeAll(() => setSessionNames(OLD_AS_NAMES))
afterAll(() => setSessionNames(SEEDED_NAMES))

const dirs: string[] = []
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { force: true, recursive: true })
})

// A scratch acme folder: ops under it, the roster beside it.
const scratch = (): string => {
  const acme = join(realpathSync(mkdtempSync(join(tmpdir(), "ops-tick-"))), OLD.dispatcher)
  dirs.push(acme)
  mkdirSync(join(acme, "ops"), { recursive: true })
  return join(acme, "ops")
}

// Machine wall time, as the old crons read it.
const at = (hour: number, minute: number) => new Date(2026, 9, 19, hour, minute, 10)

// A fake context: each script's answer by a word of its argv (fakeRun), every run and every line sent recorded; a line holding a word of fails throws, as notify.sh failing does.
const fake = (ops: string, now: Date, answers: Answers = {}, fails: string[] = []) => {
  const { inputs, run, runs } = fakeRun(answers)
  const sent: { text: string; to: string }[] = []
  const ctx: Context = {
    now,
    ops,
    repo: "/repo",
    run,
    send: async (to, text) => {
      if (fails.some((word) => text.includes(word))) throw new Error("notify.sh exited 1")
      sent.push({ text, to })
      return true
    },
  }
  return { ctx, inputs, runs, sent }
}

const beat = (name: string) => BEATS.find((b) => b.name === name)!

const QUIET_LOAD = { "vm.loadavg": "{ 2.10 9.40 4.00 }" }

// ps's lines as the load report reads them: etime, CPU, pid, command
const PS =
  "  25:00  300.0  4242 /Users/me/.bun/bin/bun\n  20:00  90.0   311 /Applications/cmux.app/Contents/MacOS/cmux\n  13:20  10.0   12 launchd\n  08:20  0.0  1 kernel_task\n  05:00  0.0  2 idle"

// bun run ask new's stdout, the posted item's id on a line of its own
const ASKED = { "ask new": "f167b6b9-f570-4f15-a4b4-eb15b8c4876f\n#i601\n" }

// The Inbox alerts a beat posted, by their titles
const alertTitles = (inputs: string[]) => inputs.map((input) => JSON.parse(input).title)

describe("up", () => {
  test("runs ops-up every 5 minutes and tells ops each line it prints once, until the line changes (#1275)", async () => {
    const ops = scratch()
    const up = beat("up")
    expect(up.cron).toBe("*/5 * * * *")
    const said = "started ops-dashboard in herdr (heartbeat 7m old)"
    const first = fake(ops, at(13, 5), { "up.py": said })
    await up.run(first.ctx)
    expect(first.runs).toEqual([["python3", "-I", "/repo/scripts/ops/up.py"]])
    expect(first.sent).toEqual([{ text: said, to: "ops" }])
    const failed = "could not start ops-dashboard in herdr (process gone); see up.log"
    const again = fake(ops, at(13, 10), { "up.py": `${said}\n${failed}` })
    await up.run(again.ctx)
    expect(again.sent).toEqual([{ text: failed, to: "ops" }])
    const quiet = fake(ops, at(13, 15), { "up.py": failed })
    await up.run(quiet.ctx)
    expect(quiet.sent).toEqual([])
  })
})

// the sweep's ends, each line to its lead, and a session it could not end told twice for one reason, then once as a fault.
describe("auto-end", () => {
  test("runs every 5 minutes, sends each end to its lead once, a refusal twice, then one fault with the count", async () => {
    const ops = scratch()
    expect(beat("auto-end").cron).toBe("*/5 * * * *")
    const refused = {
      text: "Not ended q6dmtb-worker (worker-prs-done (merged)): uncommitted work in /wt; push it, then close it",
      to: "builder",
    }
    const ended = { text: "Ended m4tqzr-reviewer: checker-pr-done (merged)", to: "builder" }
    const first = fake(ops, at(13, 5))
    await autoEnd(async () => [ended, refused])(first.ctx)
    expect(first.sent).toEqual([ended, refused])
    const beats = []
    for (const [minute, said] of [
      [10, [refused]],
      [15, []],
      [20, [refused]],
      [25, [refused]],
    ] as const) {
      const next = fake(ops, at(13, minute))
      await autoEnd(async () => [...said])(next.ctx)
      beats.push(next.sent)
    }
    const fault = { ...refused, text: `Fault, 3 tries with one reason: ${refused.text}` }
    expect(beats).toEqual([[refused], [], [fault], []])
    const resumed = { text: "Ended q6dmtb-worker: worker-prs-done (merged)", to: "builder" }
    await autoEnd(async () => [resumed])(fake(ops, at(13, 30)).ctx)
    const held = fake(ops, at(13, 35))
    await autoEnd(async () => [refused])(held.ctx)
    expect(held.sent).toEqual([refused])
  })

  test("a carried move's line goes out as it is made, once, though the run throws after it (PG-4744)", async () => {
    const ops = scratch()
    const [moved, kept, ended] = ["removed /pad", "kept /pad-2", "Ended m4tqzr-reviewer"].map(
      (text) => ({ text, to: "builder" }),
    ) as [Line, Line, Line]
    const stopped = fake(ops, at(13, 5))
    let before: unknown
    const run = autoEnd(async (_, say) => {
      await say(moved)
      await say(kept)
      before = [...stopped.sent]
      throw new Error("the run broke off")
    })
    await expect(run(stopped.ctx)).rejects.toThrow("the run broke off")
    expect(before).toEqual([moved, kept])
    // the next beat has the second move's line again beside a new one, and the one after says nothing new
    const more = { text: "removed /pad-3", to: "builder" }
    const beats = []
    for (const minute of [10, 15]) {
      const next = fake(ops, at(13, minute))
      const ends = autoEnd(async (_, say) => {
        for (const line of [kept, more]) await say(line)
        return [kept, more, ended]
      })
      await ends(next.ctx)
      beats.push(next.sent)
    }
    expect(beats).toEqual([[more, ended], []])
  })
})

describe("cron", () => {
  test("reads minute lists, steps and hours in machine wall time", () => {
    expect(cronMatches("3,18,33,48 * * * *", at(13, 33))).toBe(true)
    expect(cronMatches("3,18,33,48 * * * *", at(13, 34))).toBe(false)
    expect(cronMatches("*/5 * * * *", at(9, 55))).toBe(true)
    expect(cronMatches("7 */2 * * *", at(14, 7))).toBe(true)
    expect(cronMatches("7 */2 * * *", at(13, 7))).toBe(false)
    expect(cronMatches("13 21 * * *", at(21, 13))).toBe(true)
  })

  test("names the next due minute", () => {
    expect(nextDue("13 21 * * *", at(13, 0))).toEqual(new Date(2026, 9, 19, 21, 13))
    expect(nextDue("*/5 * * * *", at(13, 3))).toEqual(new Date(2026, 9, 19, 13, 5))
  })

  test("refuses a cron it cannot read", () => {
    expect(() => cronMatches("every 5", at(1, 1))).toThrow()
    expect(() => cronMatches("61 * * * *", at(1, 1))).toThrow()
  })
})

describe("roll gate", () => {
  test("names a paused file over 30 minutes old to ops, once a file, and leaves roll-now unwritten (#1253)", async () => {
    const ops = scratch()
    mkdirSync(join(ops, "dashboard"))
    writeFileSync(join(ops, "dashboard", "paused"), "")
    const now = at(13, 0)
    utimesSync(
      join(ops, "dashboard", "paused"),
      (now.getTime() - 45 * 60_000) / 1000,
      (now.getTime() - 45 * 60_000) / 1000,
    )
    const first = fake(ops, now)
    await beat("roll-gate").run(first.ctx)
    expect(await Bun.file(join(ops, "dashboard", "roll-now")).exists()).toBe(false)
    expect(first.sent).toEqual([{ text: "ops/dashboard/paused is 45 min old", to: "ops" }])
    const again = fake(ops, at(13, 5))
    await beat("roll-gate").run(again.ctx)
    expect(again.sent).toEqual([])
  })

  test("a paused chase whose minutes change each run goes out once, as it reads then, after the relay was down for 5 runs", async () => {
    const ops = scratch()
    mkdirSync(join(ops, "dashboard"))
    const paused = join(ops, "dashboard", "paused")
    writeFileSync(paused, "")
    utimesSync(paused, at(13, 0), at(13, 0))
    const jobs = runner()
    const lines: string[] = []
    for (const minute of [35, 40, 45, 50, 55]) {
      const { ctx } = fake(ops, at(13, minute), {}, ["paused is"])
      await Promise.all(cycle(ctx, jobs, [beat("roll-gate")]))
      expect(resultOf(jobs)).toBe("roll-gate: send to ops failed: notify.sh exited 1")
    }
    for (const hour of [14, 15]) {
      const { ctx, sent } = fake(ops, new Date(2026, 9, 19, hour, 0, 10))
      await Promise.all(cycle(ctx, jobs, [beat("roll-gate")]))
      lines.push(...sent.map((line) => `${line.to}: ${line.text}`))
    }
    expect(lines).toEqual(["ops: ops/dashboard/paused is 60 min old"])
    expect(resultOf(jobs)).toBe("ok")
  })

  test("a quiet run, with no paused file, writes nothing, so the dashboard's roll holds stand", async () => {
    const ops = scratch()
    const { ctx, sent } = fake(ops, at(13, 0))
    await beat("roll-gate").run(ctx)
    expect(await Bun.file(join(ops, "dashboard", "roll-now")).exists()).toBe(false)
    expect(sent).toEqual([])
  })
})

// A run-slot holder over 15 minutes alerts both leads from ops-tick's own flow beat, while jobs.opsFlow is on.
describe("flow beat", () => {
  const holder = (ops: string, since: string) => {
    mkdirSync(join(ops, "run-slot"), { recursive: true })
    writeFileSync(join(ops, "run-slot.holder"), `tester-deft-heron ${process.pid} ${since}\n`)
  }
  const outbox = (ops: string): string[] =>
    existsSync(join(ops, "outbox", "ops-flow.jsonl"))
      ? readFileSync(join(ops, "outbox", "ops-flow.jsonl"), "utf8")
          .split("\n")
          .filter(Boolean)
      : []
  const on = (ops: string) => storeWith(join(ops, ".."), {}, { "jobs.opsFlow": { enabled: true } })

  test("it reads the process table asynchronously, and lists this process", async () => {
    const procs = readProcs()
    expect(procs).toBeInstanceOf(Promise)
    expect((await procs).some((proc) => proc.pid === process.pid)).toBe(true)
  })

  test("is a beat of ops-tick, every minute", () => {
    const flow = BEATS.find((b) => b.name === "flow")!
    expect(flow.cron).toBe("* * * * *")
  })

  test("raises nothing while jobs.opsFlow is off, which a fresh store reads as", async () => {
    const ops = scratch()
    holder(ops, new Date(at(13, 0).getTime() - 20 * 60_000).toISOString())
    await flowBeat(fake(ops, at(13, 0)).ctx)
    expect(outbox(ops)).toEqual([])
  })

  test("alerts both leads once for a hold over 15 minutes while it is on, in the outbox file the old job wrote", async () => {
    const ops = scratch()
    on(ops)
    holder(ops, new Date(at(13, 0).getTime() - 20 * 60_000).toISOString())
    await flowBeat(fake(ops, at(13, 0)).ctx)
    expect(outbox(ops)).toHaveLength(2)
    await flowBeat(fake(ops, at(13, 1)).ctx)
    expect(outbox(ops)).toHaveLength(2)
    const log = readFileSync(join(ops, "flow", "launchd.log"), "utf8")
      .trim()
      .split("\n")
    expect(log).toEqual([`${at(13, 0).toISOString()} ok, 2 queued`])
  })

  test("a process table that cannot be read still writes the heartbeat, failing with the reason, and logs it", async () => {
    const ops = scratch()
    on(ops)
    const path = process.env.PATH
    process.env.PATH = join(ops, "no-bin")
    try {
      await expect(flowBeat(fake(ops, at(13, 0)).ctx)).rejects.toThrow(/^ops-flow: /)
    } finally {
      process.env.PATH = path
    }
    const beat = JSON.parse(readFileSync(join(ops, "ops-flow.json"), "utf8"))
    expect(beat.lastResult).not.toBe("ok")
    expect(readFileSync(join(ops, "flow", "launchd.log"), "utf8")).toContain(beat.lastResult)
  })

  test("writes ops/ops-flow.json each run it is on, the heartbeat the board and the health beat read, and none while it is off", async () => {
    const ops = scratch()
    await flowBeat(fake(ops, at(13, 0)).ctx)
    expect(existsSync(join(ops, "ops-flow.json"))).toBe(false)
    on(ops)
    await flowBeat(fake(ops, at(13, 1)).ctx)
    const beat = JSON.parse(readFileSync(join(ops, "ops-flow.json"), "utf8"))
    expect(beat).toMatchObject({
      cycleSeconds: 60,
      job: "ops-flow",
      lastResult: "ok",
      pid: process.pid,
    })
    expect(beat.lastBeatAt).toBe(at(13, 1).toISOString())
  })

  test("the old job and the beat never both alert one hold: they share flow/state.json", async () => {
    const ops = scratch()
    on(ops)
    holder(ops, new Date(at(13, 0).getTime() - 20 * 60_000).toISOString())
    const procs = [{ command: "bun run test", pid: process.pid }]
    const whoOf = async (kind: string) => kind
    await flowCycle({ data: join(ops, ".."), now: at(13, 0), procs, whoOf })
    await flowBeat(fake(ops, at(13, 0)).ctx)
    expect(outbox(ops)).toHaveLength(2)
  })

  test("the runner: a beat that never ends holds no other beat", async () => {
    const ops = scratch()
    const hung = new Promise<void>(() => {})
    const quick: string[] = []
    const beats = [
      { cron: "* * * * *", name: "flow", run: () => hung, to: "x" },
      { cron: "* * * * *", name: "quick", run: async () => void quick.push("done"), to: "x" },
    ]
    const state = runner({ log: () => {} })
    const running = cycle(fake(ops, at(13, 0)).ctx, state, beats)
    await running[1]
    expect(quick).toEqual(["done"])
    expect(state.running.has("flow")).toBe(true)
  })
})

// #1779: a run-slot hold past 30 minutes while a waiter queues is told to ops once per hold.
describe("run-slot hold", () => {
  const iso = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z")
  // A pid known dead: a child spawned and awaited is gone by the time it returns
  const deadPid = async (): Promise<number> => {
    const child = Bun.spawn(["true"])
    await child.exited
    return child.pid
  }
  const hold = (
    ops: string,
    slot: string,
    who: string,
    pid: number,
    sinceMs: number,
    waiters: string[],
  ) => {
    writeFileSync(join(ops, `${slot}.holder`), `${who} ${pid} ${iso(sinceMs)} 4 3\n`)
    mkdirSync(join(ops, "run-slot.waiters"), { recursive: true })
    for (const ticket of waiters) writeFileSync(join(ops, "run-slot.waiters", ticket), "")
    appendFileSync(
      join(ops, "run-slot.runs.log"),
      `2026-10-19T12:00:00Z ask ${who} ${pid} bun run test:file tests/scripts/long.test.ts\n`,
    )
  }
  // Counts the Bun.file calls that name run-slot.runs.log during run()
  const runsLogReads = async (run: () => Promise<void>): Promise<number> => {
    const spy = spyOn(Bun, "file")
    try {
      await run()
      return spy.mock.calls.filter((c) => String(c[0]).endsWith("run-slot.runs.log")).length
    } finally {
      spy.mockRestore()
    }
  }

  test("a hold past 30 minutes with a waiter queued tells ops once, naming the holder, its command and its run time", async () => {
    const ops = scratch()
    const now = at(13, 10)
    const since = now.getTime() - 40 * 60_000
    hold(ops, "run-slot", "g7wkr2-worker", process.pid, since, [
      `1760000000-${process.pid}-y8wqk2-worker`,
    ])
    hold(ops, "run-slot-2", "k3v9q2-worker", process.pid, now.getTime() - 10 * 60_000, [])
    hold(ops, "run-slot-6", "m5rtv8-worker", process.pid, since, [])
    const { ctx, sent } = fake(ops, now)
    await runSlotHold(ctx)
    expect(sent).toEqual(
      [
        ["g7wkr2-worker", "run-slot"],
        ["m5rtv8-worker", "run-slot-6"],
      ].map(([who, slot]) => ({
        text: `run-slot: ${who}'s run has held ${slot} for 40 min while 1 waiter queues: bun run test:file tests/scripts/long.test.ts (pid ${process.pid}, since ${iso(since)})`,
        to: "ops",
      })),
    )
  })

  test("a hold past 30 minutes with no live waiter queued tells ops nothing", async () => {
    const ops = scratch()
    const now = at(13, 10)
    const dead = await deadPid()
    hold(ops, "run-slot", "g7wkr2-worker", process.pid, now.getTime() - 40 * 60_000, [
      `1760000000-${dead}-y8wqk2-worker`,
    ])
    const { ctx, sent } = fake(ops, now)
    await runSlotHold(ctx)
    expect(sent).toEqual([])
  })

  test("a due hold with no waiter at all reads no runs.log and sends nothing", async () => {
    const ops = scratch()
    const now = at(13, 10)
    hold(ops, "run-slot", "g7wkr2-worker", process.pid, now.getTime() - 40 * 60_000, [])
    const { ctx, sent } = fake(ops, now)
    const reads = await runsLogReads(() => runSlotHold(ctx))
    expect(sent).toEqual([])
    expect(reads).toBe(0)
  })

  test("a second pass on the same hold tells nothing more", async () => {
    const ops = scratch()
    const now = at(13, 10)
    hold(ops, "run-slot", "g7wkr2-worker", process.pid, now.getTime() - 40 * 60_000, [
      `1760000000-${process.pid}-y8wqk2-worker`,
    ])
    const first = fake(ops, now)
    await runSlotHold(first.ctx)
    expect(first.sent).toHaveLength(1)
    const second = fake(ops, at(13, 15))
    const reads = await runsLogReads(() => runSlotHold(second.ctx))
    expect(second.sent).toEqual([])
    expect(reads).toBe(0)
  })

  test("a pass with no hold due reads no runs.log, and sends nothing", async () => {
    const ops = scratch()
    const now = at(13, 10)
    hold(ops, "run-slot", "g7wkr2-worker", process.pid, now.getTime() - 10 * 60_000, [
      `1760000000-${process.pid}-y8wqk2-worker`,
    ])
    const { ctx, sent } = fake(ops, now)
    const reads = await runsLogReads(() => runSlotHold(ctx))
    expect(sent).toEqual([])
    expect(reads).toBe(0)
  })

  test("a due hold still alerts once, reading runs.log once", async () => {
    const ops = scratch()
    const now = at(13, 10)
    const since = now.getTime() - 40 * 60_000
    hold(ops, "run-slot", "g7wkr2-worker", process.pid, since, [
      `1760000000-${process.pid}-y8wqk2-worker`,
    ])
    const { ctx, sent } = fake(ops, now)
    const reads = await runsLogReads(() => runSlotHold(ctx))
    expect(sent).toEqual([
      {
        text: `run-slot: g7wkr2-worker's run has held run-slot for 40 min while 1 waiter queues: bun run test:file tests/scripts/long.test.ts (pid ${process.pid}, since ${iso(since)})`,
        to: "ops",
      },
    ])
    expect(reads).toBe(1)
  })
})

describe("tick", () => {
  const MARKS = [
    "acme@example.com: week 91% (resets Tue 14:00Z), rate 1.2%/h over 1h; today 10% spent",
    "ALERT 90 acme@example.com: week at 91%, past 90%",
    "ALERT 98 pride@example.com: week at 98%, past 98%",
  ].join("\n")

  test(`routes each alert as the old tick did: usage marks to the builder, a switch due and near-limit lines to ${OLD.dispatcher}`, async () => {
    const { ctx, inputs, sent } = fake(scratch(), at(13, 3), {
      "login-flip.py": "switch due: move to pride@",
      "near-limit.py": "ALERT 5h acme@: 5-hour window at 86%\nweek passed 80% on pride@",
      "pcpu=": PS,
      "vm.loadavg": "{ 12.00 16.50 9.00 }",
      "week-marks.py": MARKS,
    })
    await beat("tick").run(ctx)
    expect(sent).toEqual([
      { text: "ALERT 90 acme@example.com: week at 91%, past 90%", to: "builder" },
      { text: "ALERT 98 pride@example.com: week at 98%, past 98%", to: "dispatcher" },
      { text: "ALERT 98 pride@example.com: week at 98%, past 98%", to: "builder" },
      { text: `usage: ${MARKS.split("\n")[0]}`, to: "builder" },
      { text: "switch due: move to pride@", to: "dispatcher" },
      {
        text: "load5 16.5: bun pid 4242: 300% CPU cmux pid 311: 90% CPU launchd pid 12: 10% CPU kernel_task pid 1: 0% CPU",
        to: "builder",
      },
      { text: "ALERT 5h acme@: 5-hour window at 86%", to: "builder" },
      { text: "week passed 80% on pride@", to: "dispatcher" },
    ])
    expect(inputs).toEqual([])
  })

  test("a young process and the scan's own ps stay off the load line", async () => {
    const { ctx, sent } = fake(scratch(), at(13, 18), {
      "vm.loadavg": "{ 2.10 16.50 4.00 }",
      "pcpu=": [
        "  00:02  600.0  9999 cargo",
        "  00:06  200.0  8888 ps",
        "  25:00  300.0  4242 bun",
      ].join("\n"),
    })
    await beat("tick").run(ctx)
    expect(sent).toEqual([{ text: "load5 16.5: bun pid 4242: 300% CPU", to: "builder" }])
  })

  test("a 97% week line goes to the dispatcher and the builder, and posts no Inbox card", async () => {
    const { ctx, inputs, sent } = fake(scratch(), at(13, 18), {
      ...QUIET_LOAD,
      "week-marks.py": "ALERT 97 pride@example.com: week at 97%, past 97%",
    })
    await beat("tick").run(ctx)
    const line = "ALERT 97 pride@example.com: week at 97%, past 97%"
    expect(sent).toEqual([
      { text: line, to: "dispatcher" },
      { text: line, to: "builder" },
    ])
    expect(inputs).toEqual([])
  })

  test("a failed send mid-beat keeps the beat's other sends, is named on the heartbeat and goes again at the next run", async () => {
    const ops = scratch()
    const state = runner()
    const first = fake(
      ops,
      at(13, 3),
      {
        ...QUIET_LOAD,
        "near-limit.py": "week passed 80% on pride@",
        "week-marks.py": MARKS,
      },
      ["ALERT 98"],
    )
    await Promise.all(cycle(first.ctx, state, [beat("tick")]))
    expect(first.sent.map((line) => line.text)).toEqual([
      "ALERT 90 acme@example.com: week at 91%, past 90%",
      `usage: ${MARKS.split("\n")[0]}`,
      "week passed 80% on pride@",
    ])
    expect(first.inputs).toEqual([])
    expect(resultOf(state)).toBe(
      "tick: send to dispatcher failed: notify.sh exited 1; send to builder failed: notify.sh exited 1",
    )
    const next = fake(ops, at(13, 18), QUIET_LOAD)
    await Promise.all(cycle(next.ctx, state, [beat("tick")]))
    expect(next.sent).toEqual([
      { text: "ALERT 98 pride@example.com: week at 98%, past 98%", to: "dispatcher" },
      { text: "ALERT 98 pride@example.com: week at 98%, past 98%", to: "builder" },
    ])
    expect(resultOf(state)).toBe("ok")
  })

  test("a load line whose reading changes each tick goes out once, as it reads then, after the relay was down for 5 ticks", async () => {
    const ops = scratch()
    const jobs = runner()
    const busy = (load5: number) => ({
      "pcpu=": " 25:00  300.0  4242 bun",
      "vm.loadavg": `{ 12.00 ${load5}.00 9.00 }`,
    })
    for (const [i, hour] of [13, 14, 15, 16, 17].entries()) {
      const { ctx } = fake(ops, at(hour, 18), busy(16 + i), ["load5"])
      await Promise.all(cycle(ctx, jobs, [beat("tick")]))
      expect(resultOf(jobs)).toBe("tick: send to builder failed: notify.sh exited 1")
    }
    const { ctx, sent } = fake(ops, at(18, 18), busy(25))
    await Promise.all(cycle(ctx, jobs, [beat("tick")]))
    expect(sent).toEqual([{ text: "load5 25: bun pid 4242: 300% CPU", to: "builder" }])
    expect(resultOf(jobs)).toBe("ok")
  })

  const usageAt = (ops: string, resetsAt: number) =>
    writeFileSync(
      join(ops, "..", "usage.json"),
      JSON.stringify({ rate_limits: { seven_day: { resets_at: resetsAt } } }),
    )

  test("the hourly usage line goes out when the week rose 10 points, fell, or is another account's or week's, and 31, 31 and 32% send one", async () => {
    const ops = join(scratch(), "ops")
    mkdirSync(ops)
    usageAt(ops, 1_000_000)
    const told = async (hour: number, line: string) => {
      const { ctx, sent } = fake(ops, at(hour, 3), { ...QUIET_LOAD, "week-marks.py": line })
      await beat("tick").run(ctx)
      return sent.length
    }
    const week = (share: number, account = "acme") =>
      `${account}@example.com: week ${share}% (resets Tue 14:00Z)`
    expect([await told(9, week(31)), await told(10, week(31)), await told(11, week(32))]).toEqual([
      1, 0, 0,
    ])
    expect(await told(12, week(41))).toBe(1)
    expect(await told(13, week(45))).toBe(0)
    expect(await told(14, week(3))).toBe(1)
    expect(await told(15, week(5, "spare"))).toBe(1)
    usageAt(ops, 1_604_800)
    expect(await told(16, week(6, "spare"))).toBe(1)
    const other = "guest@example.com: not a factory account; nothing counted"
    expect([await told(17, other), await told(18, other)]).toEqual([1, 0])
  })

  const roomy = async (ops: string, hour: number, minute: number, load5: number, load1 = 2) => {
    const { ctx, sent } = fake(ops, at(hour, minute), {
      "hw.ncpu": "16",
      "vm.loadavg": `{ ${load1}.00 ${load5}.00 4.00 }`,
    })
    await beat("tick").run(ctx)
    return sent.map((line) => line.text).filter((text) => text.startsWith("room:"))
  }

  test("a room line goes to the builder once load5 has stayed under 8 for 10 minutes, and a second inside 30 minutes is held", async () => {
    const ops = scratch()
    expect(await roomy(ops, 13, 18, 3)).toEqual([])
    const [line] = await roomy(ops, 13, 33, 3)
    expect(line).toBe(
      "room: load5 3 has stayed under 8 for 15 minutes, and max(load1, load5) 3 leaves 9 under the spawn gate's load line of 12 for a medium start: start ready lanes up to that (recent starts count on top; memory, slots, sessions and usage can still refuse)",
    )
    expect(await roomy(ops, 13, 48, 3)).toEqual([])
    expect(await roomy(ops, 14, 3, 3)).toHaveLength(1)
    expect(await roomy(ops, 14, 18, 3)).toEqual([])
    expect(await roomy(ops, 14, 33, 9)).toEqual([])
    expect(await roomy(ops, 14, 48, 3)).toEqual([])
    expect(await roomy(ops, 15, 3, 3)).toHaveLength(1)
  })

  test("no room line while the load the spawn gate reads is at its line, however low load5 is", async () => {
    const ops = scratch()
    expect(await roomy(ops, 13, 18, 3, 40)).toEqual([])
    expect(await roomy(ops, 13, 33, 3, 40)).toEqual([])
  })

  test("a gap in the readings starts the low-load count again", async () => {
    const ops = scratch()
    expect(await roomy(ops, 1, 18, 3)).toEqual([])
    expect(await roomy(ops, 9, 18, 3)).toEqual([])
    expect(await roomy(ops, 9, 33, 3)).toHaveLength(1)
  })

  test("a quiet run sends nothing and posts no Inbox alert", async () => {
    const { ctx, inputs, sent } = fake(scratch(), at(13, 18), {
      ...QUIET_LOAD,
      "week-marks.py": "acme@example.com: week 40%",
    })
    await beat("tick").run(ctx)
    expect(sent).toEqual([])
    expect(inputs).toEqual([])
  })

  // A week alert card an earlier tick posted, as it kept it
  const seedWeekAlert = (ops: string, account: string, mark: number) => {
    mkdirSync(join(ops, "tick"), { recursive: true })
    writeFileSync(
      join(ops, "tick", "week-alerts.json"),
      JSON.stringify([{ account, by: OLD.ops, id: "f167b6b9-f570-4f15-a4b4-eb15b8c4876f", mark }]),
    )
  }

  // PG-1349: a week alert waited in the owner's Inbox for the owner's Done after its week had reset
  test("an Inbox week alert resolves itself once usage.json reads that account's week back under its mark, and stays while the week is over it (PG-1349)", async () => {
    const ops = scratch()
    writeFileSync(
      join(ops, "..", "roster.json"),
      JSON.stringify({ agents: [{ kind: "ops", name: OLD.ops, role: "manager" }] }),
    )
    const reading = (login: number, spare: number) =>
      writeFileSync(
        join(ops, "..", "usage.json"),
        JSON.stringify({
          account: "acme@example.com",
          accounts: { "pride@example.com": { week: spare } },
          rate_limits: { seven_day: { used_percentage: login } },
        }),
      )
    const resolves = (runs: string[][]) => runs.filter((argv) => argv.includes("resolve"))
    const quiet = { ...QUIET_LOAD, "week-marks.py": "acme@example.com: week 91%" }
    reading(91, 98)
    seedWeekAlert(ops, "pride@example.com", 98)
    const over = fake(ops, at(13, 18), quiet)
    await beat("tick").run(over.ctx)
    expect(resolves(over.runs)).toEqual([])
    reading(91, 2)
    const reset = fake(ops, at(13, 33), quiet)
    await beat("tick").run(reset.ctx)
    expect(resolves(reset.runs)).toEqual([
      [
        "bun",
        "run",
        "--silent",
        "--cwd",
        "/repo",
        "ask",
        "resolve",
        "f167b6b9-f570-4f15-a4b4-eb15b8c4876f",
        "--by",
        OLD.ops,
        "--note",
        "pride@example.com's week reset: now 2%",
      ],
    ])
    const after = fake(ops, at(13, 48), quiet)
    await beat("tick").run(after.ctx)
    expect(resolves(after.runs)).toEqual([])
  })

  test("a week alert whose item is gone is dropped, and one whose resolve fails is tried again on the next tick (PG-1349)", async () => {
    const ops = scratch()
    writeFileSync(
      join(ops, "..", "usage.json"),
      JSON.stringify({
        account: "pride@example.com",
        rate_limits: { seven_day: { used_percentage: 98 } },
      }),
    )
    seedWeekAlert(ops, "pride@example.com", 97)
    writeFileSync(
      join(ops, "..", "usage.json"),
      JSON.stringify({
        account: "pride@example.com",
        rate_limits: { seven_day: { used_percentage: 1 } },
      }),
    )
    const quiet = { ...QUIET_LOAD, "week-marks.py": "pride@example.com: week 1%" }
    const failing = fake(ops, at(13, 18), {
      ...quiet,
      "ask resolve": { code: 1, err: "ask: the dashboard is down\n" },
    })
    await expect(beat("tick").run(failing.ctx)).rejects.toThrow("ask: the dashboard is down")
    const gone = fake(ops, at(13, 33), {
      ...quiet,
      "ask resolve": { code: 1, err: "ask: no inbox item f167b6b9-f570-4f15-a4b4-eb15b8c4876f\n" },
    })
    await beat("tick").run(gone.ctx)
    expect(gone.runs.filter((argv) => argv.includes("resolve"))).toHaveLength(1)
    const after = fake(ops, at(13, 48), quiet)
    await beat("tick").run(after.ctx)
    expect(after.runs.filter((argv) => argv.includes("resolve"))).toEqual([])
  })
})

describe("sweep", () => {
  const UP = [
    "/m/scripts/spawn.sh resume worker-x /m 1111 --backend claude",
    '  then SendMessage worker-x: "cmux restarted; re-read your roster task."',
    `/m/scripts/spawn.sh resume ${OLD.planner} /m 2222`,
    "/m/scripts/spawn.sh resume reviewer-q /m 3333",
    "/m/scripts/spawn.sh resume runner-y /m 4444",
    "/m/scripts/spawn.sh resume worker-parked /m 5555",
    "/m/scripts/spawn.sh resume probe-z /m 6666",
    "/m/scripts/spawn.sh resume worker-done /m 7777",
    "runner-y (pid 42, /m) runs without the factory's hooks: respawn it from its handoff",
  ].join("\n")

  const withRoster = (ops: string) => {
    writeFileSync(
      join(ops, "..", "roster.json"),
      JSON.stringify({
        agents: [
          { name: OLD.builder, status: "working" },
          { name: OLD.ops, status: "working" },
          { name: "worker-x", status: "working" },
          { name: OLD.planner },
          { name: "reviewer-q", worker: OLD.ops },
          { name: "runner-y" },
          { name: "worker-parked", status: "parked" },
          { name: "worker-done", status: "done" },
        ],
      }),
    )
  }

  test("sends each felled session to its lead once, and names a load past 30 once", async () => {
    const ops = scratch()
    const now = at(13, 7)
    withRoster(ops)
    const { ctx, sent } = fake(ops, now, {
      "--sessions": UP,
      "vm.loadavg": "{ 30.00 31.00 20.00 }",
    })
    await beat("sweep").run(ctx)
    expect(sent).toEqual([
      {
        text: 'Felled: /m/scripts/spawn.sh resume worker-x /m 1111 --backend claude then SendMessage worker-x: "cmux restarted; re-read your roster task."',
        to: "builder",
      },
      { text: `Felled: /m/scripts/spawn.sh resume ${OLD.planner} /m 2222`, to: "dispatcher" },
      { text: "Felled: /m/scripts/spawn.sh resume reviewer-q /m 3333", to: "ops" },
      { text: "Felled: /m/scripts/spawn.sh resume runner-y /m 4444", to: "ops" },
      { text: "load5 31 (passed 30); lanes drop to 12", to: "dispatcher" },
      { text: "load5 31: lanes drop to 12", to: "ops" },
    ])
    const again = fake(ops, at(13, 37), { "--sessions": UP, "vm.loadavg": "{ 25.00 25.00 20.00 }" })
    withRoster(ops)
    await beat("sweep").run(again.ctx)
    expect(again.sent).toEqual([])
    const cleared = fake(ops, at(14, 7), { "vm.loadavg": "{ 10.00 20.00 20.00 }" })
    await beat("sweep").run(cleared.ctx)
    expect(existsSync(join(ops, "tick", "load-told"))).toBe(false)
  })

  test("a worker whose boss is felled in the same list goes to the builder", async () => {
    const ops = scratch()
    writeFileSync(
      join(ops, "..", "roster.json"),
      JSON.stringify({
        agents: [
          { name: OLD.builder, status: "working" },
          { name: OLD.planner, status: "working" },
          { name: "worker-p", reportsTo: OLD.planner, status: "working" },
        ],
      }),
    )
    const { ctx, sent } = fake(ops, at(13, 7), {
      ...QUIET_LOAD,
      "--sessions": [
        `/m/scripts/spawn.sh resume ${OLD.planner} /m 1`,
        "/m/scripts/spawn.sh resume worker-p /m 2",
      ].join("\n"),
    })
    await beat("sweep").run(ctx)
    expect(sent.find((line) => line.text.includes("worker-p "))?.to).toBe("builder")
  })

  test("a worker's felled line goes to the session its row's reportsTo names while that session is live, else to the builder", async () => {
    const ops = scratch()
    writeFileSync(
      join(ops, "..", "roster.json"),
      JSON.stringify({
        agents: [
          { name: OLD.builder, status: "working" },
          { name: OLD.planner, status: "working" },
          { name: "worker-p", reportsTo: OLD.planner, status: "working" },
          { name: "worker-gone", reportsTo: "ghost-lead", status: "working" },
          { name: "worker-plain", status: "working" },
          { name: "reviewer-p", reportsTo: OLD.planner, status: "working", worker: "worker-p" },
        ],
      }),
    )
    const { ctx, sent } = fake(ops, at(13, 7), {
      ...QUIET_LOAD,
      "--sessions": [
        "/m/scripts/spawn.sh resume worker-p /m 1",
        "/m/scripts/spawn.sh resume worker-gone /m 2",
        "/m/scripts/spawn.sh resume worker-plain /m 3",
        "/m/scripts/spawn.sh resume reviewer-p /m 4",
      ].join("\n"),
    })
    await beat("sweep").run(ctx)
    expect(sent.map((line) => line.to)).toEqual([OLD.planner, "builder", "builder", "builder"])
  })

  test("names no felled line for a merged or closed session, both a finished roster status", async () => {
    const ops = scratch()
    const now = at(13, 7)
    writeFileSync(
      join(ops, "..", "roster.json"),
      JSON.stringify({
        agents: [
          { name: "worker-merged", status: "merged" },
          { name: "worker-closed", status: "closed" },
          { name: "worker-x", status: "working" },
        ],
      }),
    )
    const { ctx, sent } = fake(ops, now, {
      ...QUIET_LOAD,
      "--sessions": [
        "/m/scripts/spawn.sh resume worker-merged /m 8888",
        "/m/scripts/spawn.sh resume worker-closed /m 9999",
        "/m/scripts/spawn.sh resume worker-x /m 1111",
      ].join("\n"),
    })
    await beat("sweep").run(ctx)
    expect(sent).toEqual([
      { text: "Felled: /m/scripts/spawn.sh resume worker-x /m 1111", to: "builder" },
    ])
  })

  test("a quiet run sends nothing and runs no ops-up", async () => {
    const ops = scratch()
    const now = at(13, 37)
    withRoster(ops)
    const { ctx, runs, sent } = fake(ops, now, { "vm.loadavg": "{ 29.00 29.00 10.00 }" })
    await beat("sweep").run(ctx)
    expect(sent).toEqual([])
    expect(runs.some((argv) => argv.join(" ") === "python3 -I /repo/scripts/ops/up.py")).toBe(false)
  })

  test("a step that fails is named to ops and the others still run", async () => {
    const ops = scratch()
    const now = at(13, 7)
    withRoster(ops)
    const { ctx, sent } = fake(ops, now, QUIET_LOAD)
    const run = ctx.run
    ctx.run = async (argv, timeoutMs) => {
      if (argv.join(" ").includes("--sessions")) throw new Error("up.py timed out")
      return run(argv, timeoutMs)
    }
    await beat("sweep").run(ctx)
    expect(sent).toEqual([{ text: "ops-tick sweep: felled failed: up.py timed out", to: "ops" }])
  })

  test("a felled line whose send fails is not marked told and goes once at the next sweep", async () => {
    const ops = scratch()
    withRoster(ops)
    const state = runner()
    const first = fake(ops, at(13, 7), { ...QUIET_LOAD, "--sessions": UP }, [
      `resume ${OLD.planner}`,
    ])
    await Promise.all(cycle(first.ctx, state, [beat("sweep")]))
    expect(first.sent.map((line) => line.to)).toEqual(["builder", "ops", "ops"])
    expect(resultOf(state)).toBe("sweep: send to dispatcher failed: notify.sh exited 1")
    withRoster(ops)
    const next = fake(ops, at(13, 37), { ...QUIET_LOAD, "--sessions": UP })
    await Promise.all(cycle(next.ctx, state, [beat("sweep")]))
    expect(next.sent).toEqual([
      { text: `Felled: /m/scripts/spawn.sh resume ${OLD.planner} /m 2222`, to: "dispatcher" },
    ])
    withRoster(ops)
    const after = fake(ops, at(14, 7), { ...QUIET_LOAD, "--sessions": UP })
    await Promise.all(cycle(after.ctx, state, [beat("sweep")]))
    expect(after.sent).toEqual([])
    expect(resultOf(state)).toBe("ok")
  })

  test(`routes a felled session by its name, as ${OLD.ops}'s sweep does`, () => {
    expect([
      leadOf("worker-a", undefined),
      leadOf("reviewer-a", "worker-a"),
      leadOf("tester-a", OLD.ops),
      leadOf("runner-a", undefined),
      leadOf(OLD.builder, undefined),
    ]).toEqual(["builder", "builder", "ops", "ops", "dispatcher"])
  })

  test("routes an <id>-<kind> name by its kind, and a roster kind over the name", () => {
    expect([
      leadOf("h4t9vz-worker", undefined),
      leadOf("b7k2mq-reviewer", "h4t9vz-worker"),
      leadOf("x7mh4d-tester", OLD.ops),
      leadOf("k3m9px-runner", undefined),
      leadOf("plain", undefined, "runner"),
      leadOf("x7mh4d-builder", undefined),
    ]).toEqual(["builder", "builder", "ops", "ops", "ops", "dispatcher"])
  })

  test(`routes a checker of an <id>-ops to ops, as it does ${OLD.ops}'s (PG-1644)`, () => {
    expect(leadOf("x7mh4d-tester", "k3v9q2-ops")).toBe("ops")
    expect(leadOf("ops-dashboard", undefined)).toBe("dispatcher")
  })

  test("skips a felled probe by its kind, whatever its name", async () => {
    const ops = scratch()
    writeFileSync(
      join(ops, "..", "roster.json"),
      JSON.stringify({ agents: [{ kind: "probe", name: "plain" }, { name: "k3m9px-runner" }] }),
    )
    const { ctx, sent } = fake(ops, at(13, 7), {
      "--sessions": [
        "/m/scripts/spawn.sh resume k3m9px-probe /m 1111",
        "/m/scripts/spawn.sh resume plain /m 2222",
        "/m/scripts/spawn.sh resume k3m9px-runner /m 3333",
      ].join("\n"),
      ...QUIET_LOAD,
    })
    await beat("sweep").run(ctx)
    expect(sent).toEqual([
      { text: "Felled: /m/scripts/spawn.sh resume k3m9px-runner /m 3333", to: "ops" },
    ])
  })
})

describe("switch watch, in the tick", () => {
  // usage.json reading that account, in a data folder whose policy sets usage.switchAccount to switch@, and a roster seating both dispatchers unless `second` is false, and both leads.
  const usage = (ops: string, account: string, used: number, second = true) => {
    storeWith(join(ops, ".."), {}, { "usage.switchAccount": "switch@example.test" })
    const agents = [
      { kind: "dispatcher", name: OLD.dispatcher, status: "working" },
      { kind: "dispatcher", name: `${OLD.dispatcher}-2`, status: second ? "working" : "ended" },
      { kind: "builder", name: OLD.builder, status: "working" },
      { kind: "ops", name: OLD.ops, status: "working" },
    ]
    writeFileSync(join(ops, "..", "roster.json"), JSON.stringify({ agents }))
    writeFileSync(
      join(ops, "..", "usage.json"),
      JSON.stringify({
        account,
        rate_limits: {
          seven_day: { resets_at: at(13, 0).getTime() / 1000 + 86_400, used_percentage: used },
        },
      }),
    )
  }

  test("tells ops at 98% and, at 100%, writes the move file and sends its text to both dispatchers and both leads, each once a week", async () => {
    const ops = scratch()
    usage(ops, "switch@example.test", 100)
    const { ctx, sent } = fake(ops, at(13, 18), QUIET_LOAD)
    await beat("tick").run(ctx)
    const move = await Bun.file(join(ops, "unstick", "move.json")).json()
    expect(move.to).toBe(`${OLD.dispatcher}-2`)
    expect(Date.parse(move.until) - at(13, 18).getTime()).toBe(4 * 3_600_000)
    expect(sent[0]!.to).toBe("ops")
    expect(sent[0]!.text).toStartWith("switch@ week at 100% (")
    expect(sent.slice(1).map((m) => m.to)).toEqual([
      `${OLD.dispatcher}-2`,
      OLD.dispatcher,
      "builder",
      "ops",
    ])
    expect(sent[1]!.text).toContain(`"to":"${OLD.dispatcher}-2"`)
    const again = fake(ops, at(13, 33), QUIET_LOAD)
    await beat("tick").run(again.ctx)
    expect(again.sent).toEqual([])
  })

  // the move hands the factory to the second dispatcher, which resumes every stopped session; with none running, ops-unstick's own alerts carry on
  test("at 100% with no second dispatcher seated, writes no move file and tells the first and both leads that the account move moves each session", async () => {
    const ops = scratch()
    usage(ops, "switch@example.test", 100, false)
    const { ctx, sent } = fake(ops, at(13, 18), QUIET_LOAD)
    await beat("tick").run(ctx)
    expect(existsSync(join(ops, "unstick", "move.json"))).toBe(false)
    expect(sent.slice(1).map((m) => m.to)).toEqual([OLD.dispatcher, "builder", "ops"])
    expect(sent[1]!.text).toBe(
      "switch@ week at 100%: ops-session-resume moves each session on it once an account has room",
    )
    const again = fake(ops, at(13, 33), QUIET_LOAD)
    await beat("tick").run(again.ctx)
    expect(again.sent).toEqual([])
  })

  test("at 100%, the move and its text go to the dispatchers the roster seats by slot (PG-1644)", async () => {
    const ops = scratch()
    usage(ops, "switch@example.test", 100)
    writeFileSync(
      join(ops, "..", "roster.json"),
      JSON.stringify({
        agents: [
          { kind: "dispatcher", name: "m4n7vw-dispatcher", status: "working" },
          { kind: "dispatcher", name: "q8r2tx-dispatcher", slot: "2", status: "working" },
        ],
      }),
    )
    const { ctx, sent } = fake(ops, at(13, 18), QUIET_LOAD)
    await beat("tick").run(ctx)
    expect((await Bun.file(join(ops, "unstick", "move.json")).json()).to).toBe("q8r2tx-dispatcher")
    expect(sent.slice(1).map((m) => m.to)).toEqual([
      "q8r2tx-dispatcher",
      "m4n7vw-dispatcher",
      "builder",
      "ops",
    ])
  })

  test("a failed send at 100% goes again on the next tick alone, after a restart too, with the same move file, and the others are told once", async () => {
    const ops = scratch()
    usage(ops, "switch@example.test", 100)
    const jobs = runner()
    const first = fake(ops, at(13, 18), QUIET_LOAD)
    const send = first.ctx.send
    first.ctx.send = async (to, text) => {
      if (to === "builder") throw new Error("notify.sh exited 1")
      return send(to, text)
    }
    await Promise.all(cycle(first.ctx, jobs, [beat("tick")]))
    expect(first.sent.map((m) => m.to)).toEqual([
      "ops",
      `${OLD.dispatcher}-2`,
      OLD.dispatcher,
      "ops",
    ])
    expect(resultOf(jobs)).toBe("tick: send to builder failed: notify.sh exited 1")
    const move = readFileSync(join(ops, "unstick", "move.json"), "utf8")
    const restarted = runner()
    const next = fake(ops, at(13, 33), QUIET_LOAD)
    await Promise.all(cycle(next.ctx, restarted, [beat("tick")]))
    expect(next.sent.map((m) => m.to)).toEqual(["builder"])
    expect(next.sent[0]!.text).toContain(move.trim())
    expect(readFileSync(join(ops, "unstick", "move.json"), "utf8")).toBe(move)
    expect(resultOf(restarted)).toBe("ok")
    const after = fake(ops, at(13, 48), QUIET_LOAD)
    await Promise.all(cycle(after.ctx, restarted, [beat("tick")]))
    expect(after.sent).toEqual([])
  })

  test("another account, or a week under 98%, sends nothing and writes no move file", async () => {
    for (const [account, used] of [
      ["other@example.test", 100],
      ["switch@example.test", 97],
    ] as const) {
      const ops = scratch()
      usage(ops, account, used)
      const { ctx, sent } = fake(ops, at(13, 18), QUIET_LOAD)
      await beat("tick").run(ctx)
      expect(sent).toEqual([])
      expect(existsSync(join(ops, "unstick", "move.json"))).toBe(false)
    }
  })
})

describe("the beats that send no line", () => {
  test("GLM credits writes one log line from ops-zai-usage's file while its beat is fresh", async () => {
    const ops = scratch()
    const now = at(13, 43)
    writeFileSync(
      join(ops, "ops-zai-usage.json"),
      JSON.stringify({ lastBeatAt: now.toISOString(), lastResult: "ok" }),
    )
    writeFileSync(
      join(ops, "..", "zai-usage.json"),
      JSON.stringify({ windows: { week: { used: 5 } } }),
    )
    const { ctx, runs, sent } = fake(ops, now)
    await beat("glm-credits").run(ctx)
    expect(sent).toEqual([])
    expect(runs).toEqual([])
    expect(await Bun.file(join(ops, "log", "glm-credits.log")).text()).toContain(
      'cache {"week":{"used":5}}',
    )
  })

  test("GLM credits reads the endpoint once when the beat is stale", async () => {
    const ops = scratch()
    const { ctx, runs } = fake(ops, at(13, 43), { "glm-credits.py": "5h 10/100" })
    await beat("glm-credits").run(ctx)
    expect(runs.length).toBe(1)
    expect(await Bun.file(join(ops, "log", "glm-credits.log")).text()).toContain("fresh 5h 10/100")
  })

  test("the trash purge runs hourly on the trash beside ops, removing batches over 7 days old", async () => {
    expect(beat("trash-purge").cron).toBe("17 * * * *")
    const ops = scratch()
    const trash = join(ops, "..", "trash")
    const now = new Date("2026-11-02T12:17:00Z")
    mkdirSync(join(trash, "20261020T000000Z-s", "1"), { recursive: true })
    mkdirSync(join(trash, "20261101T000000Z-s", "1"), { recursive: true })
    const { ctx, runs, sent } = fake(ops, now)
    await trashPurge(undefined, () => 100e9)(ctx)
    expect(existsSync(join(trash, "20261020T000000Z-s"))).toBe(false)
    expect(existsSync(join(trash, "20261101T000000Z-s"))).toBe(true)
    expect(runs).toEqual([])
    expect(sent).toEqual([])
    expect(await Bun.file(join(ops, "log", "trash-purge.log")).text()).toContain(
      "removed 1 (20261020T000000Z-s)",
    )
  })

  test("the trash purge's line names the scratchpads it kept while the disk stays short", async () => {
    const ops = scratch()
    const data = join(ops, "..")
    const batch = "20261102T110000Z-a"
    mkdirSync(join(data, "trash", batch, "1", "a"), { recursive: true })
    writeFileSync(
      join(data, "trash", batch, "manifest.jsonl"),
      `${JSON.stringify({ id: `${batch}/1`, path: join(data, "scratchpad", "a") })}\n`,
    )
    const { ctx } = fake(ops, new Date("2026-11-02T12:17:00Z"))
    await trashPurge(undefined, () => 40e9)(ctx)
    expect(existsSync(join(data, "trash", batch, "1", "a"))).toBe(true)
    expect(await Bun.file(join(ops, "log", "trash-purge.log")).text()).toContain(
      `removed 0, still under 50 GB free with first-day scratchpads kept (${batch})`,
    )
  })

  test("the trash purge removes its batch at any load", async () => {
    const ops = scratch()
    const trash = join(ops, "..", "trash")
    const now = new Date("2026-11-02T12:17:00Z")
    mkdirSync(join(trash, "20261020T000000Z-s", "1"), { recursive: true })
    mkdirSync(join(trash, "20261101T000000Z-s", "1"), { recursive: true })
    const { ctx, runs, sent } = fake(ops, now)
    await trashPurge(
      undefined,
      () => 100e9,
      async () => {},
    )(ctx)
    expect(existsSync(join(trash, "20261020T000000Z-s"))).toBe(false)
    expect(existsSync(join(trash, "20261101T000000Z-s"))).toBe(true)
    expect(runs).toEqual([])
    expect(sent).toEqual([])
    const log = await Bun.file(join(ops, "log", "trash-purge.log")).text()
    expect(log).toContain("removed 1 (20261020T000000Z-s)")
    expect(log).not.toContain("left for load")
  })

  test("the trash purge passes a batch it cannot remove, names it once in its log and stays ok (#2918)", async () => {
    const ops = scratch()
    const trash = join(ops, "..", "trash")
    const now = new Date("2026-11-02T12:17:00Z")
    const item = join(trash, "20261019T000000Z-x", "1", "item")
    mkdirSync(dirname(item), { recursive: true })
    writeFileSync(item, "x")
    mkdirSync(join(trash, "20261020T000000Z-s", "1"), { recursive: true })
    const lock = (on: boolean) =>
      process.platform === "darwin"
        ? Bun.spawnSync(["chflags", on ? "uchg" : "nouchg", item])
        : chmodSync(dirname(item), on ? 0o555 : 0o755)
    lock(true)
    try {
      const { ctx, sent } = fake(ops, now)
      await trashPurge(
        undefined,
        () => 100e9,
        async () => {},
      )(ctx)
      await trashPurge(
        undefined,
        () => 100e9,
        async () => {},
      )(ctx)
      expect(sent).toEqual([])
      const log = (await Bun.file(join(ops, "log", "trash-purge.log")).text()).trim().split("\n")
      expect(log).toHaveLength(2)
      expect(log[0]).toMatch(
        /removed 1 \(20261020T000000Z-s\), cannot remove 20261019T000000Z-x \(E[A-Z]+\)$/,
      )
      expect(log[1]).not.toContain("20261019T000000Z-x")
    } finally {
      lock(false)
    }
  })

  test("the trash purge strips rebuildables from the batches it keeps", async () => {
    const ops = scratch()
    const trash = join(ops, "..", "trash")
    const now = new Date("2026-11-02T12:17:00Z")
    mkdirSync(join(trash, "20261020T000000Z-s", "1"), { recursive: true })
    mkdirSync(join(trash, "20261101T000000Z-s", "1", "review-clone", "node_modules", "react"), {
      recursive: true,
    })
    writeFileSync(
      join(trash, "20261101T000000Z-s", "1", "review-clone", "node_modules", "react", "index.js"),
      "x",
    )
    writeFileSync(
      join(trash, "20261101T000000Z-s", "manifest.jsonl"),
      `${JSON.stringify({
        at: "2026-11-01T00:00:00.000Z",
        files: 1,
        id: "20261101T000000Z-s/1",
        path: "/desk/wt",
        reason: "playground rm",
        session: "s",
        size: 10,
      })}\n`,
    )
    const { ctx, runs, sent } = fake(ops, now)
    await trashPurge(
      undefined,
      () => 100e9,
      async () => {},
    )(ctx)
    expect(existsSync(join(trash, "20261020T000000Z-s"))).toBe(false)
    expect(existsSync(join(trash, "20261101T000000Z-s"))).toBe(true)
    expect(existsSync(join(trash, "20261101T000000Z-s", "1", "review-clone", "node_modules"))).toBe(
      false,
    )
    expect(runs).toEqual([])
    expect(sent).toEqual([])
    expect(await Bun.file(join(ops, "log", "trash-purge.log")).text()).toContain(
      "removed 1 (20261020T000000Z-s), stripped 1 folders (20261101T000000Z-s)",
    )
  })
})

// The roster beside a scratch ops folder, holding these rows.
const rosterAt = (ops: string, agents: Record<string, unknown>[]) =>
  writeFileSync(join(ops, "..", "roster.json"), JSON.stringify({ agents }))

// A time as the beats write one, in UTC to the second.
const isoAt = (when: Date) => when.toISOString().replace(/\.\d{3}Z$/, "Z")

describe("the optimizer's beats", () => {
  const OPTIMIZER = { kind: "optimizer", name: "k3v9q2-optimizer", status: "working" }

  test.each([
    ["optimizer-tick", "optimizer tick"],
    ["optimizer-daily", "optimizer daily"],
  ])(
    "%s sends its words to a live optimizer, and no line to the dispatcher",
    async (name, words) => {
      const ops = scratch()
      rosterAt(ops, [OPTIMIZER])
      const { ctx, sent } = fake(ops, at(14, 7))
      await beat(name).run(ctx)
      expect(sent).toEqual([{ text: words, to: "optimizer" }])
    },
  )

  // the Optimizer had no session for about 12 days, and every beat to it reached no one (#3199)
  const run = (ctx: Context, beats = [beat("optimizer-tick")]) =>
    Promise.all(cycle(ctx, runner({ log: () => {} }), beats))
  const downLine = (kind: string, since: Date, missed: number) => ({
    text: `the ${kind} seat has no live session since ${isoAt(since)}; ${missed} beats missed; start it with playground ${kind}`,
    to: "dispatcher",
  })

  test("with no live optimizer row, the first beat tells the dispatcher once and the next tells no one; after the seat is live and down again, the next beat tells it again", async () => {
    const ops = scratch()
    rosterAt(ops, [{ ...OPTIMIZER, status: "ended" }])
    const first = fake(ops, at(14, 7))
    await run(first.ctx)
    expect(first.sent).toEqual([downLine("optimizer", at(14, 7), 1)])
    const second = fake(ops, at(16, 7))
    await run(second.ctx)
    expect(second.sent).toEqual([])
    rosterAt(ops, [OPTIMIZER])
    const live = fake(ops, at(18, 7))
    await run(live.ctx)
    expect(live.sent).toEqual([{ text: "optimizer tick", to: "optimizer" }])
    rosterAt(ops, [{ ...OPTIMIZER, status: "ended" }])
    const again = fake(ops, at(20, 7))
    await run(again.ctx)
    expect(again.sent).toEqual([downLine("optimizer", at(20, 7), 1)])
  })

  test("a roster that does not read mid-outage sends the line as before and keeps the outage, so the dispatcher is not told again", async () => {
    const ops = scratch()
    rosterAt(ops, [{ ...OPTIMIZER, status: "ended" }])
    await run(fake(ops, at(14, 7)).ctx)
    writeFileSync(join(ops, "..", "roster.json"), "{ not json")
    const unread = fake(ops, at(16, 7))
    await run(unread.ctx)
    expect(unread.sent).toEqual([{ text: "optimizer tick", to: "optimizer" }])
    rosterAt(ops, [{ ...OPTIMIZER, status: "ended" }])
    const after = fake(ops, at(18, 7))
    await run(after.ctx)
    expect(after.sent).toEqual([])
  })

  test("a dispatcher line that fails goes at the next beat, counting each beat missed", async () => {
    const ops = scratch()
    rosterAt(ops, [])
    await run(fake(ops, at(14, 7), {}, ["no live session"]).ctx)
    const next = fake(ops, at(16, 7))
    await run(next.ctx)
    expect(next.sent).toEqual([downLine("optimizer", at(14, 7), 2)])
  })

  test("a beat's line to any other seat takes the same check: a down planner's goes nowhere and tells the dispatcher once, a live one's goes", async () => {
    const ops = scratch()
    const PLANNER = { kind: "planner", name: "k3v9q2-planner", status: "ended" }
    rosterAt(ops, [PLANNER])
    const toPlanner = {
      cron: "* * * * *",
      name: "to-planner",
      run: async (ctx: Context) => {
        await ctx.send("planner", "first")
        await ctx.send("planner", "second")
      },
      to: "planner",
    }
    const down = fake(ops, at(14, 7))
    await run(down.ctx, [toPlanner])
    expect(down.sent).toEqual([downLine("planner", at(14, 7), 1)])
    rosterAt(ops, [{ ...PLANNER, status: "working" }])
    const live = fake(ops, at(14, 8))
    await run(live.ctx, [toPlanner])
    expect(live.sent).toEqual([
      { text: "first", to: "planner" },
      { text: "second", to: "planner" },
    ])
  })
})

// a lead's sweep stopped and went unseen for about 11 days (#3199)
describe("a lead's stale sweep, in the tick", () => {
  const BUILDER = { kind: "builder", name: "k3v9q2-builder", status: "working" }
  const quiet = { ...QUIET_LOAD, "week-marks.py": "acme@example.com: week 40%" }
  // the lead's sweep cursor, last written minutes before now
  const sweptAt = (ops: string, lead: string, now: Date, minutes: number) => {
    const file = join(ops, "..", "sweep", `${lead}.json`)
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, "{}")
    const when = new Date(now.getTime() - minutes * 60_000)
    utimesSync(file, when, when)
    return when
  }
  const line = (when: Date, whose = "your") =>
    `${whose} sweep has not run since ${isoAt(when)}; re-create it by SESSIONS.md Keep the sweep running`

  test("46 minutes old tells the lead, 76 the dispatcher, later ticks no one, and a fresh write then a new gap tells the lead again", async () => {
    const ops = scratch()
    rosterAt(ops, [BUILDER])
    const now = at(13, 18)
    const when = sweptAt(ops, BUILDER.name, now, 46)
    const first = fake(ops, now, quiet)
    await beat("tick").run(first.ctx)
    expect(first.sent).toEqual([{ text: line(when), to: BUILDER.name }])
    const later = new Date(now.getTime() + 30 * 60_000)
    const second = fake(ops, later, quiet)
    await beat("tick").run(second.ctx)
    expect(second.sent).toEqual([{ text: line(when, "builder's"), to: "dispatcher" }])
    const third = fake(ops, new Date(later.getTime() + 14 * 60_000), quiet)
    await beat("tick").run(third.ctx)
    expect(third.sent).toEqual([])
    const fresh = new Date(later.getTime() + 30 * 60_000)
    sweptAt(ops, BUILDER.name, fresh, 0)
    const written = fake(ops, fresh, quiet)
    await beat("tick").run(written.ctx)
    expect(written.sent).toEqual([])
    const gap = new Date(fresh.getTime() + 46 * 60_000)
    const fourth = fake(ops, gap, quiet)
    await beat("tick").run(fourth.ctx)
    expect(fourth.sent).toEqual([{ text: line(fresh), to: BUILDER.name }])
  })

  test("PG-4726 the dispatcher's line names Ops when the late sweep is Ops', whose own line stays as it is", async () => {
    const ops = scratch()
    const OPS = { kind: "ops", name: "k3v9q2-ops", status: "working" }
    rosterAt(ops, [OPS])
    const now = at(13, 18)
    const when = sweptAt(ops, OPS.name, now, 46)
    const first = fake(ops, now, quiet)
    await beat("tick").run(first.ctx)
    expect(first.sent).toEqual([{ text: line(when), to: OPS.name }])
    const later = fake(ops, new Date(now.getTime() + 30 * 60_000), quiet)
    await beat("tick").run(later.ctx)
    expect(later.sent).toEqual([{ text: line(when, "ops'"), to: "dispatcher" }])
  })

  test("Ops' stale sweep says nothing while its sweep hold stands, since Ops paused it on purpose", async () => {
    const ops = scratch()
    const OPS = { kind: "ops", name: "k3v9q2-ops", status: "working" }
    rosterAt(ops, [OPS])
    const now = at(13, 18)
    writeFileSync(join(ops, "sweep-hold-until"), isoAt(new Date(now.getTime() + 3 * 3_600_000)))
    sweptAt(ops, OPS.name, now, 46)
    const first = fake(ops, now, quiet)
    await beat("tick").run(first.ctx)
    expect(first.sent).toEqual([])
    const later = fake(ops, new Date(now.getTime() + 30 * 60_000), quiet)
    await beat("tick").run(later.ctx)
    expect(later.sent).toEqual([])
  })

  test("each lead's hold covers its own lead alone: the Builder's file holds the Builder, and Ops' file leaves a stale Builder sweep alerting", async () => {
    const ops = scratch()
    const OPS = { kind: "ops", name: "k3v9q2-ops", status: "working" }
    rosterAt(ops, [BUILDER, OPS])
    const now = at(13, 18)
    const hold = isoAt(new Date(now.getTime() + 3 * 3_600_000))
    writeFileSync(join(ops, "sweep-hold-until"), hold)
    const when = sweptAt(ops, BUILDER.name, now, 46)
    sweptAt(ops, OPS.name, now, 46)
    const opsHeld = fake(ops, now, quiet)
    await beat("tick").run(opsHeld.ctx)
    expect(opsHeld.sent).toEqual([{ text: line(when), to: BUILDER.name }])
    rmSync(join(ops, "tick", "sweep-stale.json"), { force: true })
    rmSync(join(ops, "sweep-hold-until"))
    writeFileSync(join(ops, "sweep-hold-until-builder"), hold)
    const builderHeld = fake(ops, now, quiet)
    await beat("tick").run(builderHeld.ctx)
    expect(builderHeld.sent).toEqual([{ text: line(when), to: OPS.name }])
  })

  test("a hold more than 6 hours ahead reads as unreadable in either lead's file, so the stale sweep still alerts", async () => {
    const ops = scratch()
    const OPS = { kind: "ops", name: "k3v9q2-ops", status: "working" }
    rosterAt(ops, [BUILDER, OPS])
    const now = at(13, 18)
    const hours = (n: number) => isoAt(new Date(now.getTime() + n * 3_600_000))
    writeFileSync(join(ops, "sweep-hold-until"), hours(7))
    writeFileSync(join(ops, "sweep-hold-until-builder"), hours(5))
    const when = sweptAt(ops, BUILDER.name, now, 46)
    sweptAt(ops, OPS.name, now, 46)
    const { ctx, sent } = fake(ops, now, quiet)
    await beat("tick").run(ctx)
    expect(sent).toEqual([{ text: line(when), to: OPS.name }])
  })

  test("a past Builder hold leaves its stale sweep alerting, and the dispatcher hears 30 minutes later", async () => {
    const ops = scratch()
    rosterAt(ops, [BUILDER])
    const now = at(13, 18)
    writeFileSync(join(ops, "sweep-hold-until-builder"), isoAt(new Date(now.getTime() - 60_000)))
    const when = sweptAt(ops, BUILDER.name, now, 50)
    const first = fake(ops, now, quiet)
    await beat("tick").run(first.ctx)
    expect(first.sent).toEqual([{ text: line(when), to: BUILDER.name }])
    const later = fake(ops, at(13, 48), quiet)
    await beat("tick").run(later.ctx)
    expect(later.sent).toEqual([{ text: expect.any(String), to: "dispatcher" }])
  })

  test("a lead whose file is fresh, or whose row is not live, hears nothing", async () => {
    const ops = scratch()
    const now = at(13, 18)
    rosterAt(ops, [BUILDER, { kind: "ops", name: "k3v9q2-ops", status: "ended" }])
    sweptAt(ops, BUILDER.name, now, 10)
    sweptAt(ops, "k3v9q2-ops", now, 120)
    const { ctx, sent } = fake(ops, now, quiet)
    await beat("tick").run(ctx)
    expect(sent).toEqual([])
  })
})

// the ship PR from canary into main sat about 22 hours green as a draft, and nothing told Ops it was due (#3203)
describe("a due ship PR, in the tick", () => {
  const lockRoot = mkdtempSync(join(tmpdir(), "ops-tick-lock-"))
  const was = process.env.PLAYGROUND_MERGE_LOCK_DIR
  beforeAll(() => {
    process.env.PLAYGROUND_MERGE_LOCK_DIR = lockRoot
  })
  afterAll(() => {
    if (was === undefined) delete process.env.PLAYGROUND_MERGE_LOCK_DIR
    else process.env.PLAYGROUND_MERGE_LOCK_DIR = was
    rmSync(lockRoot, { force: true, recursive: true })
  })
  const quiet = { ...QUIET_LOAD, "week-marks.py": "acme@example.com: week 40%" }
  const hoursBefore = (now: Date, hours: number) =>
    isoAt(new Date(now.getTime() - hours * 3_600_000))
  // the GitHub reads the tick makes: the ship PR, its head's checks, the last ship into main and canary's commits since it
  const github = (
    now: Date,
    {
      pr = 3131,
      subjects = ["feat(PG-1): a", "fix(PG-2): b", "fix(PG-3): c"] as readonly string[],
      firstHoursAgo = 1,
      test = "success" as string | null,
      checked = true,
      clock = { conclusion: "success", html_url: "https://github.com/run/1", id: 1 },
    } = {},
  ) => ({
    ...quiet,
    "workflows/clock-ahead.yml/runs": JSON.stringify({ workflow_runs: [clock] }),
    "remote get-url": "git@github.com:acme/playground.git\n",
    "state=open": JSON.stringify([
      { head: { ref: "feature", sha: "f00" }, number: 7 },
      { head: { ref: "canary", sha: "c0ffee" }, number: pr },
    ]),
    "commits/c0ffee/check-runs": JSON.stringify({
      check_runs: checked
        ? [
            { conclusion: "failure", id: 1, name: "test" },
            { conclusion: "success", id: 2, name: "Audit, Lint, and Build" },
            { conclusion: test, id: 3, name: "test" },
          ]
        : [{ conclusion: "success", id: 1, name: "Audit canary" }],
    }),
    "state=closed": JSON.stringify([
      { merged_at: null, number: 3120 },
      { merged_at: hoursBefore(now, 30), number: 3090 },
      { merged_at: hoursBefore(now, 20), number: 3100 },
    ]),
    "commits?sha=canary": JSON.stringify(
      subjects.map((subject, i) => ({
        commit: {
          committer: { date: hoursBefore(now, firstHoursAgo - i * 0.1) },
          message: `${subject} (#${4000 + i})\n\nbody`,
        },
      })),
    ),
  })
  const ops3 = (pr = 3131) =>
    `#${pr} is due to ship: 3 user-facing merges have landed since the last ship (#3100); ship it by the release skill`

  // the required checks run once the ship starts them, so a head waiting for its ship has none (#4648)
  test.each([
    ["no required check yet", { checked: false }],
    ["both required checks green", {}],
    ["a required check still running", { test: null }],
  ] as const)(
    "a ship PR with %s and release.merges user-facing merges since the last ship tells Ops once, and not again once its run goes red",
    async (_case, options) => {
      const ops = scratch()
      const now = at(13, 18)
      const first = fake(ops, now, github(now, options))
      await beat("tick").run(first.ctx)
      expect(first.sent).toEqual([{ text: ops3(), to: "ops" }])
      const later = new Date(now.getTime() + 15 * 60_000)
      for (const test of ["failure", "success"]) {
        const second = fake(ops, later, github(now, { test }))
        await beat("tick").run(second.ctx)
        expect(second.sent).toEqual([])
      }
    },
  )

  test("a green ship PR with release.hours of merging since the first merge after the last ship tells Ops", async () => {
    const ops = scratch()
    const now = at(13, 18)
    const subjects = ["fix(PG-1): a", "chore(PG-2): b", 'revert: "feat(PG-3): c"', "docs(PG-4): d"]
    const run = fake(ops, now, github(now, { firstHoursAgo: 4.5, subjects }))
    await beat("tick").run(run.ctx)
    expect(run.sent).toEqual([
      {
        text: "#3131 is due to ship: 4 hours of merging have passed since the last ship (#3100); ship it by the release skill",
        to: "ops",
      },
    ])
  })

  test.each([
    ["a red required check", { test: "failure" }],
    [
      "two user-facing merges and a revert of a third in under release.hours",
      { subjects: ["feat(PG-1): a", "fix(PG-2): b", 'revert: "feat(PG-3): c"'] },
    ],
    ["no merge since the last ship", { subjects: [] }],
  ] as const)("%s tells no one", async (_case, options) => {
    const ops = scratch()
    const now = at(13, 18)
    const run = fake(ops, now, github(now, options))
    await beat("tick").run(run.ctx)
    expect(run.sent).toEqual([])
  })

  test("while the gh sign-in probe reads failed, the tick reads no gh for the ship PR and tells no one", async () => {
    const ops = scratch()
    const now = at(13, 18)
    mkdirSync(join(ops, "tick"), { recursive: true })
    writeFileSync(
      join(ops, "tick", "gh-auth.json"),
      JSON.stringify({
        at: isoAt(new Date(now.getTime() - 60_000)),
        ok: false,
        reason: "gh token invalid",
      }),
    )
    const run = fake(ops, now, github(now))
    await beat("tick").run(run.ctx)
    expect(run.sent).toEqual([])
    expect(run.runs.filter((argv) => argv[0] === "gh")).toEqual([])
  })

  test("a red daily clock-ahead run on canary, read once an hour, tells the builder once, and the next red one again", async () => {
    const ops = scratch()
    const now = at(13, 5)
    const red = (id: number) =>
      github(now, {
        clock: { conclusion: "failure", html_url: `https://github.com/run/${id}`, id },
        subjects: [],
      })
    const told = async (answers: Answers, when = now) => {
      const run = fake(ops, when, answers)
      await beat("tick").run(run.ctx)
      const reads = run.runs.filter((argv) => argv.join(" ").includes("clock-ahead.yml"))
      expect(reads).toHaveLength(when === now ? 1 : 0)
      return run.sent
    }
    const line = (id: number) => ({
      text: `the daily clock-ahead run on canary ended failure: https://github.com/run/${id}; its fix comes before other test work`,
      to: "builder",
    })
    for (const minute of [20, 35, 50]) expect(await told(red(41), at(13, minute))).toEqual([])
    expect(await told(red(41))).toEqual([line(41)])
    expect(await told(red(41))).toEqual([])
    expect(await told(github(now, { subjects: [] }))).toEqual([])
    expect(await told(red(42))).toEqual([line(42)])
  })

  test("a held merge lock tells no one until it goes", async () => {
    const ops = scratch()
    const now = at(13, 18)
    mkdirSync(join(lockRoot, "merge.lock"))
    try {
      const held = fake(ops, now, github(now))
      await beat("tick").run(held.ctx)
      expect(held.sent).toEqual([])
    } finally {
      rmSync(join(lockRoot, "merge.lock"), { force: true, recursive: true })
    }
    const freed = fake(ops, new Date(now.getTime() + 15 * 60_000), github(now))
    await beat("tick").run(freed.ctx)
    expect(freed.sent).toEqual([{ text: ops3(), to: "ops" }])
  })

  test("still open an hour after the Ops line tells the dispatcher once, and a new ship PR starts fresh", async () => {
    const ops = scratch()
    const now = at(13, 18)
    const tick = async (minutes: number, pr = 3131) => {
      const run = fake(ops, new Date(now.getTime() + minutes * 60_000), github(now, { pr }))
      await beat("tick").run(run.ctx)
      return run.sent
    }
    expect(await tick(0)).toEqual([{ text: ops3(), to: "ops" }])
    expect(await tick(30)).toEqual([])
    expect(await tick(60)).toEqual([
      {
        text: `#3131 is still open an hour after Ops was told it is due to ship (${isoAt(now)})`,
        to: "dispatcher",
      },
    ])
    expect(await tick(75)).toEqual([])
    expect(await tick(180)).toEqual([])
    expect(await tick(195, 3140)).toEqual([{ text: ops3(3140), to: "ops" }])
  })
})

describe("cycle", () => {
  test("starts only the beats due this minute, once a minute, and names a beat that failed", async () => {
    const ran: string[] = []
    const beats = [
      { cron: "*/5 * * * *", name: "five", run: async () => void ran.push("five"), to: "x" },
      { cron: "3 * * * *", name: "three", run: async () => void ran.push("three"), to: "x" },
      {
        cron: "*/5 * * * *",
        name: "broken",
        run: async () => {
          throw new Error("no file")
        },
        to: "x",
      },
    ]
    const state = runner()
    const { ctx } = fake(scratch(), at(13, 5))
    await Promise.all(cycle(ctx, state, beats))
    await Promise.all(cycle({ ...ctx, now: new Date(at(13, 5).getTime() + 20_000) }, state, beats))
    expect(ran).toEqual(["five"])
    expect(resultOf(state)).toBe("broken: no file")
  })
})

describe("a daily beat missed while the job was down or the Mac slept (#3119)", () => {
  const minuteIso = (at: Date) => `${at.toISOString().slice(0, 16)}:00Z`
  const yesterday = (hour: number, minute: number) => new Date(2026, 9, 18, hour, minute, 0)
  const setup = (kept?: Record<string, string>) => {
    const path = join(scratch(), "last-run", "ops-tick.json")
    if (kept) {
      mkdirSync(dirname(path), { recursive: true })
      writeFileSync(path, JSON.stringify(kept))
    }
    const ran: string[] = []
    const logged: string[] = []
    const beats = [
      { cron: "0 3 * * *", name: "daily", run: async () => void ran.push("daily"), to: "x" },
      { cron: "4-59/10 * * * *", name: "often", run: async () => void ran.push("often"), to: "x" },
    ]
    const tick = async (state: ReturnType<typeof runner>, now: Date) => {
      const { ctx } = fake(dirname(dirname(path)), now)
      await Promise.all(cycle(ctx, state, beats))
    }
    const fresh = () => runner({ log: (line: string) => void logged.push(line), path })
    return { fresh, logged, path, ran, tick }
  }

  test("a beat whose last run is older than its last due minute runs on the first tick, once, with one line naming the minute it missed", async () => {
    const { fresh, logged, path, ran, tick } = setup({ daily: minuteIso(yesterday(3, 0)) })
    const state = fresh()
    await tick(state, at(9, 31))
    await tick(state, new Date(at(9, 31).getTime() + 20_000))
    await tick(state, at(9, 32))
    expect(ran).toEqual(["daily"])
    expect(logged).toEqual([
      `daily catches up the run it missed at ${minuteIso(at(3, 0)).slice(0, 16)}Z`,
    ])
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({ daily: minuteIso(at(9, 31)) })
  })

  test("a beat that ran in its own minute does not run again", async () => {
    const { fresh, logged, ran, tick } = setup()
    const state = fresh()
    await tick(state, at(3, 0))
    await tick(state, new Date(at(3, 0).getTime() + 20_000))
    await tick(state, at(3, 1))
    await tick(state, at(9, 31))
    expect(ran).toEqual(["daily"])
    expect(logged).toEqual([])
  })

  test("the kept last run survives a new Runner, so a restart after a clean run catches nothing up", async () => {
    const { fresh, logged, path, ran, tick } = setup()
    await tick(fresh(), at(3, 0))
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({ daily: minuteIso(at(3, 0)) })
    await tick(fresh(), at(9, 31))
    expect(ran).toEqual(["daily"])
    expect(logged).toEqual([])
  })

  test("three daily beats starting in one tick are all kept, so a restart runs none of them again", async () => {
    const names = ["first", "second", "third"]
    for (let round = 0; round < 20; round++) {
      const path = join(scratch(), "last-run", "ops-tick.json")
      const ran: string[] = []
      const beats = names.map((name) => ({
        cron: "0 3 * * *",
        name,
        run: async () => void ran.push(name),
        to: "x",
      }))
      const { ctx } = fake(dirname(dirname(path)), at(3, 0))
      await Promise.all(cycle(ctx, runner({ log: () => {}, path }), beats))
      const again = fake(dirname(dirname(path)), at(9, 31))
      await Promise.all(cycle(again.ctx, runner({ log: () => {}, path }), beats))
      expect(JSON.parse(readFileSync(path, "utf8"))).toEqual(
        Object.fromEntries(names.map((name) => [name, minuteIso(at(3, 0))])),
      )
      expect(ran).toEqual(names)
    }
  })

  test("a beat due more often than daily never catches up, however old its kept run", async () => {
    const { fresh, ran, tick } = setup({ often: minuteIso(yesterday(3, 0)) })
    await tick(fresh(), at(9, 31))
    expect(ran).toEqual([])
  })

  test("with no kept run, a start runs nothing and writes nothing", async () => {
    const { fresh, path, ran, tick } = setup()
    await tick(fresh(), at(9, 31))
    expect(ran).toEqual([])
    expect(existsSync(path)).toBe(false)
  })

  test("a caught-up optimizer-daily runs the beat's own run, so it sends the due run's line to the same place, through the same outbox", async () => {
    const path = join(scratch(), "last-run", "ops-tick.json")
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(
      path,
      JSON.stringify({ "optimizer-daily": minuteIso(new Date(2026, 9, 17, 21, 13, 0)) }),
    )
    const { ctx, sent } = fake(dirname(dirname(path)), at(9, 31))
    await Promise.all(cycle(ctx, runner({ log: () => {}, path }), [beat("optimizer-daily")]))
    expect(sent).toEqual([{ text: "optimizer daily", to: "optimizer" }])
  })
})

describe("a beat's hold-until file", () => {
  const holdFile = (ops: string, name: string) => join(ops, `${name}-hold-until`)
  const fakeBeat = (name: string, cron: string, pushed: string[]) => ({
    cron,
    name,
    run: async () => void pushed.push(name),
    to: "x",
  })

  test("a held beat is skipped while another beat in the same cycle still runs, and the skip names the beat, the file and the time", async () => {
    const ops = scratch()
    const pushed: string[] = []
    const logged: string[] = []
    const beats = [
      fakeBeat("paused", "*/5 * * * *", pushed),
      fakeBeat("free", "*/5 * * * *", pushed),
    ]
    const until = new Date(at(13, 5).getTime() + 3_600_000)
    writeFileSync(holdFile(ops, "paused"), `${isoAt(until)}\n`)
    const state = runner({ log: (line: string) => void logged.push(line) })
    const { ctx } = fake(ops, at(13, 5))
    await Promise.all(cycle(ctx, state, beats))
    expect(pushed).toEqual(["free"])
    expect(logged).toEqual([
      `paused held by ${holdFile(ops, "paused")} until ${until.toISOString()}; skipped`,
    ])
  })

  test("a past, empty, unreadable or missing hold file runs the beat as today", async () => {
    const ops = scratch()
    const pushed: string[] = []
    const beats = [fakeBeat("paused", "*/5 * * * *", pushed)]
    const state = runner({ log: () => {} })
    const file = holdFile(ops, "paused")
    writeFileSync(file, isoAt(new Date(at(13, 5).getTime() - 3_600_000)))
    await Promise.all(cycle(fake(ops, at(13, 5)).ctx, state, beats))
    writeFileSync(file, "")
    await Promise.all(cycle(fake(ops, at(13, 10)).ctx, state, beats))
    writeFileSync(file, "not a time at all")
    await Promise.all(cycle(fake(ops, at(13, 15)).ctx, state, beats))
    rmSync(file)
    await Promise.all(cycle(fake(ops, at(13, 20)).ctx, state, beats))
    expect(pushed).toEqual(["paused", "paused", "paused", "paused"])
  })

  test("a daily beat held over its minute runs neither during the hold nor late after it, and runs at its next minute", async () => {
    const ops = scratch()
    const path = join(ops, "last-run", "ops-tick.json")
    mkdirSync(dirname(path), { recursive: true })
    const minuteIso = (when: Date) => `${when.toISOString().slice(0, 16)}:00Z`
    writeFileSync(path, JSON.stringify({ daily: minuteIso(new Date(2026, 9, 18, 3, 0, 0)) }))
    const pushed: string[] = []
    const beats = [fakeBeat("daily", "0 3 * * *", pushed)]
    writeFileSync(holdFile(ops, "daily"), `${isoAt(at(3, 5))}\n`)
    const state = runner({ log: () => {}, path })
    await Promise.all(cycle(fake(ops, at(3, 0)).ctx, state, beats))
    expect(pushed).toEqual([])
    await state.kept
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({ daily: minuteIso(at(3, 0)) })
    await Promise.all(cycle(fake(ops, at(3, 6)).ctx, state, beats))
    expect(pushed).toEqual([])
    await Promise.all(cycle(fake(ops, new Date(2026, 9, 20, 3, 0, 10)).ctx, state, beats))
    expect(pushed).toEqual(["daily"])
  })

  test("three cycles inside one hold log one line, and a new time in the file logs again", async () => {
    const ops = scratch()
    const pushed: string[] = []
    const logged: string[] = []
    const beats = [fakeBeat("paused", "* * * * *", pushed)]
    const state = runner({ log: (line: string) => void logged.push(line) })
    const until = new Date(at(13, 5).getTime() + 3_600_000)
    writeFileSync(holdFile(ops, "paused"), `${isoAt(until)}\n`)
    for (const minute of [5, 6, 7]) {
      await Promise.all(cycle(fake(ops, at(13, minute)).ctx, state, beats))
    }
    expect(pushed).toEqual([])
    expect(logged).toEqual([
      `paused held by ${holdFile(ops, "paused")} until ${until.toISOString()}; skipped`,
    ])
    const later = new Date(at(13, 5).getTime() + 2 * 3_600_000)
    writeFileSync(holdFile(ops, "paused"), `${isoAt(later)}\n`)
    await Promise.all(cycle(fake(ops, at(13, 8)).ctx, state, beats))
    expect(pushed).toEqual([])
    expect(logged).toHaveLength(2)
    expect(logged[1]).toContain(later.toISOString())
  })

  test("ops/sweep-hold-until leaves the sweep beat running, since that file holds the sweep watch's quiet alone", async () => {
    const ops = scratch()
    const pushed: string[] = []
    const beats = [fakeBeat("sweep", "* * * * *", pushed)]
    writeFileSync(holdFile(ops, "sweep"), `${isoAt(new Date(at(13, 5).getTime() + 3_600_000))}\n`)
    await Promise.all(cycle(fake(ops, at(13, 5)).ctx, runner({ log: () => {} }), beats))
    expect(pushed).toEqual(["sweep"])
  })
})

describe("canary pull", () => {
  // A real git: an origin, a clone on main with two canary-side worktrees (one clean, one with an open change) and one on another branch, then a commit on origin's canary.
  const git = (cwd: string, ...args: string[]) => {
    const proc = Bun.spawnSync(["git", "-C", cwd, ...args], { stderr: "pipe", stdout: "pipe" })
    if (proc.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${proc.stderr.toString()}`)
    return proc.stdout.toString().trim()
  }
  const realRun: Context["run"] = async (argv) => {
    const proc = Bun.spawnSync(argv, { stderr: "pipe", stdout: "pipe" })
    return { code: proc.exitCode ?? 1, out: proc.stdout.toString() + proc.stderr.toString() }
  }
  const world = () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "canary-pull-")))
    dirs.push(root)
    const seed = join(root, "seed")
    mkdirSync(seed)
    git(seed, "init", "-q", "-b", "main")
    git(
      seed,
      "-c",
      "user.name=t",
      "-c",
      "user.email=t@t",
      "commit",
      "-q",
      "--allow-empty",
      "-m",
      "one",
    )
    git(seed, "branch", "canary")
    const origin = join(root, "origin.git")
    git(root, "clone", "-q", "--bare", seed, origin)
    const repo = join(root, "repo")
    git(root, "clone", "-q", origin, repo)
    const leads = join(repo, ".claude", "worktrees", "leads")
    git(repo, "worktree", "add", "-q", "-b", "canary", leads, "origin/canary")
    git(leads, "branch", "-q", "--set-upstream-to", "origin/canary")
    const other = join(repo, ".claude", "worktrees", "other")
    git(repo, "worktree", "add", "-q", "-b", "pg-1-x", other, "origin/canary")
    git(seed, "checkout", "-q", "canary")
    git(
      seed,
      "-c",
      "user.name=t",
      "-c",
      "user.email=t@t",
      "commit",
      "-q",
      "--allow-empty",
      "-m",
      "two",
    )
    git(seed, "push", "-q", origin, "canary")
    return { leads, origin, other, repo, root, seed }
  }

  test("fast-forwards a clean canary worktree to origin's head and leaves every other branch as it is", async () => {
    const w = world()
    const before = git(w.other, "rev-parse", "HEAD")
    const { ctx, sent } = fake(scratch(), at(14, 5))
    await beat("canary-pull").run({ ...ctx, repo: w.repo, run: realRun })
    expect(git(w.leads, "rev-parse", "HEAD")).toBe(git(w.origin, "rev-parse", "canary"))
    expect(git(w.other, "rev-parse", "HEAD")).toBe(before)
    expect(sent).toEqual([])
  })

  test("fast-forwards a clean leads worktree to the origin branch it tracks, main on a public install", async () => {
    const w = world()
    const leads = join(w.repo, ".claude", "worktrees", "public-leads")
    git(w.repo, "worktree", "add", "-q", "--track", "-B", "leads", leads, "origin/main")
    git(w.seed, "checkout", "-q", "main")
    git(
      w.seed,
      "-c",
      "user.name=t",
      "-c",
      "user.email=t@t",
      "commit",
      "-q",
      "--allow-empty",
      "-m",
      "three",
    )
    git(w.seed, "push", "-q", w.origin, "main")
    const { ctx, sent } = fake(scratch(), at(14, 5))
    await beat("canary-pull").run({ ...ctx, repo: w.repo, run: realRun })
    expect(git(leads, "rev-parse", "HEAD")).toBe(git(w.origin, "rev-parse", "main"))
    expect(sent).toEqual([])
  })

  test("leaves a canary worktree holding an open change as it is, and says nothing", async () => {
    const w = world()
    const before = git(w.leads, "rev-parse", "HEAD")
    writeFileSync(join(w.leads, "draft.txt"), "open")
    const { ctx, sent } = fake(scratch(), at(14, 10))
    await beat("canary-pull").run({ ...ctx, repo: w.repo, run: realRun })
    expect(git(w.leads, "rev-parse", "HEAD")).toBe(before)
    expect(sent).toEqual([])
  })

  // A main checkout that follows canary is the one every guard loads its bundles from, so its pull swaps each changed bundle in whole, as playground update does.
  test("swaps a changed hook bundle in whole when the worktree it pulls is the main checkout, so a reader never finds it missing or half-written", async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "canary-pull-main-")))
    dirs.push(root)
    const bundle = join("scripts", "hooks", "bundled", "no-raw-delete.js")
    const before = `${"// a\n".repeat(6_000_000)}export {}\n`
    const after = `${"// bb\n".repeat(6_000_000)}export {}\n`
    const seed = join(root, "seed")
    mkdirSync(join(seed, "scripts", "hooks", "bundled"), { recursive: true })
    writeFileSync(join(seed, bundle), before)
    git(seed, "init", "-q", "-b", "canary")
    git(seed, "add", ".")
    git(seed, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "one")
    const origin = join(root, "origin.git")
    git(root, "clone", "-q", "--bare", seed, origin)
    const repo = join(root, "repo")
    git(root, "clone", "-q", "-b", "canary", origin, repo)
    writeFileSync(join(seed, bundle), after)
    git(seed, "add", ".")
    git(seed, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "two")
    git(seed, "push", "-q", origin, "canary")
    const stopWatch = await watchTorn(join(repo, bundle), [before.length, after.length], root)
    const { ctx, sent } = fake(scratch(), at(14, 5))
    await beat("canary-pull").run({ ...ctx, repo, run: realRun })
    const { reads, torn } = await stopWatch()
    expect(reads).toBeGreaterThan(0)
    expect({ torn }).toEqual({ torn: 0 })
    expect(git(repo, "rev-parse", "HEAD")).toBe(git(origin, "rev-parse", "canary"))
    expect(readFileSync(join(repo, bundle), "utf8") === after).toBe(true)
    expect(git(repo, "status", "--porcelain")).toBe("")
    expect(sent).toEqual([])
  })

  test("names a pull that cannot fast-forward to ops", async () => {
    const w = world()
    git(
      w.leads,
      "-c",
      "user.name=t",
      "-c",
      "user.email=t@t",
      "commit",
      "-q",
      "--allow-empty",
      "-m",
      "local",
    )
    const { ctx, sent } = fake(scratch(), at(14, 15))
    await beat("canary-pull").run({ ...ctx, repo: w.repo, run: realRun })
    expect(sent).toHaveLength(1)
    expect(sent[0]!.to).toBe("ops")
    expect(sent[0]!.text).toStartWith(`canary-pull: ${w.leads} did not fast-forward:`)
  })

  test("names the same failed pull once, and again after the worktree has pulled and failed anew", async () => {
    const w = world()
    git(
      w.leads,
      "-c",
      "user.name=t",
      "-c",
      "user.email=t@t",
      "commit",
      "-q",
      "--allow-empty",
      "-m",
      "local",
    )
    const ops = scratch()
    const first = fake(ops, at(14, 15))
    await beat("canary-pull").run({ ...first.ctx, repo: w.repo, run: realRun })
    const second = fake(ops, at(14, 20))
    await beat("canary-pull").run({ ...second.ctx, repo: w.repo, run: realRun })
    expect(first.sent).toHaveLength(1)
    expect(second.sent).toEqual([])
    git(w.leads, "reset", "-q", "--hard", "origin/canary")
    const pulled = fake(ops, at(14, 25))
    await beat("canary-pull").run({ ...pulled.ctx, repo: w.repo, run: realRun })
    expect(pulled.sent).toEqual([])
    expect(existsSync(join(ops, "tick", "canary-pull-told.json"))).toBe(true)
    expect(JSON.parse(readFileSync(join(ops, "tick", "canary-pull-told.json"), "utf8"))).toEqual({})
    git(
      w.leads,
      "-c",
      "user.name=t",
      "-c",
      "user.email=t@t",
      "commit",
      "-q",
      "--allow-empty",
      "-m",
      "again",
    )
    git(
      w.seed,
      "-c",
      "user.name=t",
      "-c",
      "user.email=t@t",
      "commit",
      "-q",
      "--allow-empty",
      "-m",
      "three",
    )
    git(w.seed, "push", "-q", w.origin, "canary")
    const anew = fake(ops, at(14, 30))
    await beat("canary-pull").run({ ...anew.ctx, repo: w.repo, run: realRun })
    expect(anew.sent).toHaveLength(1)
  })

  test("keeps no mark for a failed pull whose line was not queued, so the next beat names it", async () => {
    const w = world()
    git(
      w.leads,
      "-c",
      "user.name=t",
      "-c",
      "user.email=t@t",
      "commit",
      "-q",
      "--allow-empty",
      "-m",
      "local",
    )
    const ops = scratch()
    const lost = fake(ops, at(14, 15))
    await beat("canary-pull").run({
      ...lost.ctx,
      repo: w.repo,
      run: realRun,
      send: async () => false,
    })
    const next = fake(ops, at(14, 20))
    await beat("canary-pull").run({ ...next.ctx, repo: w.repo, run: realRun })
    expect(next.sent).toHaveLength(1)
  })

  // git runs for real; run-slot.sh is stubbed: it records its argv and the worktree's head as it starts, then runs its command with a bun of its own that exits with code, printing a frozen lockfile's error when it fails.
  const slotted = (code = 0) => {
    const installs: string[][] = []
    const heads: string[] = []
    const bin = realpathSync(mkdtempSync(join(tmpdir(), "canary-pull-bin-")))
    dirs.push(bin)
    writeFileSync(
      join(bin, "bun"),
      `#!/bin/sh\n[ ${code} -eq 0 ] && exit 0\necho "error: lockfile had changes, but lockfile is frozen"\nexit ${code}\n`,
    )
    chmodSync(join(bin, "bun"), 0o755)
    const run: Context["run"] = async (argv, timeoutMs, stdin) => {
      if (!argv[0]!.endsWith("run-slot.sh")) return realRun(argv, timeoutMs, stdin)
      installs.push(argv)
      heads.push(git(argv.at(-1)!, "rev-parse", "HEAD"))
      const proc = Bun.spawnSync(argv.slice(argv.indexOf("--") + 1), {
        env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
        stderr: "pipe",
        stdout: "pipe",
      })
      return { code: proc.exitCode ?? 1, out: proc.stdout.toString() + proc.stderr.toString() }
    }
    return { heads, installs, run }
  }
  const pushLock = (w: ReturnType<typeof world>, file = "bun.lock") => {
    mkdirSync(dirname(join(w.seed, file)), { recursive: true })
    writeFileSync(join(w.seed, file), "{}")
    git(w.seed, "add", file)
    git(w.seed, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "lock")
    git(w.seed, "push", "-q", w.origin, "canary")
  }

  test("installs through run-slot in a worktree whose pull changed bun.lock (#1628)", async () => {
    const w = world()
    pushLock(w)
    const ops = scratch()
    const { installs, run } = slotted()
    const { ctx, sent } = fake(ops, at(14, 5))
    await beat("canary-pull").run({ ...ctx, repo: w.repo, run })
    expect(installs).toHaveLength(1)
    expect(installs[0]!.slice(0, 3)).toEqual([join(ops, "run-slot.sh"), "ops-tick", "--"])
    expect(installs[0]!.at(-1)).toBe(w.leads)
    expect(installs[0]!.join(" ")).toContain("bun install --frozen-lockfile --ignore-scripts")
    expect(sent).toEqual([])
  })

  // On 2 Nov the leads worktree fast-forwarded onto a new workspace dependency, then its install waited 42s for a slot, and a roster.ts run in that gap failed on "Cannot find module".
  test("takes the slot before it fast-forwards a pull that changed bun.lock, so the worktree never runs new code on old node_modules (#599)", async () => {
    const w = world()
    const old = git(w.leads, "rev-parse", "HEAD")
    pushLock(w)
    const { heads, run } = slotted()
    const { ctx, sent } = fake(scratch(), at(14, 5))
    await beat("canary-pull").run({ ...ctx, repo: w.repo, run })
    expect(heads).toEqual([old])
    expect(git(w.leads, "rev-parse", "HEAD")).toBe(git(w.origin, "rev-parse", "canary"))
    expect(sent).toEqual([])
  })

  test("names a pull that changed bun.lock and cannot fast-forward as a pull, not an install", async () => {
    const w = world()
    git(
      w.leads,
      "-c",
      "user.name=t",
      "-c",
      "user.email=t@t",
      "commit",
      "-q",
      "--allow-empty",
      "-m",
      "local",
    )
    pushLock(w)
    const { run } = slotted()
    const { ctx, sent } = fake(scratch(), at(14, 5))
    await beat("canary-pull").run({ ...ctx, repo: w.repo, run })
    expect(sent).toHaveLength(1)
    expect(sent[0]!.text).toStartWith(`canary-pull: ${w.leads} did not fast-forward:`)
  })

  test("installs in a worktree whose pull changed a nested package.json alone", async () => {
    const w = world()
    pushLock(w, "web/next/package.json")
    const { installs, run } = slotted()
    const { ctx } = fake(scratch(), at(14, 5))
    await beat("canary-pull").run({ ...ctx, repo: w.repo, run })
    expect(installs).toHaveLength(1)
  })

  test("runs no install for a pull that changed no bun.lock or package.json", async () => {
    const w = world()
    const { installs, run } = slotted()
    const { ctx } = fake(scratch(), at(14, 5))
    await beat("canary-pull").run({ ...ctx, repo: w.repo, run })
    expect(git(w.leads, "rev-parse", "HEAD")).toBe(git(w.origin, "rev-parse", "canary"))
    expect(installs).toEqual([])
  })

  test("names a failed install to ops", async () => {
    const w = world()
    pushLock(w)
    const { run } = slotted(1)
    const { ctx, sent } = fake(scratch(), at(14, 5))
    await beat("canary-pull").run({ ...ctx, repo: w.repo, run })
    expect(sent).toEqual([
      {
        text: `canary-pull: ${w.leads} did not install: error: lockfile had changes, but lockfile is frozen`,
        to: "ops",
      },
    ])
  })

  test("retries a failed install on the next beat with nothing pulled, until one exits 0", async () => {
    const w = world()
    pushLock(w)
    const ops = scratch()
    await beat("canary-pull").run({
      ...fake(ops, at(14, 5)).ctx,
      repo: w.repo,
      run: slotted(1).run,
    })
    const retry = slotted()
    await beat("canary-pull").run({ ...fake(ops, at(14, 10)).ctx, repo: w.repo, run: retry.run })
    expect(retry.installs).toHaveLength(1)
    expect(JSON.parse(readFileSync(join(ops, "tick", "canary-pull-told.json"), "utf8"))).toEqual({})
    const after = slotted()
    await beat("canary-pull").run({ ...fake(ops, at(14, 15)).ctx, repo: w.repo, run: after.run })
    expect(after.installs).toEqual([])
  })

  // Another session's fetch can move @{u} while a beat runs, so the beat reads it once after its own fetch and works from that sha alone.
  test("fast-forwards to the head it read, so a bun.lock change fetched mid-beat waits for the next beat's install", async () => {
    const w = world()
    const s = slotted()
    let raced = false
    const run: Context["run"] = async (argv, timeoutMs, stdin) => {
      if (!raced && argv[0] === "git" && argv.includes("merge")) {
        raced = true
        pushLock(w)
        git(w.leads, "fetch", "-q")
      }
      return s.run(argv, timeoutMs, stdin)
    }
    const ops = scratch()
    await beat("canary-pull").run({ ...fake(ops, at(14, 5)).ctx, repo: w.repo, run })
    expect(existsSync(join(w.leads, "bun.lock"))).toBe(false)
    const next = slotted()
    await beat("canary-pull").run({ ...fake(ops, at(14, 10)).ctx, repo: w.repo, run: next.run })
    expect(next.installs).toHaveLength(1)
    expect(existsSync(join(w.leads, "bun.lock"))).toBe(true)
  })

  test("owes a failed install even when canary moves on before the beat reads the result", async () => {
    const w = world()
    pushLock(w)
    const s = slotted(1)
    const run: Context["run"] = async (argv, timeoutMs, stdin) => {
      const result = await s.run(argv, timeoutMs, stdin)
      if (argv[0]!.endsWith("run-slot.sh")) {
        git(
          w.seed,
          "-c",
          "user.name=t",
          "-c",
          "user.email=t@t",
          "commit",
          "-q",
          "--allow-empty",
          "-m",
          "later",
        )
        git(w.seed, "push", "-q", w.origin, "canary")
        git(w.leads, "fetch", "-q")
      }
      return result
    }
    const ops = scratch()
    const first = fake(ops, at(14, 5))
    await beat("canary-pull").run({ ...first.ctx, repo: w.repo, run })
    expect(first.sent.map((line) => line.text)).toEqual([
      `canary-pull: ${w.leads} did not install: error: lockfile had changes, but lockfile is frozen`,
    ])
    const next = slotted()
    await beat("canary-pull").run({ ...fake(ops, at(14, 10)).ctx, repo: w.repo, run: next.run })
    expect(next.installs).toHaveLength(1)
  })
})

describe("relay watch", () => {
  const ID = "f167b6b9-f570-4f15-a4b4-eb15b8c4876f"
  const DOWN = " Ops is down. Resolve it; post it to the owner's Inbox only if you cannot."
  const LATE =
    " Ops has not picked it up. Resolve it; post it to the owner's Inbox only if you cannot."

  // The relay's outbox with its three cursors last moved at moved, and the ops manager in the roster, beside the relay's own row unless the machine has no relay. Ops' waiter is down unless a test starts it, the alerts-wait pid file absent, the one down sign the watch reads; a live wait is process.pid, which kill(pid, 0) reads live.
  const outbox = (ops: string, moved: Date, relay = true) => {
    mkdirSync(join(ops, "outbox"), { recursive: true })
    for (const file of ["cursor.json", "dm-cursor.json", "linear-cursor.json"]) {
      writeFileSync(join(ops, "outbox", file), "{}")
      utimesSync(join(ops, "outbox", file), moved, moved)
    }
    const agents: { kind: string; name: string; role: string }[] = [
      { kind: "ops", name: OLD.ops, role: "manager" },
    ]
    if (relay) agents.push({ kind: "runner", name: "runner-plain-relay", role: "runner" })
    writeFileSync(join(ops, "..", "roster.json"), JSON.stringify({ agents }))
  }

  // A live alerts-wait for name, its pid file holding this run's own pid.
  const waiterUp = (ops: string, name: string) => {
    mkdirSync(join(ops, "outbox", "alerts-wait"), { recursive: true })
    writeFileSync(join(ops, "outbox", "alerts-wait", `${name}.pid`), String(process.pid))
  }

  // The waiter queue's lines, each {at, job, text, to}, the late-stop route's record.
  const waiterLines = (ops: string): { at: string; job: string; text: string; to: string }[] =>
    existsSync(join(ops, "outbox", "ops-stuck-alert.jsonl"))
      ? readFileSync(join(ops, "outbox", "ops-stuck-alert.jsonl"), "utf8")
          .trimEnd()
          .split("\n")
          .map((l) => JSON.parse(l))
      : []

  // The relay sending every queued line at moved, the late-stop line it queued among them: cursor.json at each queue's end, all three cursors moved.
  const sentAll = (ops: string, moved: Date) => {
    const queues = readdirSync(join(ops, "outbox")).filter((f) => /^ops-.+\.jsonl$/.test(f))
    const ends = Object.fromEntries(
      queues.map((f) => [f, readFileSync(join(ops, "outbox", f)).length]),
    )
    writeFileSync(join(ops, "outbox", "cursor.json"), JSON.stringify(ends))
    for (const file of ["cursor.json", "dm-cursor.json", "linear-cursor.json"])
      if (existsSync(join(ops, "outbox", file))) utimesSync(join(ops, "outbox", file), moved, moved)
  }

  // sysctl's line for a kern time, as measured: `{ sec = <s>, usec = <us> } <date>`, 0 for a wake the machine has not had.
  const kern = (date?: Date) =>
    `{ sec = ${date ? Math.floor(date.getTime() / 1000) : 0}, usec = ${date ? 147343 : 0} } Sat Nov 14 05:25:54 2026\n`

  // procps's sysctl on Linux, which has no kern.boottime: it says so and exits 255.
  const LINUX_BOOT = {
    "kern.boottime": {
      code: 255,
      err: "sysctl: cannot stat /proc/sys/kern/boottime: No such file or directory\n",
    },
  }

  // A context whose runs answer bun run ask and sysctl's boot and wake times (procps's refusal with linux), recording each ask call with its stdin; a "pending" peek leaves a line in a queue past cursor.json's offset for drain.ts's peek to read, any other leaves none.
  const watch = (
    ops: string,
    now: Date,
    peek: string,
    code = 0,
    up: { boot?: Date; linux?: boolean; wake?: Date } = {},
  ) => {
    const queue = join(ops, "outbox", "ops-unstick.jsonl")
    if (peek.startsWith("pending")) writeFileSync(queue, `${JSON.stringify({ text: "x" })}\n`)
    else rmSync(queue, { force: true })
    const asks: { argv: string[]; stdin?: string }[] = []
    const { ctx, sent } = fake(ops, now)
    const { run } = fakeRun({
      ask: { code, out: `${ID}\n#i601\n` },
      ...(up.boot ? { "kern.boottime": kern(up.boot) + kern(up.wake) } : {}),
      ...(up.linux ? LINUX_BOOT : {}),
    })
    ctx.run = async (argv, timeoutMs, stdin) => {
      if (argv.includes("ask")) asks.push({ argv, stdin })
      return run(argv, timeoutMs, stdin)
    }
    return { asks, ctx, sent }
  }

  const iso = (date: Date) => date.toISOString().replace(/\.\d{3}Z$/, "Z")

  // The relay-watch state an Inbox alert posted before this route left behind: its item, its poster and when it posted.
  const openAlert = (ops: string, posted: Date) => {
    mkdirSync(join(ops, "tick"), { recursive: true })
    writeFileSync(
      join(ops, "tick", "relay-watch.json"),
      JSON.stringify({ at: posted.toISOString(), by: OLD.ops, id: ID, pendingSince: posted }),
    )
  }

  const resolveArgv = (note: string) => [
    "bun",
    "run",
    "--silent",
    "--cwd",
    "/repo",
    "ask",
    "resolve",
    ID,
    "--by",
    OLD.ops,
    "--note",
    note,
  ]

  const MOVED_ROUTE = "This alert goes to the dispatcher now, not the Inbox"

  test("queues the stop for the dispatcher's waiter, and posts nothing to the Inbox, once Ops' waiter is down and a line has waited past two cycles with no relay cursor moving", async () => {
    const ops = scratch()
    outbox(ops, at(14, 7))
    for (const minute of [20, 25]) {
      const tick = watch(ops, at(14, minute), "pending: ops-unstick.jsonl")
      await beat("relay-watch").run(tick.ctx)
      expect(tick.asks).toEqual([])
      expect(waiterLines(ops)).toEqual([])
    }
    const first = watch(ops, at(14, 30), "pending: ops-unstick.jsonl")
    await beat("relay-watch").run(first.ctx)
    expect(first.asks).toEqual([])
    expect(first.sent).toEqual([])
    expect(waiterLines(ops)).toEqual([
      {
        at: iso(at(14, 30)),
        job: "stuck-alert",
        text: `The ops relay is down: no ops line has gone out since ${iso(at(14, 7))}. Resume runner-plain-relay.${DOWN}`,
        to: OLD.dispatcher,
      },
    ])
    const still = watch(ops, at(14, 35), "pending: ops-unstick.jsonl")
    await beat("relay-watch").run(still.ctx)
    expect(still.asks).toEqual([])
    expect(waiterLines(ops)).toHaveLength(1)
    sentAll(ops, at(14, 38))
    const back = watch(ops, at(14, 40), "timeout")
    await beat("relay-watch").run(back.ctx)
    expect(back.asks).toEqual([])
    expect(existsSync(join(ops, "tick", "relay-watch.json"))).toBe(false)
  })

  test("a machine with no relay judges Ops' sweep: a line may wait two sweeps, then the dispatcher's line names the sweep and no relay session", async () => {
    const ops = scratch()
    outbox(ops, at(14, 7), false)
    for (const minute of [20, 25, 35, 45])
      await beat("relay-watch").run(
        watch(ops, at(14, minute), "pending: ops-session-resume.jsonl").ctx,
      )
    expect(waiterLines(ops)).toEqual([])
    const late = watch(ops, at(14, 50), "pending: ops-session-resume.jsonl")
    await beat("relay-watch").run(late.ctx)
    expect(late.asks).toEqual([])
    expect(late.sent).toEqual([])
    expect(waiterLines(ops).map(({ text, to }) => ({ text, to }))).toEqual([
      {
        text: `Ops' sweep is late: no ops line has gone out since ${iso(at(14, 7))}. Ops runs its sweep, whose step 2 runs ops:outbox.${DOWN}`,
        to: OLD.dispatcher,
      },
    ])
  })

  test("a machine with no relay queues nothing while Ops' sweep drains within its cadence", async () => {
    const ops = scratch()
    outbox(ops, at(14, 7), false)
    const asks: unknown[] = []
    for (const minute of [20, 35, 50, 65, 80]) {
      const tick = watch(ops, at(14, minute), "pending: ops-unstick.jsonl")
      await beat("relay-watch").run(tick.ctx)
      asks.push(...tick.asks)
      outbox(ops, at(14, minute + 2), false)
    }
    expect(asks).toEqual([])
    expect(waiterLines(ops)).toEqual([])
  })

  test("a restart after a power-off times the wait from the boot, once ops-session-resume's window has passed, not from the line seen before it", async () => {
    const ops = scratch()
    outbox(ops, at(7, 0), false)
    await beat("relay-watch").run(watch(ops, at(7, 5), "pending: ops-unstick.jsonl").ctx)
    const boot = at(13, 35)
    const held: unknown[] = []
    for (const minute of [40, 45, 50, 55, 60, 65]) {
      const tick = watch(ops, at(13, minute), "pending: ops-unstick.jsonl", 0, { boot })
      await beat("relay-watch").run(tick.ctx)
      held.push(...tick.asks, ...waiterLines(ops))
    }
    expect(held).toEqual([])
    const due = watch(ops, at(14, 10), "pending: ops-unstick.jsonl", 0, { boot })
    await beat("relay-watch").run(due.ctx)
    expect(due.asks).toEqual([])
    expect(waiterLines(ops).map(({ at: queued, to }) => ({ at: queued, to }))).toEqual([
      { at: iso(at(14, 10)), to: OLD.dispatcher },
    ])
  })

  test("on Linux the boot comes from /proc/stat's btime, so a restart there times the wait from the boot too", async () => {
    const ops = scratch()
    outbox(ops, at(7, 0), false)
    const boot = at(13, 35)
    await withProc(procDir({ boot: Math.floor(boot.getTime() / 1000) }), async () => {
      const linux = { linux: true }
      await beat("relay-watch").run(
        watch(ops, at(7, 5), "pending: ops-unstick.jsonl", 0, linux).ctx,
      )
      const held: unknown[] = []
      for (const minute of [40, 45, 50, 55, 60, 65]) {
        const tick = watch(ops, at(13, minute), "pending: ops-unstick.jsonl", 0, linux)
        await beat("relay-watch").run(tick.ctx)
        held.push(...tick.asks, ...waiterLines(ops))
      }
      expect(held).toEqual([])
      const due = watch(ops, at(14, 10), "pending: ops-unstick.jsonl", 0, linux)
      await beat("relay-watch").run(due.ctx)
      expect(waiterLines(ops).map((l) => l.to)).toEqual([OLD.dispatcher])
    })
  })

  test("a wake from sleep after the boot times the wait from the wake", async () => {
    const ops = scratch()
    outbox(ops, at(7, 0))
    await beat("relay-watch").run(watch(ops, at(7, 5), "pending: ops-unstick.jsonl").ctx)
    const up = { boot: at(1, 0), wake: at(13, 30) }
    const early = watch(ops, at(13, 40), "pending: ops-unstick.jsonl", 0, up)
    await beat("relay-watch").run(early.ctx)
    expect(waiterLines(ops)).toEqual([])
    const due = watch(ops, at(13, 45), "pending: ops-unstick.jsonl", 0, up)
    await beat("relay-watch").run(due.ctx)
    expect(waiterLines(ops).map((l) => l.to)).toEqual([OLD.dispatcher])
  })

  test("a resume record alone makes it a relay machine, whose line names the relay as today", async () => {
    const ops = scratch()
    outbox(ops, at(14, 7), false)
    mkdirSync(join(ops, "..", "resume"), { recursive: true })
    writeFileSync(join(ops, "..", "resume", "runner-plain-relay.sh"), "exit 0\n")
    await beat("relay-watch").run(watch(ops, at(14, 20), "pending: ops-session-resume.jsonl").ctx)
    await beat("relay-watch").run(watch(ops, at(14, 30), "pending: ops-session-resume.jsonl").ctx)
    expect(waiterLines(ops).map((l) => l.text)).toEqual([
      `The ops relay is down: no ops line has gone out since ${iso(at(14, 7))}. Resume runner-plain-relay.${DOWN}`,
    ])
  })

  test("a relay that has never run, with no cursor at all, judges the lines queued since the watch began, and a caught-up relay reads none", async () => {
    const ops = scratch()
    mkdirSync(join(ops, "outbox"), { recursive: true })
    writeFileSync(
      join(ops, "..", "roster.json"),
      JSON.stringify({ agents: [{ kind: "ops", name: OLD.ops, role: "manager" }] }),
    )
    const queue = join(ops, "outbox", "ops-session-resume.jsonl")
    const line = (date: Date) =>
      `${JSON.stringify({ at: iso(date), job: "session-resume", text: "carry on", to: "w" })}\n`
    writeFileSync(queue, line(at(13, 0)))
    await beat("relay-watch").run(watch(ops, at(14, 0), "timeout").ctx)
    appendFileSync(queue, line(at(14, 5)))
    for (const minute of [10, 25])
      await beat("relay-watch").run(watch(ops, at(14, minute), "timeout").ctx)
    expect(waiterLines(ops)).toEqual([])
    const due = watch(ops, at(14, 40), "timeout")
    await beat("relay-watch").run(due.ctx)
    expect(due.asks).toEqual([])
    expect(waiterLines(ops).map((l) => l.text)).toEqual([
      `The outbox relay has never run: no ops line has gone out since the watch began, and this machine relays through Ops' sweep. Ops runs its sweep, whose step 2 runs ops:outbox.${DOWN}`,
    ])
    sentAll(ops, at(14, 45))
    await beat("relay-watch").run(watch(ops, at(14, 50), "timeout").ctx)
    expect(existsSync(join(ops, "tick", "relay-watch.json"))).toBe(false)
    await beat("relay-watch").run(watch(ops, at(15, 30), "timeout").ctx)
    expect(waiterLines(ops)).toHaveLength(1)
    expect(existsSync(join(ops, "tick", "relay-watch-start"))).toBe(false)
  })

  test("a relay that has never run counts no line queued before the watch began, and on a relay machine names the relay", async () => {
    const ops = scratch()
    mkdirSync(join(ops, "outbox"), { recursive: true })
    writeFileSync(
      join(ops, "..", "roster.json"),
      JSON.stringify({
        agents: [
          { kind: "ops", name: OLD.ops, role: "manager" },
          { kind: "runner", name: "runner-plain-relay", role: "runner" },
        ],
      }),
    )
    const queue = join(ops, "outbox", "ops-session-resume.jsonl")
    const line = (date: Date) =>
      `${JSON.stringify({ at: iso(date), job: "session-resume", text: "carry on", to: "w" })}\n`
    writeFileSync(queue, line(at(13, 0)))
    for (const minute of [0, 10, 20, 30])
      await beat("relay-watch").run(watch(ops, at(14, minute), "timeout").ctx)
    expect(waiterLines(ops)).toEqual([])
    appendFileSync(queue, line(at(14, 35)))
    await beat("relay-watch").run(watch(ops, at(14, 40), "timeout").ctx)
    await beat("relay-watch").run(watch(ops, at(14, 50), "timeout").ctx)
    expect(waiterLines(ops).map((l) => l.text)).toEqual([
      `The ops relay has never run: no ops line has gone out since the watch began. Resume runner-plain-relay.${DOWN}`,
    ])
  })

  test("queues nothing while nothing waits, and times the wait itself, not the cursors' age", async () => {
    const ops = scratch()
    outbox(ops, at(14, 7))
    await beat("relay-watch").run(watch(ops, at(15, 0), "timeout").ctx)
    await beat("relay-watch").run(watch(ops, at(15, 5), "pending: ops-sweep.jsonl").ctx)
    await beat("relay-watch").run(watch(ops, at(15, 10), "timeout").ctx)
    await beat("relay-watch").run(watch(ops, at(15, 15), "pending: ops-sweep.jsonl").ctx)
    await beat("relay-watch").run(watch(ops, at(15, 20), "pending: ops-sweep.jsonl").ctx)
    expect(waiterLines(ops)).toEqual([])
  })

  test("a cursor that moves while a line waits starts the wait over", async () => {
    const ops = scratch()
    outbox(ops, at(14, 7))
    await beat("relay-watch").run(watch(ops, at(14, 20), "pending: a.jsonl").ctx)
    outbox(ops, at(14, 27))
    await beat("relay-watch").run(watch(ops, at(14, 30), "pending: b.jsonl").ctx)
    await beat("relay-watch").run(watch(ops, at(14, 35), "pending: b.jsonl").ctx)
    expect(waiterLines(ops)).toEqual([])
    await beat("relay-watch").run(watch(ops, at(14, 40), "pending: b.jsonl").ctx)
    expect(waiterLines(ops)).toHaveLength(1)
  })

  test("an Inbox alert left open from before this route is resolved on the first cycle, and a later stop posts nothing to the Inbox", async () => {
    const ops = scratch()
    outbox(ops, at(14, 7))
    openAlert(ops, at(14, 30))
    const first = watch(ops, at(14, 35), "pending: ops-unstick.jsonl")
    await beat("relay-watch").run(first.ctx)
    expect(first.asks.map((a) => a.argv)).toEqual([resolveArgv(MOVED_ROUTE)])
    expect(existsSync(join(ops, "tick", "relay-watch.json"))).toBe(false)
    const asks: unknown[] = []
    for (const minute of [40, 45, 50, 55]) {
      const tick = watch(ops, at(14, minute), "pending: ops-unstick.jsonl")
      await beat("relay-watch").run(tick.ctx)
      asks.push(...tick.asks)
    }
    expect(asks).toEqual([])
    expect(waiterLines(ops).map((l) => l.to)).toEqual([OLD.dispatcher])
  })

  test("an Inbox alert left open from before this route is resolved on the first cycle while a sweep hold stands", async () => {
    const ops = scratch()
    outbox(ops, at(14, 7))
    openAlert(ops, at(14, 30))
    writeFileSync(join(ops, "sweep-hold-until"), `${iso(at(16, 0))}\n`)
    const held = watch(ops, at(14, 35), "pending: ops-unstick.jsonl")
    await beat("relay-watch").run(held.ctx)
    expect(held.asks.map((a) => a.argv)).toEqual([resolveArgv(MOVED_ROUTE)])
    expect(existsSync(join(ops, "tick", "relay-watch.json"))).toBe(false)
  })

  test("a resolve that fails throws for the heartbeat and keeps its state, so the next cycle tries again, and an item already gone counts as resolved", async () => {
    const ops = scratch()
    outbox(ops, at(14, 7))
    openAlert(ops, at(14, 30))
    const stuck = watch(ops, at(14, 35), "pending: ops-unstick.jsonl", 1)
    await expect(beat("relay-watch").run(stuck.ctx)).rejects.toThrow(`bun run ask resolve ${ID}`)
    expect(JSON.parse(readFileSync(join(ops, "tick", "relay-watch.json"), "utf8")).id).toBe(ID)
    const gone = watch(ops, at(14, 40), "pending: ops-unstick.jsonl")
    gone.ctx.run = fakeRun({ ask: { code: 1, err: `dashboard-ask: no inbox item ${ID}\n` } }).run
    await beat("relay-watch").run(gone.ctx)
    expect(existsSync(join(ops, "tick", "relay-watch.json"))).toBe(false)
  })

  test("queues the late-stop line for ops' waiter once a line has waited past two cycles, then the dispatcher's at the escalation window, while Ops' waiter is live", async () => {
    const ops = scratch()
    outbox(ops, at(14, 7))
    waiterUp(ops, OLD.ops)
    for (const minute of [20, 25]) {
      const tick = watch(ops, at(14, minute), "pending: ops-unstick.jsonl")
      await beat("relay-watch").run(tick.ctx)
      expect(waiterLines(ops)).toEqual([])
      expect(tick.sent).toEqual([])
    }
    const line = `The ops relay is down: no ops line has gone out since ${iso(at(14, 7))}. Resume runner-plain-relay.`
    const told = watch(ops, at(14, 30), "pending: ops-unstick.jsonl")
    await beat("relay-watch").run(told.ctx)
    expect(waiterLines(ops)).toEqual([
      { at: iso(at(14, 30)), job: "stuck-alert", text: line, to: OLD.ops },
    ])
    expect(told.sent).toEqual([])
    const escalated = watch(ops, at(14, 35), "pending: ops-unstick.jsonl")
    await beat("relay-watch").run(escalated.ctx)
    expect(waiterLines(ops)).toEqual([
      { at: iso(at(14, 30)), job: "stuck-alert", text: line, to: OLD.ops },
      { at: iso(at(14, 35)), job: "stuck-alert", text: `${line}${LATE}`, to: OLD.dispatcher },
    ])
    const again = watch(ops, at(14, 40), "pending: ops-unstick.jsonl")
    await beat("relay-watch").run(again.ctx)
    expect(waiterLines(ops)).toHaveLength(2)
    expect([told.asks, escalated.asks, again.asks]).toEqual([[], [], []])
  })

  test("a dispatcher told while Ops was down is not told again once Ops' waiter comes back and gets its own line", async () => {
    const ops = scratch()
    outbox(ops, at(14, 7))
    for (const minute of [20, 25, 30])
      await beat("relay-watch").run(watch(ops, at(14, minute), "pending: ops-unstick.jsonl").ctx)
    expect(waiterLines(ops).map((l) => l.to)).toEqual([OLD.dispatcher])
    waiterUp(ops, OLD.ops)
    for (const minute of [35, 40, 45, 50])
      await beat("relay-watch").run(watch(ops, at(14, minute), "pending: ops-unstick.jsonl").ctx)
    expect(waiterLines(ops).map((l) => l.to)).toEqual([OLD.dispatcher, OLD.ops])
  })

  test("queues nothing while ops/sweep-hold-until holds a future time, judges fresh once it passes, and reads an empty or unreadable hold as none", async () => {
    const ops = scratch()
    outbox(ops, at(14, 7))
    writeFileSync(join(ops, "sweep-hold-until"), `${iso(at(15, 0))}\n`)
    for (const minute of [30, 40, 50]) {
      const tick = watch(ops, at(14, minute), "pending: ops-unstick.jsonl")
      await beat("relay-watch").run(tick.ctx)
      expect(tick.asks).toEqual([])
      expect(waiterLines(ops)).toEqual([])
    }
    writeFileSync(join(ops, "sweep-hold-until"), `${iso(at(14, 45))}\n`)
    const fresh = watch(ops, at(14, 50), "pending: ops-unstick.jsonl")
    await beat("relay-watch").run(fresh.ctx)
    expect(fresh.sent).toEqual([])
    expect(waiterLines(ops)).toEqual([])
    writeFileSync(join(ops, "sweep-hold-until"), "")
    waiterUp(ops, OLD.ops)
    const due = watch(ops, at(15, 20), "pending: ops-unstick.jsonl")
    await beat("relay-watch").run(due.ctx)
    expect(due.asks).toEqual([])
    expect(waiterLines(ops).map((l) => l.to)).toEqual([OLD.ops])
    writeFileSync(join(ops, "sweep-hold-until"), "not a time at all")
    await beat("relay-watch").run(watch(ops, at(15, 50), "pending: ops-unstick.jsonl").ctx)
    expect(waiterLines(ops).map((l) => l.to)).toEqual([OLD.ops, OLD.dispatcher])
  })
})

describe("the relay's own resume", () => {
  const UP = "/m/scripts/spawn.sh resume runner-plain-relay /m 7777 --backend claude"
  const RUN = [...UP.split(" "), "--brief", "brief-runner-plain-relay.md"]

  test("runs the relay's resume line itself rather than queueing it for the relay, once, and tells ops", async () => {
    const ops = scratch()
    writeFileSync(join(ops, "..", "roster.json"), JSON.stringify({ agents: [] }))
    writeFileSync(
      join(ops, "ops-linear-dm.json"),
      JSON.stringify({ lastBeatAt: at(14, 7).toISOString(), lastResult: "ok" }),
    )
    const { ctx, runs, sent } = fake(ops, at(14, 7), { ...QUIET_LOAD, "--sessions": UP })
    await beat("sweep").run(ctx)
    expect(runs).toContainEqual(RUN)
    expect(sent).toEqual([{ text: `Resumed runner-plain-relay: ${UP}`, to: "ops" }])
    const up = fake(ops, at(14, 37), QUIET_LOAD)
    await beat("sweep").run(up.ctx)
    expect(up.runs).not.toContainEqual(RUN)
  })

  test("the same resume line returns with the next outage and runs again, since a resume keeps the session id", async () => {
    const ops = scratch()
    writeFileSync(join(ops, "..", "roster.json"), JSON.stringify({ agents: [] }))
    writeFileSync(
      join(ops, "ops-linear-dm.json"),
      JSON.stringify({ lastBeatAt: at(14, 7).toISOString(), lastResult: "ok" }),
    )
    await beat("sweep").run(fake(ops, at(14, 7), { ...QUIET_LOAD, "--sessions": UP }).ctx)
    await beat("sweep").run(fake(ops, at(14, 37), QUIET_LOAD).ctx)
    const next = fake(ops, at(15, 7), { ...QUIET_LOAD, "--sessions": UP })
    await beat("sweep").run(next.ctx)
    expect(next.runs).toContainEqual(RUN)
  })

  test("a resume that fails is named to ops and runs again at the next sweep", async () => {
    const ops = scratch()
    writeFileSync(join(ops, "..", "roster.json"), JSON.stringify({ agents: [] }))
    writeFileSync(
      join(ops, "ops-linear-dm.json"),
      JSON.stringify({ lastBeatAt: at(14, 7).toISOString(), lastResult: "ok" }),
    )
    const first = fake(ops, at(14, 7), {
      "--brief brief-runner-plain-relay.md": {
        code: 2,
        err: "spawn.sh: refused: load 40 over 16\n",
      },
      ...QUIET_LOAD,
      "--sessions": UP,
    })
    await beat("sweep").run(first.ctx)
    expect(first.sent).toEqual([
      {
        text: "Felled runner-plain-relay; its resume failed (exit 2): spawn.sh: refused: load 40 over 16",
        to: "ops",
      },
    ])
    const next = fake(ops, at(14, 37), { ...QUIET_LOAD, "--sessions": UP })
    await beat("sweep").run(next.ctx)
    expect(next.runs).toContainEqual(RUN)
  })
})

test("the switch watch reads no account on a machine with no extensions, so it stays quiet", async () => {
  const data = mkdtempSync(join(tmpdir(), "ops-tick-switch-"))
  expect(await switchAccount(join(data, "ops"))).toBe("")
  rmSync(data, { force: true, recursive: true })
})

describe("the focus card", () => {
  test("posts one Inbox update under the ops manager's name once focus.json has lapsed, and none while it stands (#974)", async () => {
    const ops = scratch()
    const focus = (until: string) =>
      writeFileSync(
        join(ops, "..", "focus.json"),
        JSON.stringify({
          by: "shell",
          reason: "a timed demo",
          session: "worker-f",
          since: "2026-10-19T08:00:00.000Z",
          until,
        }),
      )
    focus("2026-10-19T09:00:00.000Z")
    const standing = fake(ops, new Date("2026-10-19T08:30:00.000Z"))
    await beat("focus-card").run(standing.ctx)
    expect(standing.runs).toEqual([])
    const ended = fake(ops, new Date("2026-10-19T09:00:30.000Z"))
    await beat("focus-card").run(ended.ctx)
    expect(ended.runs).toEqual([["bun", "run", "--silent", "--cwd", "/repo", "ask", "new"]])
    expect(JSON.parse(ended.inputs[0]!)).toMatchObject({
      from: OLD.ops,
      kind: "update",
      preview: { outcome: "finding" },
      title: "Focus for worker-f ended: 0 runs queued while it stood, 0m0s in all",
    })
    await beat("focus-card").run(ended.ctx)
    expect(ended.runs).toHaveLength(1)
  })

  // PG-1349: the focus card waited for the owner's Done after everything it pointed at was answered
  test("resolves itself once no ask that came in while focus stood is open, and stays while one is (PG-1349)", async () => {
    const ops = scratch()
    writeFileSync(
      join(ops, "..", "roster.json"),
      JSON.stringify({ agents: [{ kind: "ops", name: OLD.ops, role: "manager" }] }),
    )
    writeFileSync(
      join(ops, "..", "focus.json"),
      JSON.stringify({
        by: "shell",
        reason: "a timed demo",
        session: "worker-f",
        since: "2026-10-19T08:00:00.000Z",
        until: "2026-10-19T09:00:00.000Z",
      }),
    )
    const ended = fake(ops, new Date("2026-10-19T09:00:30.000Z"), ASKED)
    await beat("focus-card").run(ended.ctx)
    expect(ended.runs).toEqual([["bun", "run", "--silent", "--cwd", "/repo", "ask", "new"]])
    const open = [
      "bun",
      "run",
      "--silent",
      "--cwd",
      "/repo",
      "ask",
      "open",
      "--awake",
      "--since",
      "2026-10-19T08:00:00.000Z",
      "--until",
      "2026-10-19T09:00:00.000Z",
    ]
    const waiting = fake(ops, new Date("2026-10-19T09:05:00.000Z"), {
      "ask open": "#i600 decision from worker-q · Ship the made-up fix?\n",
    })
    await beat("focus-card").run(waiting.ctx)
    expect(waiting.runs).toEqual([open])
    const clear = fake(ops, new Date("2026-10-19T09:10:00.000Z"), { "ask open": "" })
    await beat("focus-card").run(clear.ctx)
    expect(clear.runs).toEqual([
      open,
      [
        "bun",
        "run",
        "--silent",
        "--cwd",
        "/repo",
        "ask",
        "resolve",
        "f167b6b9-f570-4f15-a4b4-eb15b8c4876f",
        "--by",
        OLD.ops,
        "--note",
        "Everything that came in while focus stood is answered or put away",
      ],
    ])
    const after = fake(ops, new Date("2026-10-19T09:15:00.000Z"))
    await beat("focus-card").run(after.ctx)
    expect(after.runs).toEqual([])
  })

  // PG-3174: an item the owner archived or put off with Later still printed in ask open, so the card never resolved while one stood in its window
  test("resolves once the only items left in its window are archived or put off, and stays while one there is awake (PG-3174)", async () => {
    const ops = scratch()
    writeFileSync(
      join(ops, "..", "roster.json"),
      JSON.stringify({ agents: [{ kind: "ops", name: OLD.ops, role: "manager" }] }),
    )
    writeFileSync(
      join(ops, "..", "focus.json"),
      JSON.stringify({
        by: "shell",
        reason: "a timed demo",
        session: "worker-f",
        since: "2026-10-19T08:00:00.000Z",
        until: "2026-10-19T09:00:00.000Z",
      }),
    )
    await beat("focus-card").run(fake(ops, new Date("2026-10-19T09:00:30.000Z"), ASKED).ctx)
    // plain ask open still prints the put-away items, with their view; --awake prints only an awake one
    const putAway =
      "#i602 decision from worker-q · Archive the made-up note? · archived 2026-10-19T08:30:00.000Z\n#i603 decision from worker-q · Snooze the made-up check? · later until 2026-10-20T08:00:00.000Z\n"
    const awake = fake(ops, new Date("2026-10-19T09:05:00.000Z"), {
      "ask open --awake": "#i604 decision from worker-q · Ship the made-up fix?\n",
      "ask open": `${putAway}#i604 decision from worker-q · Ship the made-up fix?\n`,
    })
    await beat("focus-card").run(awake.ctx)
    expect(awake.runs.map((argv) => argv.slice(5, 8))).toEqual([["ask", "open", "--awake"]])
    const putAwayOnly = fake(ops, new Date("2026-10-19T09:10:00.000Z"), {
      "ask open --awake": "",
      "ask open": putAway,
    })
    await beat("focus-card").run(putAwayOnly.ctx)
    expect(putAwayOnly.runs.map((argv) => argv.slice(5, 7))).toEqual([
      ["ask", "open"],
      ["ask", "resolve"],
    ])
    expect(putAwayOnly.runs[1]!.at(-1)).toBe(
      "Everything that came in while focus stood is answered or put away",
    )
  })

  // PG-1349 round 1: a kept card that had resolved stayed after a later card failed, and every beat after threw on it, so no new card posted
  test("a kept card already resolved is dropped, one whose resolve fails stays for the next beat, and the beat still posts a new card", async () => {
    const ops = scratch()
    mkdirSync(join(ops, "tick"), { recursive: true })
    const window = { since: "2026-10-19T07:00:00.000Z", until: "2026-10-19T07:30:00.000Z" }
    const doneCard = { by: OLD.ops, id: "aaaaaaaa-0000-4000-8000-000000000001", ...window }
    const downCard = { by: OLD.ops, id: "bbbbbbbb-0000-4000-8000-000000000002", ...window }
    writeFileSync(join(ops, "tick", "focus-cards.json"), JSON.stringify([doneCard, downCard]))
    writeFileSync(
      join(ops, "..", "focus.json"),
      JSON.stringify({
        by: "shell",
        reason: "a timed demo",
        session: "worker-f",
        since: "2026-10-19T08:00:00.000Z",
        until: "2026-10-19T09:00:00.000Z",
      }),
    )
    const ended = fake(ops, new Date("2026-10-19T09:00:30.000Z"), {
      ...ASKED,
      "ask open": "",
      [`resolve ${doneCard.id}`]: { code: 1, err: "ask: This update is already resolved\n" },
      [`resolve ${downCard.id}`]: { code: 1, err: "ask: the dashboard is down\n" },
    })
    await expect(beat("focus-card").run(ended.ctx)).rejects.toThrow("ask: the dashboard is down")
    expect(ended.runs.at(-1)).toEqual(["bun", "run", "--silent", "--cwd", "/repo", "ask", "new"])
    const kept = JSON.parse(readFileSync(join(ops, "tick", "focus-cards.json"), "utf8")) as {
      id: string
    }[]
    expect(kept.map((card) => card.id)).toEqual([
      downCard.id,
      "f167b6b9-f570-4f15-a4b4-eb15b8c4876f",
    ])
  })

  test("a post that fails throws, so the beat names it and the next one tries again", async () => {
    const ops = scratch()
    writeFileSync(
      join(ops, "..", "focus.json"),
      JSON.stringify({
        by: "shell",
        reason: "r",
        session: "worker-f",
        since: "2026-10-19T08:00:00.000Z",
        until: "2026-10-19T09:00:00.000Z",
      }),
    )
    const failing = fake(ops, new Date("2026-10-19T09:01:00.000Z"), {
      "ask new": { code: 1, err: "ask: refused\n" },
    })
    await expect(beat("focus-card").run(failing.ctx)).rejects.toThrow(
      "bun run ask new: ask: refused",
    )
    expect(existsSync(join(ops, "..", "focus.json"))).toBe(true)
  })

  // PG-3483: a focus a lead turned on is an infra notice, so its card goes to the dispatcher and the owner's Inbox gets none
  test.each([
    { by: "ops", record: "a lead's" },
    { by: undefined, record: "an older record's, with no by," },
  ])("$record card goes to the dispatcher, with no Inbox item and none kept", async ({ by }) => {
    const ops = scratch()
    writeFileSync(
      join(ops, "..", "focus.json"),
      JSON.stringify({
        by,
        reason: "a timed demo",
        session: "worker-f",
        since: "2026-10-19T08:00:00.000Z",
        until: "2026-10-19T09:00:00.000Z",
      }),
    )
    const ended = fake(ops, new Date("2026-10-19T09:00:30.000Z"), ASKED)
    await beat("focus-card").run(ended.ctx)
    expect(ended.runs).toEqual([])
    expect(ended.sent).toEqual([
      {
        text: "Focus for worker-f ended: 0 runs queued while it stood, 0m0s in all\nFocus was for: a timed demo\nMeasured from run-slot.runs.log.\nWhat came into the Inbox while it stood counts again.",
        to: "dispatcher",
      },
    ])
    expect(existsSync(join(ops, "tick", "focus-cards.json"))).toBe(false)
    await beat("focus-card").run(ended.ctx)
    expect(ended.sent).toHaveLength(1)
  })

  test("a lead's card that does not reach the dispatcher throws and leaves focus.json for the next beat", async () => {
    const ops = scratch()
    writeFileSync(
      join(ops, "..", "focus.json"),
      JSON.stringify({
        by: "ops",
        reason: "r",
        session: "worker-f",
        since: "2026-10-19T08:00:00.000Z",
        until: "2026-10-19T09:00:00.000Z",
      }),
    )
    const failing = fake(ops, new Date("2026-10-19T09:01:00.000Z"))
    await expect(
      beat("focus-card").run({ ...failing.ctx, send: async () => false }),
    ).rejects.toThrow("the focus card did not reach the dispatcher")
    expect(existsSync(join(ops, "..", "focus.json"))).toBe(true)
  })
})

// 31 Oct: tick ran five helpers no checkout held, and the beats' stubs above passed, so their alerts never fired on a real machine.
describe("every script a beat runs", () => {
  const REPO = join(import.meta.dir, "../../../../..")
  // where each base tick.ts joins from lives in a checkout: the ops folder is scripts/ops, linked into the data folder by link-skills.sh
  const BASES: Record<string, string> = {
    "ctx.ops": join(REPO, "scripts", "ops"),
    "ctx.repo": REPO,
    outbox: join(REPO, "scripts", "ops", "outbox"),
  }
  const source = readFileSync(join(REPO, "packages/scripts/src/ops-tick/tick.ts"), "utf8")
  const scripts = [
    ...[...source.matchAll(/join\((ctx\.ops|ctx\.repo|outbox)((?:, "[^"]+")+)\)/g)].map(
      ([, base, rest]) =>
        join(BASES[base!]!, ...[...rest!.matchAll(/"([^"]+)"/g)].map((m) => m[1]!)),
    ),
    ...[...source.matchAll(/python\(ctx, "([^"]+)"/g)].map(([, path]) =>
      join(BASES["ctx.ops"]!, path!),
    ),
  ].filter((path) => /\.(py|sh|ts)$/.test(path))

  test("is a file in the repo", () => {
    expect(scripts.length).toBeGreaterThan(0)
    expect(
      scripts.filter((path) => !existsSync(path)).map((path) => path.slice(REPO.length + 1)),
    ).toEqual([])
  })
})

// Linux has no vm.loadavg: procps's sysctl says so and exits 255, so the load comes from /proc/loadavg, and with neither it is named, never read as 0 (#2201).
describe("the load where sysctl has no vm.loadavg", () => {
  const LINUX = {
    "vm.loadavg": {
      code: 255,
      err: "sysctl: cannot stat /proc/sys/vm/loadavg: No such file or directory\n",
    },
  }
  const saved = process.env.PLAYGROUND_PROC
  afterAll(() => {
    process.env.PLAYGROUND_PROC = saved
  })

  test("the tick beat reads /proc/loadavg's load5", async () => {
    process.env.PLAYGROUND_PROC = procDir({ load1: 12, load5: 16.5 })
    const { ctx, sent } = fake(scratch(), at(13, 3), { ...LINUX, "pcpu=": PS })
    await beat("tick").run(ctx)
    expect(sent).toEqual([
      {
        text: "load5 16.5: bun pid 4242: 300% CPU cmux pid 311: 90% CPU launchd pid 12: 10% CPU kernel_task pid 1: 0% CPU",
        to: "builder",
      },
    ])
  })

  test.each([
    ["sysctl exits non-zero and /proc/loadavg is missing", LINUX],
    ["sysctl prints nothing and /proc/loadavg is missing", { "vm.loadavg": "" }],
    ["sysctl prints no numbers and /proc/loadavg is missing", { "vm.loadavg": "{ x y z }\n" }],
  ])("the tick beat names an unread load when %s", async (_, answers) => {
    process.env.PLAYGROUND_PROC = procDir({}, ["loadavg"])
    const { ctx, sent } = fake(scratch(), at(13, 3), answers)
    await beat("tick").run(ctx)
    expect(sent).toEqual([
      { text: "load5 unread: neither sysctl vm.loadavg nor /proc/loadavg reads", to: "builder" },
    ])
  })

  test("the sweep reads /proc/loadavg's load5 past 30, and names an unread load to ops", async () => {
    const ops = scratch()
    process.env.PLAYGROUND_PROC = procDir({ load1: 31, load5: 31 })
    const high = fake(ops, at(13, 7), LINUX)
    await beat("sweep").run(high.ctx)
    expect(high.sent).toEqual([
      { text: "load5 31 (passed 30); lanes drop to 12", to: "dispatcher" },
      { text: "load5 31: lanes drop to 12", to: "ops" },
    ])
    process.env.PLAYGROUND_PROC = procDir({}, ["loadavg"])
    const unread = fake(ops, at(13, 37), LINUX)
    await beat("sweep").run(unread.ctx)
    expect(unread.sent).toEqual([
      {
        text: "ops-tick sweep: load failed: load5 unread: neither sysctl vm.loadavg nor /proc/loadavg reads",
        to: "ops",
      },
    ])
  })
})

describe("other-logins", () => {
  // A data folder whose policy lists two Claude rows and a GLM row, and stored-login.json naming the first Claude row, in another letter case than its row.
  const logins = (ops: string) => {
    storeWith(
      join(ops, ".."),
      {},
      {
        "usage.accounts": [
          { email: "stored@example.test" },
          { email: "other@example.test", provider: "claude" },
          { label: "zai", provider: "glm" },
        ],
      },
    )
    mkdirSync(join(ops, "usage"), { recursive: true })
    writeFileSync(
      join(ops, "usage", "stored-login.json"),
      JSON.stringify({ account: "Stored@example.test" }),
    )
  }
  const watched = (runs: string[][]) =>
    runs
      .filter((argv) => argv.some((a) => a.endsWith("usage/account-watch.py")))
      .map((a) => a.at(-1))

  test("runs account-watch.py for each Claude row but the stored login, at 21 and 51 past, and logs its line", async () => {
    const ops = scratch()
    logins(ops)
    const { ctx, runs, sent } = fake(ops, at(13, 21), {
      "account-watch.py": "other@example.test: week 12% five-hour 3%",
    })
    await beat("other-logins").run(ctx)
    expect(watched(runs)).toEqual(["other@example.test"])
    expect(beat("other-logins").cron).toBe("21,51 * * * *")
    expect(await Bun.file(join(ops, "log", "account-watch.log")).text()).toContain(
      "other@example.test: week 12% five-hour 3%",
    )
    expect(sent).toEqual([])
  })

  test("a row parked until a later time is not read, and reads again once the time has passed", async () => {
    const ops = scratch()
    storeWith(
      join(ops, ".."),
      {},
      {
        "usage.accounts": [
          { email: "other@example.test", parkedUntil: isoAt(at(18, 0)), provider: "claude" },
        ],
      },
    )
    const parked = fake(ops, at(13, 21), { "account-watch.py": "other@example.test: week 12%" })
    await beat("other-logins").run(parked.ctx)
    expect(watched(parked.runs)).toEqual([])
    const lifted = fake(ops, at(18, 21), { "account-watch.py": "other@example.test: week 12%" })
    await beat("other-logins").run(lifted.ctx)
    expect(watched(lifted.runs)).toEqual(["other@example.test"])
  })

  test("a failed read throws, and the second in a row tells ops once, until a read passes", async () => {
    const ops = scratch()
    logins(ops)
    const failing = { "account-watch.py": { code: 1, out: "other@example.test: token unread" } }
    const first = fake(ops, at(13, 21), failing)
    await expect(beat("other-logins").run(first.ctx)).rejects.toThrow(
      "other@example.test: token unread",
    )
    expect(first.sent).toEqual([])
    const second = fake(ops, at(13, 51), failing)
    await expect(beat("other-logins").run(second.ctx)).rejects.toThrow()
    expect(second.sent).toEqual([
      {
        text: "other-logins: other@example.test's usage read failed 2 times in a row, so spawn.sh skips the usage check for --account other@example.test: other@example.test: token unread",
        to: "ops",
      },
    ])
    const third = fake(ops, at(14, 21), failing)
    await expect(beat("other-logins").run(third.ctx)).rejects.toThrow()
    expect(third.sent).toEqual([])
    await beat("other-logins").run(fake(ops, at(14, 51), { "account-watch.py": "ok" }).ctx)
    await expect(beat("other-logins").run(fake(ops, at(15, 21), failing).ctx)).rejects.toThrow()
    const again = fake(ops, at(15, 51), failing)
    await expect(beat("other-logins").run(again.ctx)).rejects.toThrow()
    expect(again.sent.map((m) => m.to)).toEqual(["ops"])
  })
})

// gh's sign-in probe (#2526): a fake gh in a scratch folder first on PATH, run as the real run does, a hang stopped by its timeout.
describe("gh-auth", () => {
  const ID = "f167b6b9-f570-4f15-a4b4-eb15b8c4876f"
  const ME = userInfo().username
  const bin = mkdtempSync(join(tmpdir(), "gh-auth-bin-"))
  dirs.push(bin)
  const DAY_AGO = new Date(2026, 9, 18, 9, 0)
  // gh auth status's lines for a token that does not read, as measured, its store in brackets
  const failing = (store: string) =>
    `echo "github.com" >&2; echo "  X Failed to log in to github.com account ${ME} (${store})" >&2; echo "  - The token in ${store} is invalid." >&2; exit 1`
  const PASSING = `echo "  ✓ Logged in to github.com account ${ME} (keyring)"; exit 0`
  // gh auth status's lines when its read of GitHub fails, as measured: gh says the token is invalid for any failure, and its Error line names why
  const failingWith = (store: string, error: string) =>
    `echo "  X Failed to log in to github.com account ${ME} (${store})" >&2; echo "  - The token in ${store} is invalid." >&2; echo '  - Error: ${error}' >&2; exit 1`
  const HANGING = "exec sleep 30"
  // loginctl's sessions: the owner signed in at the desktop, or only the greeter on the seat
  const SEATED = { loginctl: JSON.stringify([{ seat: "seat0", user: ME }]) }
  const GREETER = {
    loginctl: JSON.stringify([
      { seat: "seat0", user: "gdm" },
      { seat: null, user: ME },
    ]),
  }

  const kernAt = (date: Date) =>
    `{ sec = ${Math.floor(date.getTime() / 1000)}, usec = 0 } Sat Nov 14 05:25:54 2026\n`

  // One beat run against a gh whose script is body, the machine up since boot; gh's calls are counted, as are its reads through env, a command in missing throws as Bun.spawn does for a binary not on PATH, and every other run answers by answers.
  const probe = async (
    ops: string,
    now: Date,
    body: string,
    answers: Answers = {},
    boot = DAY_AGO,
    missing: string[] = [],
    platform: NodeJS.Platform = "linux",
  ) => {
    writeFileSync(join(bin, "gh"), `#!/bin/sh\n${body}\n`)
    chmodSync(join(bin, "gh"), 0o755)
    const made = fake(ops, now, { ...ASKED, "kern.boottime": kernAt(boot), ...answers })
    const others = made.ctx.run
    let calls = 0
    made.ctx.run = async (argv, timeoutMs, stdin) => {
      if (missing.includes(argv[0]!)) throw new Error(`Executable not found in $PATH: "${argv[0]}"`)
      if (argv[0] !== "gh") return others(argv, timeoutMs, stdin)
      calls++
      const proc = Bun.spawn(argv, {
        env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
        stderr: "pipe",
        stdout: "pipe",
        timeout: timeoutMs,
      })
      const [out, err] = await Promise.all([
        new Response(proc.stdout).text(),
        new Response(proc.stderr).text(),
      ])
      return { code: await proc.exited, out: out + err }
    }
    // the hang alone is stopped at 300ms; any other gh keeps the real limit, since a loaded machine can take 300ms to start one and the probe would read it as a hang
    await ghAuth(body === HANGING ? 300 : GH_TIMEOUT_MS, platform)(made.ctx)
    // asks counts the reads of where gh keeps its login, which start gh through env
    return { ...made, asks: made.runs.filter((argv) => argv.includes("gh")).length, calls }
  }

  const waiter = (ops: string): string[] =>
    existsSync(join(ops, "outbox", "ops-stuck-alert.jsonl"))
      ? readFileSync(join(ops, "outbox", "ops-stuck-alert.jsonl"), "utf8")
          .trimEnd()
          .split("\n")
          .map((l) => JSON.parse(l).text)
      : []
  const result = (ops: string) =>
    JSON.parse(readFileSync(join(ops, "tick", "gh-auth.json"), "utf8"))
  const resolves = (runs: string[][]) => runs.filter((argv) => argv.includes("resolve"))

  test("runs each minute as a beat", () => {
    expect(beat("gh-auth").cron).toBe("* * * * *")
  })

  test("a failing gh, a hanging one, then a passing one raise one alert, then clear it", async () => {
    const ops = scratch()
    const failed = await probe(ops, at(10, 0), failing("/home/me/.config/gh/hosts.yml"))
    expect(waiter(ops)).toEqual([`gh cannot read GitHub: ${TOKEN_INVALID}`])
    expect(alertTitles(failed.inputs)).toEqual([`gh cannot read GitHub: ${TOKEN_INVALID}`])
    expect(result(ops)).toMatchObject({ by: OLD.ops, id: ID, ok: false, reason: TOKEN_INVALID })

    const hung = await probe(ops, at(10, 1), HANGING)
    expect(hung.calls).toBe(1)
    expect(waiter(ops)).toHaveLength(1)
    expect(hung.inputs).toEqual([])
    expect(result(ops)).toMatchObject({ id: ID, ok: false, reason: GH_HANGS })

    const passed = await probe(ops, at(10, 2), PASSING, SEATED)
    expect(waiter(ops)).toEqual([
      `gh cannot read GitHub: ${TOKEN_INVALID}`,
      "gh reads GitHub again",
    ])
    expect(resolves(passed.runs)).toHaveLength(1)
    expect(resolves(passed.runs)[0]).toContain(ID)
    expect(result(ops)).toEqual({ at: at(10, 2).toISOString(), ok: true })
  })

  test("probes hourly while gh reads, and each minute in the first 10 after boot", async () => {
    const ops = scratch()
    await probe(ops, at(10, 0), PASSING)
    expect((await probe(ops, at(10, 1), PASSING)).calls).toBe(0)
    expect((await probe(ops, at(11, 0), PASSING)).calls).toBe(1)
    expect((await probe(ops, at(11, 1), PASSING, {}, new Date(2026, 9, 19, 10, 55))).calls).toBe(1)
  })

  test("a failed probe that cannot post its alert posts it at the next one", async () => {
    const ops = scratch()
    const unposted = await probe(ops, at(10, 0), failing("keyring"), {
      "ask new": { code: 1, err: "down\n" },
    }).catch((error: Error) => error)
    expect(unposted).toBeInstanceOf(Error)
    expect(result(ops)).toMatchObject({ ok: false })
    const posted = await probe(ops, at(10, 1), failing("keyring"))
    expect(alertTitles(posted.inputs)).toHaveLength(1)
    expect(waiter(ops)).toHaveLength(1)
  })

  test("a keyring store with no desktop session names the desktop sign-in, else, or once the keyring reads open, the token", async () => {
    const seated = JSON.stringify([{ seat: "seat0", user: ME }])
    const greeter = JSON.stringify([
      { seat: "seat0", user: "gdm" },
      { seat: null, user: ME },
    ])
    const cases: [string, Answers, string][] = [
      ["default", { loginctl: greeter }, KEYRING_LOCKED],
      ["keyring", { loginctl: greeter }, KEYRING_LOCKED],
      ["default", { loginctl: seated }, TOKEN_INVALID],
      ["default", { busctl: "v b false\n", loginctl: greeter }, TOKEN_INVALID],
      ["/home/me/.config/gh/hosts.yml", { loginctl: greeter }, TOKEN_INVALID],
      ["default", { loginctl: { code: 99 }, who: `${ME} ttys001 Nov 17 09:00` }, KEYRING_LOCKED],
      ["default", { loginctl: { code: 99 }, who: `${ME} console Nov 17 09:00` }, TOKEN_INVALID],
      ["default", { loginctl: { code: 99 }, who: { code: 1 } }, TOKEN_INVALID],
    ]
    for (const [store, answers, reason] of cases) {
      const ops = scratch()
      await probe(ops, at(10, 0), failing(store), answers)
      expect([store, result(ops).reason]).toEqual([store, reason])
    }
  })

  // gh-auth keyring leak: each gh start against a locked keyring with no desktop leaks fds in the keyring daemon, so the beat waits for a desktop, a boot or 6 hours

  test("a locked keyring with no desktop starts no gh, and keeps gh-auth.json fresh with its alert", async () => {
    const ops = scratch()
    await probe(ops, at(10, 0), failing("default"), GREETER)
    expect(result(ops)).toMatchObject({ id: ID, ok: false, reason: KEYRING_LOCKED })
    const skipped = await probe(ops, at(10, 1), failing("default"), GREETER)
    expect(skipped.calls).toBe(0)
    expect(result(ops)).toMatchObject({
      at: at(10, 1).toISOString(),
      by: OLD.ops,
      id: ID,
      ok: false,
    })
    expect(result(ops).reason).toContain(KEYRING_LOCKED)
    expect(result(ops).reason).toContain("no desktop")
    expect(skipped.inputs).toEqual([])
    expect(waiter(ops)).toHaveLength(1)
    const hung = scratch()
    mkdirSync(join(hung, "tick"), { recursive: true })
    writeFileSync(
      join(hung, "tick", "gh-auth.json"),
      JSON.stringify({ at: at(10, 0).toISOString(), ok: false, reason: GH_HANGS }),
    )
    expect((await probe(hung, at(10, 1), HANGING, GREETER)).calls).toBe(0)
  })

  test("a locked keyring is probed at once when the desktop comes up", async () => {
    const ops = scratch()
    await probe(ops, at(10, 0), failing("default"), GREETER)
    expect((await probe(ops, at(10, 1), PASSING, SEATED)).calls).toBe(1)
    expect(result(ops)).toEqual({ at: at(10, 1).toISOString(), ok: true })
  })

  // the Locked value as busctl prints it, and its refusal when no keyring service runs
  test("a keyring that opens with no desktop is probed on the next beat, and one that stays locked or has no service is not", async () => {
    const ops = scratch()
    const locked = { ...GREETER, busctl: "v b true\n" }
    await probe(ops, at(10, 0), failing("default"), locked)
    const waited = await probe(ops, at(10, 1), PASSING, locked)
    expect(waited.calls).toBe(0)
    const none = await probe(ops, at(10, 2), PASSING, { ...GREETER, busctl: { code: 1 } })
    expect(none.calls).toBe(0)
    expect((await probe(ops, at(10, 3), PASSING, GREETER, DAY_AGO, ["busctl"])).calls).toBe(0)
    const opened = await probe(ops, at(10, 4), PASSING, { ...GREETER, busctl: "v b false\n" })
    expect(opened.calls).toBe(1)
    expect(result(ops)).toEqual({ at: at(10, 4).toISOString(), ok: true })
    // get-property starts the keyring service whatever the flag says, so the read is a call
    const read = waited.runs.find((argv) => argv[0] === "busctl")!
    expect(read).toContain("--auto-start=no")
    expect(read).toContain("call")
    expect(read.some((word) => word.startsWith("--address=unix:path=/run/user/"))).toBe(true)
  })

  test("with gh's login in its own file, a hang reads as a timeout the next beat tries again, and a wait on the keyring ends", async () => {
    const login = (tokenSource: string) => ({
      ...GREETER,
      "--json hosts": JSON.stringify({ hosts: { "github.com": [{ active: true, tokenSource }] } }),
      curl: { code: 0 },
    })
    const filed = login("/home/me/.config/gh/hosts.yml")
    const ops = scratch()
    const hung = await probe(ops, at(10, 0), HANGING, filed)
    expect(result(ops).reason).toBe(ghTimedOut(300))
    expect((await probe(ops, at(10, 1), PASSING, filed)).calls).toBe(1)
    expect(result(ops)).toEqual({ at: at(10, 1).toISOString(), ok: true })
    // no session bus, so the read starts no keyring service, and a proxy that refuses at once, since gh's own network read is what may hang
    const read = hung.runs.find((argv) => argv.includes("--json"))!
    expect(read).toContain("DBUS_SESSION_BUS_ADDRESS=disabled:")
    expect(read).toContain("HTTPS_PROXY=http://127.0.0.1:9")
    const moved = scratch()
    await probe(moved, at(10, 0), HANGING, login("default"))
    expect(result(moved).reason).toBe(GH_HANGS)
    expect((await probe(moved, at(10, 1), PASSING, login("default"))).calls).toBe(0)
    expect((await probe(moved, at(10, 2), PASSING, filed)).calls).toBe(1)
  })

  test("on a Mac a wait starts no gh at all, and a hang names the keyring as before", async () => {
    const ops = scratch()
    const mac = { ...GREETER, curl: { code: 0 } }
    const hung = await probe(ops, at(10, 0), HANGING, mac, DAY_AGO, ["busctl"], "darwin")
    expect(result(ops).reason).toBe(GH_HANGS)
    const waited = await probe(ops, at(10, 1), PASSING, mac, DAY_AGO, ["busctl"], "darwin")
    expect([hung.asks, waited.calls, waited.asks]).toEqual([0, 0, 0])
  })

  // gh auth status checks every account unless --active is given, and exits 1 for a second one whose token a locked keyring keeps
  test("a second account in the locked keyring neither fails the probe nor has it run each minute", async () => {
    const ops = scratch()
    const body = `case "$*" in *--active*) ${PASSING} ;; *) ${failing("default")} ;; esac`
    const filed = {
      ...GREETER,
      "--json hosts": JSON.stringify({
        hosts: {
          "github.com": [
            { active: true, tokenSource: "/home/me/.config/gh/hosts.yml" },
            { active: false, tokenSource: "default" },
          ],
        },
      }),
    }
    const calls: number[] = []
    for (const minute of [0, 1, 2])
      calls.push((await probe(ops, at(10, minute), body, filed)).calls)
    expect(calls).toEqual([1, 0, 0])
    expect(result(ops)).toEqual({ at: at(10, 0).toISOString(), ok: true })
  })

  test("with no desktop, a locked keyring is probed again 6 hours after its last probe", async () => {
    const ops = scratch()
    await probe(ops, at(10, 0), failing("default"), GREETER)
    await probe(ops, at(10, 1), failing("default"), GREETER)
    expect((await probe(ops, at(15, 59), failing("default"), GREETER)).calls).toBe(0)
    expect((await probe(ops, at(16, 0), failing("default"), GREETER)).calls).toBe(1)
  })

  test("a locked keyring is probed on the first beat after a boot", async () => {
    const ops = scratch()
    await probe(ops, at(10, 0), failing("default"), GREETER)
    const boot = new Date(2026, 9, 19, 10, 30)
    expect((await probe(ops, at(10, 31), failing("default"), GREETER, boot)).calls).toBe(1)
  })

  test("a gh that keeps its token outside the keyring is probed every beat while it fails", async () => {
    const ops = scratch()
    const calls: number[] = []
    for (const minute of [0, 1, 2])
      calls.push(
        (await probe(ops, at(10, minute), failing("/home/me/.config/gh/hosts.yml"), GREETER)).calls,
      )
    expect(calls).toEqual([1, 1, 1])
    expect(result(ops).reason).toBe(TOKEN_INVALID)
  })

  test("a gh that cannot reach GitHub names the network, desktop or none, and a refused token still names the token (#3344)", async () => {
    const seated = JSON.stringify([{ seat: "seat0", user: ME }])
    const cases: [string, string, Answers, string][] = [
      [
        "keyring",
        `Get "https://api.github.com/": proxyconnect tcp: dial tcp 127.0.0.1:9: connect: connection refused`,
        {},
        GH_OFFLINE,
      ],
      [
        "keyring",
        `Get "https://api.github.com/": dial tcp: lookup api.github.com: no such host`,
        { loginctl: seated },
        GH_OFFLINE,
      ],
      [
        "GH_TOKEN",
        `non-200 OK status code: 401 Unauthorized body: "Bad credentials"`,
        {},
        TOKEN_INVALID,
      ],
    ]
    for (const [store, error, answers, reason] of cases) {
      const ops = scratch()
      await probe(ops, at(10, 0), failingWith(store, error), answers)
      expect([error, result(ops).reason]).toEqual([error, reason])
    }
  })

  // the network check stays off the REST API, whose 60 token-free calls an hour every other token-free read on the machine shares (#3777)
  test("a gh that hangs for 30 beats with the desktop up names no api.github.com in any argv", async () => {
    const ops = scratch()
    const named: string[][] = []
    for (let beat = 0; beat < 30; beat++) {
      const made = fake(ops, new Date(at(10, 0).getTime() + beat * 60_000), {
        ...ASKED,
        "kern.boottime": kernAt(DAY_AGO),
        ...SEATED,
        curl: { code: 0 },
      })
      const others = made.ctx.run
      made.ctx.run = async (argv, timeoutMs, stdin) => {
        if (argv[0] !== "gh") return others(argv, timeoutMs, stdin)
        await Bun.sleep((timeoutMs ?? 0) + 5)
        return { code: 1, out: "" }
      }
      await ghAuth(20)(made.ctx)
      named.push(
        ...made.runs.filter((argv) => argv.some((word) => word.includes("api.github.com"))),
      )
    }
    expect(result(ops).reason).toBe(GH_HANGS)
    expect(named).toEqual([])
  })

  test("a gh that hangs names the network when GitHub gives no answer, and the keyring when it answers or no curl runs (#3349)", async () => {
    // curl's exits as measured: a proxy that never replies, a refused one, and one that reads; then 127, a shell's exit for a command it cannot find
    const cases: [string, Answers, string][] = [
      [
        "no answer",
        { curl: { code: 28, err: "curl: (28) Connection timed out after 5058 milliseconds\n" } },
        GH_OFFLINE,
      ],
      [
        "refused",
        { curl: { code: 7, err: "curl: (7) Failed to connect to 127.0.0.1 port 9\n" } },
        GH_OFFLINE,
      ],
      ["answers", { curl: { code: 0 } }, GH_HANGS],
      ["exit 127", { curl: { code: 127, err: "sh: curl: command not found\n" } }, GH_HANGS],
    ]
    for (const [label, answers, reason] of cases) {
      const ops = scratch()
      const hung = await probe(ops, at(10, 0), HANGING, answers)
      expect([label, result(ops).reason]).toEqual([label, reason])
      expect(hung.runs.filter((argv) => argv[0] === "curl")).toHaveLength(1)
    }
    // no curl on PATH: ctx.run spawns with no shell, so the spawn throws (measured) rather than exit 127
    const bare = scratch()
    await probe(bare, at(10, 0), HANGING, {}, DAY_AGO, ["curl"])
    expect(result(bare).reason).toBe(GH_HANGS)
  })

  // gh before 2.104.0 prints no Error line, so its text reads the same for a dropped network and a refused token
  test("a gh that fails with no Error line names the network when GitHub gives no answer, before the token or the keyring (#4676)", async () => {
    const cases: [string, string, Answers, string][] = [
      ["token, refused", "keyring", { ...SEATED, curl: { code: 7 } }, GH_OFFLINE],
      ["keyring, no answer", "default", { ...GREETER, curl: { code: 28 } }, GH_OFFLINE],
      ["token, answers", "keyring", { ...SEATED, curl: { code: 0 } }, TOKEN_INVALID],
      ["keyring, answers", "default", { ...GREETER, curl: { code: 0 } }, KEYRING_LOCKED],
      ["token, exit 126", "keyring", { ...SEATED, curl: { code: 126 } }, TOKEN_INVALID],
      ["token, exit 127", "keyring", { ...SEATED, curl: { code: 127 } }, TOKEN_INVALID],
    ]
    for (const [label, store, answers, reason] of cases) {
      const ops = scratch()
      const failed = await probe(ops, at(10, 0), failing(store), answers)
      expect([label, result(ops).reason]).toEqual([label, reason])
      expect(failed.runs.filter((argv) => argv[0] === "curl")).toHaveLength(1)
    }
    const bare = scratch()
    await probe(bare, at(10, 0), failing("keyring"), SEATED, DAY_AGO, ["curl"])
    expect(result(bare).reason).toBe(TOKEN_INVALID)
  })

  const OFFLINE = { ...SEATED, curl: { code: 7 } }
  const ONLINE = { ...SEATED, curl: { code: 0 } }
  const after = (ms: number) => new Date(at(10, 0).getTime() + ms)

  test("an offline machine reads as down at once, and posts its one alert only once the wait is over (#4676)", async () => {
    const ops = scratch()
    const first = await probe(ops, at(10, 0), failing("keyring"), OFFLINE)
    expect(result(ops)).toMatchObject({ ok: false, reason: GH_OFFLINE })
    expect(waiter(ops)).toEqual([`gh cannot read GitHub: ${GH_OFFLINE}`])
    const before = await probe(ops, after(GH_OFFLINE_WAIT_MS - 60_000), failing("keyring"), OFFLINE)
    expect([first.inputs, before.inputs]).toEqual([[], []])
    const over = await probe(ops, after(GH_OFFLINE_WAIT_MS), failing("keyring"), OFFLINE)
    expect(alertTitles(over.inputs)).toEqual([`gh cannot read GitHub: ${GH_OFFLINE}`])
    const later = await probe(ops, after(GH_OFFLINE_WAIT_MS + 60_000), failing("keyring"), OFFLINE)
    expect(later.inputs).toEqual([])
    const back = await probe(ops, after(GH_OFFLINE_WAIT_MS + 120_000), PASSING, ONLINE)
    expect(resolves(back.runs)).toHaveLength(1)
  })

  test("a network back inside the wait posts no alert, and the next drop starts a wait of its own (#4676)", async () => {
    const ops = scratch()
    await probe(ops, at(10, 0), failing("keyring"), OFFLINE)
    const back = await probe(ops, after(60_000), PASSING, ONLINE)
    expect(resolves(back.runs)).toEqual([])
    expect(result(ops)).toEqual({ at: after(60_000).toISOString(), ok: true })
    // the drop is met on an hourly probe
    const hour = 60 * 60_000
    const again = await probe(ops, after(60_000 + hour), failing("keyring"), OFFLINE)
    expect(again.inputs).toEqual([])
  })

  test("a token refused while the wait runs alerts at once, and a drop after it waits from its own start (#4676)", async () => {
    const ops = scratch()
    await probe(ops, at(10, 0), failing("keyring"), OFFLINE)
    const refused = await probe(ops, after(60_000), failing("keyring"), {
      ...ONLINE,
      "ask new": { code: 1, err: "down\n" },
    }).catch((error: Error) => error)
    expect(refused).toBeInstanceOf(Error)
    const dropped = await probe(ops, after(GH_OFFLINE_WAIT_MS), failing("keyring"), OFFLINE)
    expect(dropped.inputs).toEqual([])
    const token = await probe(ops, after(GH_OFFLINE_WAIT_MS + 60_000), failing("keyring"), ONLINE)
    expect(alertTitles(token.inputs)).toEqual([`gh cannot read GitHub: ${TOKEN_INVALID}`])
  })

  test("a machine that slept while offline waits from its wake (#4676)", async () => {
    const ops = scratch()
    await probe(ops, at(10, 0), failing("keyring"), OFFLINE)
    const wake = after(5 * GH_OFFLINE_WAIT_MS)
    const past = (ms: number) => new Date(wake.getTime() + ms)
    const woken = await probe(ops, past(60_000), failing("keyring"), OFFLINE, wake)
    expect(woken.inputs).toEqual([])
    const over = await probe(ops, past(GH_OFFLINE_WAIT_MS), failing("keyring"), OFFLINE, wake)
    expect(alertTitles(over.inputs)).toHaveLength(1)
  })

  test("an offline machine with a locked keyring and no desktop starts gh once, then again once GitHub answers (#4676)", async () => {
    const locked = { ...GREETER, curl: { code: 7 } }
    const dial = `Get "https://api.github.com/": dial tcp: lookup api.github.com: no such host`
    for (const body of [failing("default"), failingWith("default", dial), HANGING]) {
      const ops = scratch()
      const calls: number[] = []
      for (const minute of [0, 1, 2])
        calls.push((await probe(ops, at(10, minute), body, locked)).calls)
      expect([body, calls]).toEqual([body, [1, 0, 0]])
      expect(result(ops)).toMatchObject({
        at: at(10, 2).toISOString(),
        probed: at(10, 0).toISOString(),
        reason: GH_OFFLINE,
      })
      const over = await probe(ops, after(GH_OFFLINE_WAIT_MS), body, locked)
      expect([over.calls, alertTitles(over.inputs)]).toEqual([
        0,
        [`gh cannot read GitHub: ${GH_OFFLINE}`],
      ])
      const back = await probe(ops, after(GH_OFFLINE_WAIT_MS + 60_000), failing("default"), {
        ...GREETER,
        curl: { code: 0 },
      })
      expect([back.calls, result(ops).reason]).toEqual([1, KEYRING_LOCKED])
    }
  })

  // gh reads api.github.com and the HEAD github.com, so the HEAD can fail alone, as with a curl that trusts no certificate (exit 60)
  test("a HEAD that keeps failing holds back no gh that can read its login (#4676)", async () => {
    const open = { ...GREETER, busctl: "v b false\n" }
    for (const answers of [SEATED, open]) {
      const ops = scratch()
      const curl = { code: 60 }
      await probe(ops, at(10, 0), failing("keyring"), { ...answers, curl })
      expect(result(ops).reason).toBe(GH_OFFLINE)
      expect((await probe(ops, at(10, 1), PASSING, { ...answers, curl })).calls).toBe(1)
      expect(result(ops)).toEqual({ at: at(10, 1).toISOString(), ok: true })
    }
  })
})

// #3787: a long clean reads folders synchronously, which in this process stops every other beat and the heartbeat
describe("a beat that runs as a child", () => {
  const clean = (run: Beat["run"] = async () => {}): Beat => ({
    child: true,
    cron: "0 3 * * *",
    name: "nightly-clean",
    run,
    to: "ops",
  })
  const other: Beat = {
    cron: "0 3 * * *",
    name: "tick",
    run: async (ctx) => void (await ctx.send("builder", "usage line")),
    to: "builder",
  }

  test("a child that blocks holds up neither a tick beat nor the heartbeat", async () => {
    expect(beat("nightly-clean").child).toBe(true)
    const dir = scratch()
    const script = join(dir, "blocks.ts")
    writeFileSync(script, 'Bun.sleepSync(1500)\nconsole.log("ops-tick: nightly-clean ran")\n')
    const { ctx, sent } = fake(dir, at(3, 0))
    const argvs: string[][] = []
    ctx.run = (argv, timeoutMs) => {
      argvs.push(argv.slice(1))
      return realRun([argv[0]!, script], timeoutMs)
    }
    const state = runner()
    const [child, tick] = cycle(ctx, state, [clean(), other])
    let ended = false
    void child!.then(() => (ended = true))
    await tick
    await heartbeat(join(dir, "beat.json"), at(3, 0), at(3, 0), resultOf(state))
    await Bun.sleep(100)
    expect({ ended, sent: sent.map((s) => s.text) }).toEqual({ ended: false, sent: ["usage line"] })
    expect(existsSync(join(dir, "beat.json"))).toBe(true)
    await child
    expect(argvs).toEqual([
      [expect.stringMatching(/ops-tick\/cli\.ts$/), "--once", "nightly-clean", "--relay"],
    ])
    expect(resultOf(state)).toBe("ok")
  })

  test("another beat's lines and result read the same with the child beside it", async () => {
    const with_ = async (beats: Beat[]) => {
      const { ctx, sent } = fake(scratch(), at(3, 0))
      const state = runner()
      await Promise.all(cycle(ctx, state, beats))
      return { result: resultOf(state), sent }
    }
    expect(await with_([clean(), other])).toEqual(await with_([other]))
  })

  test("--once --relay prints the beat's lines and its reason, a throw's too", async () => {
    const { ctx, sent } = fake(scratch(), at(3, 0))
    const failing = clean(async (own) => {
      await own.send("ops", "nightly line")
      throw new Error("ENOSPC: no space left\non device")
    })
    expect(await once(failing, ctx, true)).toEqual({
      code: 1,
      said: [
        `${CHILD_LINES}[{"text":"nightly line","to":"ops"}]`,
        "ops-tick: nightly-clean ENOSPC: no space left on device",
      ],
    })
    expect(sent).toEqual([])
  })

  test("the child's lines go out from here, one that fails again at the beat's next run", async () => {
    const out = `${CHILD_LINES}[{"text":"nightly line","to":"ops"}]\nops-tick: nightly-clean ENOSPC\nBun v1\n`
    const state = runner()
    const first = fake(scratch(), at(3, 0), {}, ["nightly line"])
    first.ctx.run = async () => ({ code: 1, out })
    await Promise.all(cycle(first.ctx, state, [clean()]))
    expect(resultOf(state)).toBe("nightly-clean: ENOSPC")
    const next = fake(scratch(), new Date(2026, 9, 20, 3, 0, 10))
    next.ctx.run = async () => ({ code: 137, out: "" })
    await Promise.all(cycle(next.ctx, state, [clean()]))
    expect(next.sent).toEqual([{ text: "nightly line", to: "ops" }])
    expect(resultOf(state)).toBe(
      "nightly-clean: the child exited 137 with no reason, as one stopped at its 6 hour limit does",
    )
  })
})
