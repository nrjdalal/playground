import { afterAll, describe, expect, test } from "bun:test"
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import {
  inboxHold,
  LIFT_GAP,
  LIFT_HOLD,
  LOAD_CAP,
  readHolds,
  readOpenPrs,
  runSweep,
  SWITCH_HOURS,
  SWITCHES,
} from "../../../../../packages/scripts/src/playground/sweep"

const root = mkdtempSync(join(tmpdir(), "dispatcher-sweep-"))
afterAll(() => rmSync(root, { force: true, recursive: true }))

const NOW = new Date("2026-10-23T12:00:00Z")

// A data folder holding alerts, an empty queue and a roster, as the ops jobs leave them.
const folder = (agents: unknown[] = []) => {
  const dir = mkdtempSync(join(root, "data-"))
  mkdirSync(join(dir, "ops"), { recursive: true })
  writeFileSync(join(dir, "ops", "alerts-pending.json"), JSON.stringify({ alerts: [] }))
  writeFileSync(join(dir, "merge-queue.json"), JSON.stringify({ queue: [] }))
  writeFileSync(join(dir, "roster.json"), JSON.stringify({ agents }))
  return dir
}
const sweep = (dir: string, now = NOW, load5 = 4) => runSweep("builder", dir, now, load5)

describe("playground sweep", () => {
  test("a sweep with nothing new prints quiet, the first one included", async () => {
    const dir = folder()
    expect(await sweep(dir)).toEqual(["quiet"])
    expect(await sweep(dir)).toEqual(["quiet"])
  })

  test("a passed ETA of the lead's own row prints once, and another lead's row never", async () => {
    const dir = folder([
      {
        eta: "2026-10-23T11:30:00Z",
        kind: "worker",
        name: "k3m9px-worker",
        pr: "https://github.com/acme/archive/pull/9",
        status: "working",
      },
      { eta: "2026-10-23T13:00:00Z", kind: "worker", name: "b7k2mq-worker", status: "working" },
      { eta: "2026-10-23T11:00:00Z", kind: "runner", name: "p4n8vt-runner", status: "working" },
      {
        eta: "2026-10-23T11:00:00Z",
        kind: "worker",
        lead: "ops",
        name: "w33hrq-worker",
        status: "working",
      },
      { eta: "2026-10-23T11:00:00Z", kind: "worker", name: "x2rvtb-worker", status: "ended" },
    ])
    expect(await sweep(dir)).toEqual([
      "eta passed: k3m9px-worker 2026-10-23T11:30:00Z (https://github.com/acme/archive/pull/9)",
    ])
    expect(await sweep(dir)).toEqual(["quiet"])
    expect(await sweep(dir, new Date("2026-10-23T13:05:00Z"))).toEqual([
      "eta passed: b7k2mq-worker 2026-10-23T13:00:00Z",
    ])
  })

  test.each([
    ["a live manager its reportsTo names", "ops", "working", "ops"],
    ["the builder once the manager its reportsTo names is not live", "ops", "ended", "builder"],
    ["the builder with no reportsTo", undefined, "working", "builder"],
  ])("a worker's row goes to %s", async (_, reportsTo, status, lead) => {
    const eta = "2026-10-23T11:00:00Z"
    const dir = folder([
      { kind: "ops", name: "ops", status },
      { eta, kind: "worker", name: "k3m9px-worker", reportsTo, status: "working" },
    ])
    for (const each of ["builder", "ops"])
      expect(await runSweep(each, dir, NOW, 4)).toEqual(
        each === lead ? [`eta passed: k3m9px-worker ${eta}`] : ["quiet"],
      )
  })

  test("a worker whose reportsTo names the Planner, which runs no sweep, stays the builder's", async () => {
    const eta = "2026-10-23T11:00:00Z"
    const dir = folder([
      { kind: "planner", name: "planner", status: "working" },
      { eta, kind: "worker", name: "k3m9px-worker", reportsTo: "planner", status: "working" },
    ])
    expect(await sweep(dir)).toEqual([`eta passed: k3m9px-worker ${eta}`])
  })

  test("a worker with no reportsTo is never owned by a live row with no name", async () => {
    const eta = "2026-10-23T11:00:00Z"
    const dir = folder([
      { status: "working" },
      { eta, kind: "worker", name: "k3m9px-worker", status: "working" },
    ])
    expect(await sweep(dir)).toEqual([`eta passed: k3m9px-worker ${eta}`])
  })

  test("a probe's passed ETA goes to the ops lead, who takes every probe as its own", async () => {
    const dir = folder([
      {
        eta: "2026-10-23T11:00:00Z",
        kind: "probe",
        name: "m4kq7z-probe",
        status: "working",
        task: "a throwaway test",
      },
    ])
    expect(await sweep(dir)).toEqual(["quiet"])
    expect(await runSweep("ops", dir, NOW, 4)).toEqual([
      "eta passed: m4kq7z-probe 2026-10-23T11:00:00Z (a throwaway test)",
    ])
  })

  test("a name that holds no lead's seat is refused before any file is written", async () => {
    const dir = folder()
    await expect(runSweep("../roster", dir, NOW, 4)).rejects.toThrow(
      "playground sweep takes a lead's name (builder or ops), not ../roster",
    )
    expect(existsSync(join(dir, "sweep"))).toBe(false)
  })

  test("a new alert, a queue change, load5 crossing 15 and the single-slot flag each print once", async () => {
    const dir = folder()
    await sweep(dir)
    writeFileSync(
      join(dir, "ops", "alerts-pending.json"),
      JSON.stringify({
        alerts: [
          {
            kind: "pr-stalled",
            line: "no activity for 50m",
            name: "acme/archive#9",
            since: "2026-10-23T11:00:00Z",
          },
        ],
      }),
    )
    writeFileSync(
      join(dir, "merge-queue.json"),
      JSON.stringify({ queue: [{ pr: 9, readyAt: "2026-10-23T11:00:00Z" }, { pr: 10 }] }),
    )
    writeFileSync(join(dir, "ops", "run-slot.single"), "")
    expect(await sweep(dir, NOW, 28.04)).toEqual([
      "alert: pr-stalled acme/archive#9: no activity for 50m",
      "queue: #9 ready, #10",
      "load5 28.0, at or above 15",
      "single slot: on, held by load until load5 holds under 22 for 5 min (load5 28.0)",
    ])
    expect(await sweep(dir, NOW, 20)).toEqual(["quiet"])
    expect(await sweep(dir, NOW, 9)).toEqual(["load5 9.0, back under 15"])
  })

  // issue 1737: single stood by timer at load5 5.6, so the line says whether the load holds it or it has lifted under the cap
  test("the single-slot line says whether load holds it or it has lifted under the cap", async () => {
    const dir = folder()
    writeFileSync(join(dir, "ops", "run-slot.single"), "")
    writeFileSync(join(dir, "ops", "run-slot.load5-cap"), "14\n")
    const under = (seconds: number) =>
      writeFileSync(
        join(dir, "ops", "run-slot.under"),
        `${NOW.getTime() / 1000 - seconds} ${NOW.getTime() / 1000 - 10}\n`,
      )
    under(60)
    expect(await sweep(dir, NOW, 5.6)).toEqual([
      "single slot: on, held by load until load5 holds under 14 for 5 min (load5 5.6)",
    ])
    under(301)
    expect(await sweep(dir, NOW, 5.6)).toEqual([
      "single slot: on, lifted under the cap: load5 5.6 has held under 14 for 5 min",
    ])
    expect(await sweep(dir, NOW, 14.2)).toEqual([
      "single slot: on, held by load until load5 holds under 14 for 5 min (load5 14.2)",
    ])
  })

  // a reviewer: a mark whose last reading is old may hide a crossing no run read, so it holds as run-slot.sh's lifted does
  test("a mark whose last reading under the cap is over 90 s old reads held", async () => {
    const dir = folder()
    writeFileSync(join(dir, "ops", "run-slot.single"), "")
    const at = NOW.getTime() / 1000
    writeFileSync(join(dir, "ops", "run-slot.under"), `${at - 3600} ${at - 91}\n`)
    expect(await sweep(dir, NOW, 5.6)).toEqual([
      "single slot: on, held by load until load5 holds under 22 for 5 min (load5 5.6)",
    ])
  })

  test("its hold, gap and cap are run-slot.sh's", async () => {
    const script = await Bun.file(
      join(import.meta.dir, "../../../../../scripts/ops/run-slot.sh"),
    ).text()
    expect(script).toContain(`\nLIFT_HOLD=${LIFT_HOLD}\n`)
    expect(script).toContain(`\nLIFT_GAP=${LIFT_GAP}\n`)
    expect(script).toContain(
      `[ -n "$cap" ] || cap=${LOAD_CAP}; [ "$cap" -le ${LOAD_CAP} ] || cap=${LOAD_CAP}`,
    )
  })

  test("an alert whose since moves every cycle prints once, and again only after it clears", async () => {
    const dir = folder()
    const alerts = join(dir, "ops", "alerts-pending.json")
    const capped = (since: string) =>
      writeFileSync(
        alerts,
        JSON.stringify({
          alerts: [{ kind: "capped", line: "week at 100%", name: "a@b.c", since }],
        }),
      )
    await sweep(dir)
    capped("2026-10-23T12:00:00Z")
    expect(await sweep(dir)).toEqual(["alert: capped a@b.c: week at 100%"])
    capped("2026-10-23T12:02:00Z")
    expect(await sweep(dir)).toEqual(["quiet"])
    writeFileSync(alerts, JSON.stringify({ alerts: [] }))
    expect(await sweep(dir)).toEqual(["quiet"])
    capped("2026-10-23T12:30:00Z")
    expect(await sweep(dir)).toEqual(["alert: capped a@b.c: week at 100%"])
  })

  // a hand-set runner-host/slot-off kept the runner box idle for two days
  test("each switch on goes to the ops lead once an hour with its age and reason, and an expired one never", async () => {
    const dir = folder()
    const ops = join(dir, "ops")
    mkdirSync(join(ops, "runner-host"))
    writeFileSync(
      join(ops, "runner-host", "slot-off"),
      "ops 2026-10-23T10:30:00Z 2026-10-23T14:30:00Z box queue 17 deep\n",
    )
    writeFileSync(join(ops, "run-slot.3-off"), "")
    const at = (NOW.getTime() - 20 * 60_000) / 1000
    utimesSync(join(ops, "run-slot.3-off"), at, at)
    writeFileSync(
      join(ops, "run-slot.clone-off"),
      "dispatcher 2026-10-23T06:00:00Z 2026-10-23T10:00:00Z gone by now\n",
    )
    const boy = (now: Date) => runSweep("ops", dir, now, 4)
    const listed = [
      "switch on: run-slot.3-off for 0h20m, until 2026-10-23T15:40:00Z, no reason, set by hand",
      "switch on: runner-host/slot-off for 1h30m, until 2026-10-23T14:30:00Z, by ops: box queue 17 deep",
    ]
    expect(await boy(NOW)).toEqual(listed)
    expect(await boy(new Date("2026-10-23T12:45:00Z"))).toEqual(["quiet"])
    expect(await boy(new Date("2026-10-23T13:00:00Z"))).toEqual([
      "switch on: run-slot.3-off for 1h20m, until 2026-10-23T15:40:00Z, no reason, set by hand",
      "switch on: runner-host/slot-off for 2h30m, until 2026-10-23T14:30:00Z, by ops: box queue 17 deep",
    ])
    expect(await sweep(dir)).toEqual(["quiet"])
  })

  test("focus goes to the ops lead while it stands, by its session and reason", async () => {
    const dir = folder()
    writeFileSync(
      join(dir, "ops", "run-slot.focus"),
      "worker-f 2026-10-23T12:00:00Z 2026-10-23T14:00:00Z a timed demo\n",
    )
    expect(await runSweep("ops", dir, NOW, 4)).toEqual([
      "switch on: run-slot.focus for 0h0m, until 2026-10-23T14:00:00Z, by worker-f: a timed demo",
    ])
  })

  test("the switches and their default hours are run-slot.sh's", async () => {
    const script = readFileSync(
      join(import.meta.dir, "../../../../../scripts/ops/run-slot.sh"),
      "utf8",
    )
    expect(script.match(/^SWITCHES="(.*)"$/m)?.[1]?.split(" ")).toEqual(SWITCHES)
    expect(script).toContain(` -lt ${SWITCH_HOURS * 3600} ]`)
    expect(script).toContain(` span=${SWITCH_HOURS}h\n`)
  })

  // a parked row kept its ETA after its wait ended, and nothing told its lead
  describe("a parked row", () => {
    const parked = (more: Record<string, unknown>) => ({
      kind: "worker",
      name: "q7r2tn-worker",
      status: "parked",
      task: "#42 per its brief",
      ...more,
    })
    // a hold reader that answers from a table and records each hold it was asked for
    const holds = (states: Record<string, "closed" | "open" | null>) => {
      const asked: string[] = []
      const read = async (wanted: string[]) => {
        asked.push(...wanted)
        return { states: Object.fromEntries(wanted.map((hold) => [hold, states[hold] ?? null])) }
      }
      return { asked, read }
    }

    test("whose ETA has passed prints once a value, and again on a new passed ETA", async () => {
      const dir = folder([parked({ eta: "2026-10-23T11:30:00Z", hold: "d-215" })])
      const reader = holds({})
      expect(await runSweep("builder", dir, NOW, 4, reader.read)).toEqual([
        "parked past eta: q7r2tn-worker 2026-10-23T11:30:00Z (#42 per its brief)",
      ])
      expect(await runSweep("builder", dir, NOW, 4, reader.read)).toEqual(["quiet"])
      writeFileSync(
        join(dir, "roster.json"),
        JSON.stringify({ agents: [parked({ eta: "2026-10-23T11:45:00Z", hold: "d-215" })] }),
      )
      expect(await runSweep("builder", dir, NOW, 4, reader.read)).toEqual([
        "parked past eta: q7r2tn-worker 2026-10-23T11:45:00Z (#42 per its brief)",
      ])
      expect(reader.asked).toEqual([])
    })

    test("whose hold has closed prints once, and its hold is not read again", async () => {
      const dir = folder([parked({ eta: "2026-10-23T13:00:00Z", hold: "#12" })])
      const reader = holds({ "#12": "closed" })
      expect(await runSweep("builder", dir, NOW, 4, reader.read)).toEqual([
        "parked on closed hold: q7r2tn-worker #12 (#42 per its brief)",
      ])
      expect(await runSweep("builder", dir, NOW, 4, reader.read)).toEqual(["quiet"])
      expect(reader.asked).toEqual(["#12"])
    })

    test("whose hold cannot be read prints one line naming it, once", async () => {
      const dir = folder([parked({ hold: "#i5" })])
      const reader = holds({ "#i5": null })
      expect(await runSweep("builder", dir, NOW, 4, reader.read)).toEqual([
        "parked hold unreadable: q7r2tn-worker #i5 (#42 per its brief)",
      ])
      expect(await runSweep("builder", dir, NOW, 4, reader.read)).toEqual(["quiet"])
    })

    test("whose hold is open, with a future ETA or none, prints nothing", async () => {
      const dir = folder([
        parked({ eta: "2026-10-23T13:00:00Z", hold: "#12" }),
        parked({ hold: "#i5", name: "h3w8pd-worker" }),
        parked({ name: "f6c1zs-worker" }),
      ])
      expect(
        await runSweep("builder", dir, NOW, 4, holds({ "#12": "open", "#i5": "open" }).read),
      ).toEqual(["quiet"])
    })

    test("that ended, or is another lead's, prints nothing", async () => {
      const dir = folder([
        parked({ eta: "2026-10-23T11:00:00Z", hold: "#12", status: "ended" }),
        parked({ eta: "2026-10-23T11:00:00Z", hold: "#12", lead: "ops", name: "h3w8pd-worker" }),
      ])
      const reader = holds({ "#12": "closed" })
      expect(await runSweep("builder", dir, NOW, 4, reader.read)).toEqual(["quiet"])
      expect(reader.asked).toEqual([])
    })

    // a bare #<n> hold is read in the repo the row works in, else the factory's
    test.each([
      ["pr", { pr: "https://github.com/acme-labs/acme-app/pull/9" }],
      ["repo", { repo: "acme-labs/acme-app" }],
    ])("whose bare hold is on a row whose %s names another repo is read there", async (_, row) => {
      const dir = folder([parked({ eta: "2026-10-23T13:00:00Z", hold: "#12", ...row })])
      const reader = holds({ "acme-labs/acme-app#12": "open" })
      expect(await runSweep("builder", dir, NOW, 4, reader.read)).toEqual(["quiet"])
      expect(reader.asked).toEqual(["acme-labs/acme-app#12"])
    })

    test("whose Inbox hold is on a row with another repo's PR is asked for as written", async () => {
      const pr = "https://github.com/acme-labs/acme-app/pull/9"
      const dir = folder([parked({ eta: "2026-10-23T13:00:00Z", hold: "#i5", pr })])
      const reader = holds({ "#i5": "open" })
      expect(await runSweep("builder", dir, NOW, 4, reader.read)).toEqual(["quiet"])
      expect(reader.asked).toEqual(["#i5"])
    })

    // a hold on another repo's issue or PR names its repo, so a number closed here does not close it (#3406)
    test("whose hold names another repo is read in that repo, open there prints no line", async () => {
      const dir = folder([parked({ eta: "2026-10-23T13:00:00Z", hold: "acme-labs/acme-app#12" })])
      const asked: string[] = []
      const read = async (wanted: string[]) => {
        asked.push(...wanted)
        const state = (hold: string) =>
          hold.startsWith("acme-labs/acme-app#") ? ("open" as const) : ("closed" as const)
        return { states: Object.fromEntries(wanted.map((hold) => [hold, state(hold)])) }
      }
      expect(await runSweep("builder", dir, NOW, 4, read)).toEqual(["quiet"])
      expect(asked).toEqual(["acme-labs/acme-app#12"])
    })

    // a hold naming a repo is read in that repo even when the row's own PR is in another
    test("whose hold names a repo reads it over the row's own PR's repo", async () => {
      const dir = folder([
        parked({ hold: "acme-labs/acme-app#12", pr: "https://github.com/other/repo/pull/3" }),
      ])
      const reader = holds({ "acme-labs/acme-app#12": "closed" })
      expect(await runSweep("builder", dir, NOW, 4, reader.read)).toEqual([
        "parked on closed hold: q7r2tn-worker acme-labs/acme-app#12 (https://github.com/other/repo/pull/3)",
      ])
      expect(reader.asked).toEqual(["acme-labs/acme-app#12"])
    })
  })

  // issue 2030: a worker's merge-tree check reads the queue, so the Builder's sweep says when it is missing or out of step with the open PRs
  describe("the merge queue against the owner's open PRs", () => {
    // the owner's open PRs into canary, beside any other open PR (another base or author) in `others`
    const open =
      (...prs: number[]) =>
      async () => ({ all: prs, mine: prs })
    const openBeside = (mine: number[], others: number[]) => async () => ({
      all: [...mine, ...others],
      mine,
    })
    const queued = (dir: string, queue: number[], parked: number[] = []) =>
      writeFileSync(
        join(dir, "merge-queue.json"),
        JSON.stringify({
          parked: parked.map((pr) => ({ pr })),
          queue: queue.map((pr) => ({ pr })),
        }),
      )
    // runSweep's open-PR reader, typed here so a sweep without one fails on its lines rather than its types
    const withOpen: (
      lead: string,
      dir: string,
      now: Date,
      load5: number,
      hold: undefined,
      open: () => Promise<{ all: number[]; mine: number[] } | null>,
    ) => Promise<string[]> = runSweep
    const check = (
      dir: string,
      prs: () => Promise<{ all: number[]; mine: number[] } | null>,
      lead = "builder",
    ) => withOpen(lead, dir, NOW, 4, undefined, prs)

    test("a missing file while PRs are open prints one line, once", async () => {
      const dir = folder()
      rmSync(join(dir, "merge-queue.json"))
      expect(await check(dir, open(21, 20))).toEqual(["merge queue missing: open #20, #21"])
      expect(await check(dir, open(21, 20))).toEqual(["quiet"])
    })

    test("a closed PR it lists prints one line, once", async () => {
      const dir = folder()
      queued(dir, [12, 20])
      expect(await check(dir, open(20))).toEqual([
        "queue: #12, #20",
        "merge queue stale: lists closed #12",
      ])
      expect(await check(dir, open(20))).toEqual(["quiet"])
    })

    test("an open PR it leaves out prints one line, and a new gap prints again", async () => {
      const dir = folder()
      queued(dir, [20])
      expect(await check(dir, open(20, 22))).toEqual([
        "queue: #20",
        "merge queue stale: leaves out open #22",
      ])
      expect(await check(dir, open(20, 22, 23))).toEqual([
        "merge queue stale: leaves out open #22, #23",
      ])
    })

    test("a correct queue, its parked PRs included, prints nothing", async () => {
      const dir = folder()
      queued(dir, [20], [22])
      expect(await check(dir, open(20, 22))).toEqual(["queue: #20"])
      expect(await check(dir, open(20, 22))).toEqual(["quiet"])
    })

    test("a listed PR still open on another base or by another author is not called closed", async () => {
      const dir = folder()
      queued(dir, [20, 30])
      expect(await check(dir, openBeside([20], [30]))).toEqual(["queue: #20, #30"])
    })

    test("no open PR, an unread list or the ops lead's sweep prints nothing", async () => {
      const dir = folder()
      rmSync(join(dir, "merge-queue.json"))
      expect(await check(dir, open())).toEqual(["quiet"])
      expect(await check(dir, async () => null)).toEqual(["quiet"])
      expect(await check(dir, open(20), "ops")).toEqual(["quiet"])
    })

    test("reads the open PRs in one call a builder's sweep and none for the ops lead's", async () => {
      const dir = folder()
      let calls = 0
      const counted = async () => {
        calls++
        return { all: [20, 21, 22], mine: [20, 21, 22] }
      }
      await check(dir, counted)
      expect(calls).toBe(1)
      await check(dir, counted, "ops")
      expect(calls).toBe(1)
    })
  })

  test("a cursor file of another shape counts as a first sweep", async () => {
    const dir = folder()
    mkdirSync(join(dir, "sweep"))
    writeFileSync(join(dir, "sweep", "builder.json"), "{}")
    expect(await sweep(dir)).toEqual(["quiet"])
    expect(await sweep(dir)).toEqual(["quiet"])
  })
})

// a sweep once hung past 120 s on a gh that could not reach GitHub (#2526)
describe("a gh that cannot read", () => {
  const ROW = { eta: "2026-10-23T13:00:00Z", kind: "worker", status: "parked", task: "t" }

  test("prints one gh unreachable line, and the sweep reads gh no more", async () => {
    const dir = folder([
      { ...ROW, hold: "#12", name: "q7r2tn-worker" },
      { ...ROW, hold: "#13", name: "b7k2mq-worker" },
    ])
    const asked: string[] = []
    let opened = 0
    const hold = async (wanted: string[]) => (
      asked.push(...wanted),
      { states: {}, unreachable: "gh hangs: keyring locked" }
    )
    const open = async () => (opened++, null)
    expect(await runSweep("builder", dir, NOW, 4, hold, open)).toEqual([
      "gh unreachable: gh hangs: keyring locked",
    ])
    expect(asked).toEqual(["#12", "#13"])
    expect(opened).toBe(0)
  })

  test("a hold read before gh stopped answering still prints", async () => {
    const dir = folder([
      { ...ROW, hold: "#12", name: "q7r2tn-worker" },
      { ...ROW, hold: "acme-labs/acme-app#13", name: "b7k2mq-worker" },
    ])
    const hold = async () => ({
      states: { "#12": "closed" as const },
      unreachable: "gh timed out after 10 s",
    })
    expect(await runSweep("builder", dir, NOW, 4, hold)).toEqual([
      "gh unreachable: gh timed out after 10 s",
      "parked on closed hold: q7r2tn-worker #12 (t)",
    ])
  })

  test("a gh that fails after its first repo keeps that repo's states", async () => {
    const dir = folder()
    const bin = mkdtempSync(join(root, "bin-"))
    mkdirSync(join(dir, "ops", "tick"), { recursive: true })
    writeFileSync(
      join(bin, "down.json"),
      JSON.stringify({ at: new Date().toISOString(), ok: false, reason: "gh token invalid" }),
    )
    // the first call answers, then leaves a failed gh-auth result, which stops the second
    writeFileSync(
      join(bin, "gh"),
      `#!/bin/sh\ncp "${bin}/down.json" "${dir}/ops/tick/gh-auth.json"\necho '{"data":{"repository":{"h0":{"state":"CLOSED"}}}}'\n`,
    )
    chmodSync(join(bin, "gh"), 0o755)
    const saved = { data: process.env.PLAYGROUND_DATA_DIR, path: process.env.PATH }
    process.env.PATH = `${bin}:${process.env.PATH}`
    process.env.PLAYGROUND_DATA_DIR = dir
    try {
      expect(await readHolds(dir, "acme/archive")(["#12", "acme-labs/acme-app#13"])).toEqual({
        states: { "#12": "closed" },
        unreachable: "gh token invalid",
      })
    } finally {
      process.env.PATH = saved.path
      if (saved.data === undefined) delete process.env.PLAYGROUND_DATA_DIR
      else process.env.PLAYGROUND_DATA_DIR = saved.data
    }
  })

  test("a gh that does not start reads each hold as null", async () => {
    const dir = folder()
    const saved = { data: process.env.PLAYGROUND_DATA_DIR, path: process.env.PATH }
    process.env.PATH = mkdtempSync(join(root, "empty-"))
    process.env.PLAYGROUND_DATA_DIR = dir
    try {
      expect(await readHolds(dir, "acme/archive")(["#12"])).toEqual({ states: { "#12": null } })
    } finally {
      process.env.PATH = saved.path
      if (saved.data === undefined) delete process.env.PLAYGROUND_DATA_DIR
      else process.env.PLAYGROUND_DATA_DIR = saved.data
    }
  })

  test("an unreachable open-PR read prints the line and keeps the last queue check", async () => {
    const dir = folder()
    const open = async () => ({ unreachable: "gh token invalid" })
    expect(await runSweep("builder", dir, NOW, 4, undefined, open)).toEqual([
      "gh unreachable: gh token invalid",
    ])
  })

  test("a fresh failed gh-auth result stops each read with no gh call", async () => {
    const dir = folder()
    const bin = mkdtempSync(join(root, "bin-"))
    const called = join(bin, "called")
    writeFileSync(join(bin, "gh"), `#!/bin/sh\ntouch "${called}"\necho open\n`)
    chmodSync(join(bin, "gh"), 0o755)
    mkdirSync(join(dir, "ops", "tick"), { recursive: true })
    writeFileSync(
      join(dir, "ops", "tick", "gh-auth.json"),
      JSON.stringify({ at: new Date().toISOString(), ok: false, reason: "gh token invalid" }),
    )
    const saved = { data: process.env.PLAYGROUND_DATA_DIR, path: process.env.PATH }
    process.env.PATH = `${bin}:${process.env.PATH}`
    process.env.PLAYGROUND_DATA_DIR = dir
    try {
      expect(await readHolds(dir, "acme/archive")(["#12"])).toEqual({
        states: {},
        unreachable: "gh token invalid",
      })
      expect(await readOpenPrs("acme/archive")()).toEqual({ unreachable: "gh token invalid" })
      expect(existsSync(called)).toBe(false)
    } finally {
      process.env.PATH = saved.path
      if (saved.data === undefined) delete process.env.PLAYGROUND_DATA_DIR
      else process.env.PLAYGROUND_DATA_DIR = saved.data
    }
  })
})

// one GraphQL query for each repo, a bare #<n> in the factory's
describe("readHolds reads each repo's holds in one call", () => {
  test("two repos take two calls, and a number that is nothing reads null", async () => {
    const dir = folder()
    const bin = mkdtempSync(join(root, "bin-"))
    const calls = join(bin, "calls")
    // gh exits 1 on a number that is no issue or PR, its data still on stdout
    writeFileSync(
      join(bin, "gh"),
      `#!/bin/sh
echo "$@" >> "${calls}"
case "$*" in
*acme-app*) echo '{"data":{"repository":{"h0":{"pull":"MERGED"}}}}' ;;
*) echo '{"data":{"repository":{"h0":{"state":"OPEN"},"h1":{"state":"CLOSED"},"h2":null}}}'; exit 1 ;;
esac
`,
    )
    chmodSync(join(bin, "gh"), 0o755)
    const saved = { data: process.env.PLAYGROUND_DATA_DIR, path: process.env.PATH }
    process.env.PATH = `${bin}:${process.env.PATH}`
    process.env.PLAYGROUND_DATA_DIR = dir
    try {
      expect(
        await readHolds(dir, "acme/archive")(["#12", "acme-labs/acme-app#12", "#013", "#14"]),
      ).toEqual({
        states: { "#12": "open", "#013": "closed", "#14": null, "acme-labs/acme-app#12": "closed" },
      })
      const logged = readFileSync(calls, "utf8").trim().split("\n")
      expect(logged).toHaveLength(2)
      expect(logged[0]).toContain('owner: "acme", name: "archive"')
      expect(logged[0]).toContain("h0: issueOrPullRequest(number: 12)")
      expect(logged[0]).toContain("h1: issueOrPullRequest(number: 13)")
      expect(logged[1]).toContain('owner: "acme-labs", name: "acme-app"')
    } finally {
      process.env.PATH = saved.path
      if (saved.data === undefined) delete process.env.PLAYGROUND_DATA_DIR
      else process.env.PLAYGROUND_DATA_DIR = saved.data
    }
  })
})

describe("inboxHold", () => {
  test("an open decision is open, an answered one closed", () => {
    expect(inboxHold({ answer: null, kind: "decision", status: "open" })).toBe("open")
    expect(inboxHold({ answer: { choice: "approve" }, kind: "decision", status: "approved" })).toBe(
      "closed",
    )
  })

  test("an update reads open while its poster can still edit it", () => {
    expect(inboxHold({ answer: null, kind: "update", status: "posted" })).toBe("open")
    const done = { dismissedAt: "2026-12-08T10:00:00Z" }
    expect(inboxHold({ answer: done, kind: "update", status: "posted" })).toBe("open")
  })

  test("an update the owner dismissed, its poster acked or resolved reads closed", () => {
    const at = "2026-12-08T10:00:00Z"
    for (const answer of [
      { dismissed: true, dismissedAt: at },
      { ackedAt: at, dismissedAt: at },
      { choice: "clear", dismissedAt: at },
      { choice: "resolved" },
    ])
      expect(inboxHold({ answer, kind: "update", status: "posted" })).toBe("closed")
  })

  test("a reply with no status reads null", () => {
    expect(inboxHold({ kind: "update" })).toBeNull()
  })
})
