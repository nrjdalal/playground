import { describe, expect, setDefaultTimeout, test } from "bun:test"
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs"
import { join } from "node:path"

import { SCRIPT, machine, runSlot, stop } from "./run-slot-fake"

// a check waits on a file a run writes, so the timeout only catches a hang
setDefaultTimeout(60_000)

const FOUR = ["tests/a.test.ts", "tests/b.test.ts", "tests/c.test.ts", "tests/d.test.ts"]

// PG-4274: a run that waits here looks at the runner host again, so a host with room takes it where it waited behind a queue
describe("a waiting run looks at the runner host again", () => {
  // A machine whose run slot is held, so each run waits, 4 of 4 here, with a stub ci.sh that answers `load` with the host's "<load1> <cores>" at the start (a loaded host, so no run goes at its start), `places` with the file `places`'s line (exit 255 when absent) and logs `exec` and `places` calls apart, exiting `rc` for an exec.
  const world = (
    rc = 0,
    places: string | null = "0.50 20 3 4",
    env: Record<string, string> = {},
    opt: {
      cmd?: string[]
      during?: string
      firstRc?: number
      hard?: boolean
      load1?: number
      ops?: (ops: string) => void
    } = {},
  ) => {
    const m = machine({ cores: 4, idle: 30, load1: opt.load1 ?? 4 })
    if (opt.hard)
      writeFileSync(join(m.ops, "run-slot.hard-stop"), `${Math.floor(Date.now() / 1000) - 300}\n`)
    opt.ops?.(m.ops)
    m.hold("run-slot", 2, "medium")
    const host = join(m.ops, "runner-host")
    mkdirSync(host)
    writeFileSync(join(m.root, ".git"), "gitdir: x\n")
    mkdirSync(join(m.root, "scripts", "ops"), { recursive: true })
    writeFileSync(join(m.root, "scripts", "ops", "run-slot.sh"), "")
    if (places !== null) writeFileSync(join(host, "places"), `${places}\n`)
    writeFileSync(
      join(host, "ci.sh"),
      `#!/bin/bash\ncase "$1" in\n  load) echo "30.00 20"; exit 0 ;;\n  places) echo places >> ${join(host, "looks")}; ${opt.during ?? ""} cat ${join(host, "places")} 2> /dev/null || exit 255; exit 0 ;;\nesac\necho "$*" >> ${join(host, "calls")}\n${opt.firstRc === undefined ? "" : `[ "$(wc -l < ${join(host, "calls")})" -eq 1 ] && exit ${opt.firstRc}\n`}exit ${rc}\n`,
    )
    chmodSync(join(host, "ci.sh"), 0o755)
    writeFileSync(
      join(m.bin, "bun"),
      `#!/bin/bash\ncase "$1 $*" in */setting.ts*|*" --dry=json"*) exit 0 ;; */leases/cli.ts*) exec ${process.execPath} "$@" ;; esac\necho "$*" >> ${join(m.root, "mac")}\n`,
    )
    chmodSync(join(m.bin, "bun"), 0o755)
    const read = (path: string) => (existsSync(path) ? readFileSync(path, "utf8") : "")
    const start = (
      who: string,
      extra: Record<string, string> = {},
      script = SCRIPT,
      cmd?: string[],
    ) => {
      const p = runSlot(
        ["bash", script, who, "--", ...(cmd ?? opt.cmd ?? ["bun", "test", ...FOUR])],
        {
          cwd: m.root,
          env: m.env({
            RUN_SLOT_BOX_LOOK_AFTER: "0",
            RUN_SLOT_BOX_LOOK_NO: "1",
            RUN_SLOT_BOX_LOOK_YES: "30",
            RUN_SLOT_SIZE: "small",
            ...env,
            ...extra,
          }),
          stderr: "pipe",
          ops: m.ops,
        },
      )
      let err = ""
      void (async () => {
        for await (const chunk of p.stderr as ReadableStream<Uint8Array>)
          err += new TextDecoder().decode(chunk)
      })()
      return { p, stderr: () => err }
    }
    const until = async (done: () => boolean) => {
      for (let i = 0; i < 600 && !done(); i++) await Bun.sleep(100)
      return done()
    }
    return {
      calls: () => read(join(host, "calls")),
      host,
      looks: () => read(join(host, "looks")).split("\n").filter(Boolean).length,
      m,
      mac: () => read(join(m.root, "mac")),
      start,
      until,
    }
  }

  test("a place free on a host at an even load takes the run from the queue", async () => {
    const w = world()
    const run = w.start("worker-a")
    expect(await w.until(() => w.calls() !== "")).toBe(true)
    expect(w.calls()).toContain("-- bun test")
    expect(run.stderr()).toContain("since the box has room while this run waits here")
    expect(w.mac()).toBe("")
    await run.p.exited
  })

  test("a host with no free place and a heavier load keeps the run waiting", async () => {
    const w = world(0, "30.00 20 0 4")
    const run = w.start("worker-a")
    expect(await w.until(() => w.looks() >= 2)).toBe(true)
    expect(w.calls()).toBe("")
    await stop(run.p)
  })

  test("a host with a free place but a load over BOX_FLOOR a core keeps it too", async () => {
    const w = world(0, "30.00 20 3 4")
    const run = w.start("worker-a")
    expect(await w.until(() => w.looks() >= 2)).toBe(true)
    expect(w.calls()).toBe("")
    await stop(run.p)
  })

  test("a host with no free place keeps the run, whatever its load", async () => {
    const w = world(0, "1.00 20 0 4")
    const run = w.start("worker-a")
    expect(await w.until(() => w.looks() >= 2)).toBe(true)
    expect(w.calls()).toBe("")
    await stop(run.p)
  })

  test("the load rule takes it with one free place, though the host is at BOX_FLOOR a core", async () => {
    const w = world(0, "16.00 20 1 4")
    const run = w.start("worker-a")
    expect(await w.until(() => w.calls() !== "")).toBe(true)
    await run.p.exited
  })

  test("RUN_SLOT_HERE, runner-host/slot-off and runner-host/off keep it here, with no look", async () => {
    for (const how of ["here", "slot-off", "off"]) {
      const w = world()
      if (how !== "here") writeFileSync(join(w.host, how), "")
      const run = w.start("worker-a", how === "here" ? { RUN_SLOT_HERE: "1" } : {})
      expect(await w.until(() => /waiting|queued/.test(run.stderr()))).toBe(true)
      await Bun.sleep(3_000)
      expect(w.looks()).toBe(0)
      expect(w.calls()).toBe("")
      await stop(run.p)
    }
  })

  test("a head that must stay here does not hold the run behind it, which goes instead", async () => {
    const w = world()
    const head = w.start("worker-a", { RUN_SLOT_HERE: "1" })
    expect(await w.until(() => /waiting|queued/.test(head.stderr()))).toBe(true)
    const next = w.start("worker-b")
    expect(await w.until(() => w.calls() !== "")).toBe(true)
    await next.p.exited
    expect(head.p.exitCode).toBeNull()
    expect(w.mac()).toBe("")
    await stop(head.p)
  })

  test("one look sends one run, so two runs that fit do not both go at once", async () => {
    const w = world()
    const a = w.start("worker-a")
    const b = w.start("worker-b")
    expect(await w.until(() => w.calls() !== "")).toBe(true)
    await Bun.sleep(5_000)
    expect(w.calls().split("\n").filter(Boolean)).toHaveLength(1)
    expect(w.looks()).toBe(1)
    await stop(a.p)
    await stop(b.p)
  })

  test("a host that cannot take it (255) leaves the run its place, and it runs here once a slot frees", async () => {
    const w = world(255)
    const run = w.start("worker-a")
    expect(await w.until(() => w.calls() !== "")).toBe(true)
    expect(await w.until(() => /queued|waiting/.test(run.stderr()))).toBe(true)
    w.m.release("run-slot")
    expect(await run.p.exited).toBe(0)
    expect(w.mac()).toContain("test")
    expect(w.calls().split("\n").filter(Boolean)).toHaveLength(1)
  })

  test("a host that answers no places reads as no room", async () => {
    const w = world(0, null)
    const run = w.start("worker-a")
    expect(await w.until(() => w.looks() >= 2)).toBe(true)
    expect(w.calls()).toBe("")
    await stop(run.p)
  })

  test("a run the host sent back (255) does not stop the run behind it from looking", async () => {
    const w = world(0, "0.50 20 3 4", { RUN_SLOT_BOX_LOOK_YES: "1" }, { firstRc: 255 })
    const a = w.start("worker-a")
    expect(await w.until(() => a.stderr().includes("could not take it"))).toBe(true)
    const b = w.start("worker-b")
    for (let i = 0; i < 200 && w.calls().split("\n").filter(Boolean).length < 2; i++)
      await Bun.sleep(100)
    expect(w.calls().split("\n").filter(Boolean)).toHaveLength(2)
    await stop(a.p)
    await stop(b.p)
  })

  test("with no 255 the second run follows", async () => {
    const w = world(0, "0.50 20 3 4", { RUN_SLOT_BOX_LOOK_YES: "1" })
    const a = w.start("worker-a")
    expect(await w.until(() => w.calls() !== "")).toBe(true)
    const b = w.start("worker-b")
    expect(await w.until(() => w.calls().split("\n").filter(Boolean).length === 2)).toBe(true)
    await a.p.exited
    await b.p.exited
  })

  test("check-types:tests and a whole suite wait here, and hold back no run behind them", async () => {
    for (const cmd of [
      ["bun", "run", "check-types:tests"],
      ["bun", "run", "test"],
      ["bun", "--cwd", ".", "run", "test:file"],
    ]) {
      const w = world()
      const first = w.start("a1-reviewer", {}, SCRIPT, cmd)
      expect(await w.until(() => /waiting|queued/.test(first.stderr()))).toBe(true)
      const next = w.start("b1-worker")
      expect(await w.until(() => w.calls() !== "")).toBe(true)
      expect(w.calls()).toContain("-- bun test")
      expect(first.stderr()).not.toContain("since the box has room")
      await next.p.exited
      await stop(first.p)
    }
  })

  test("a host more loaded a core than this machine, but under BOX_FLOOR, takes it", async () => {
    // 0.50 a core there against 0.25 here
    const w = world(0, "10.00 20 3 4", {}, { load1: 1 })
    const run = w.start("worker-a")
    expect(await w.until(() => w.calls() !== "")).toBe(true)
    await run.p.exited
  })

  test("under the hard stop a host over PEER_LOW keeps the run", async () => {
    const w = world(0, "12.00 20 3 4", {}, { hard: true })
    const run = w.start("worker-a")
    expect(
      await w.until(() => run.stderr().includes("waiting for the hard stop") || w.calls() !== ""),
    ).toBe(true)
    await Bun.sleep(3_000)
    expect(w.calls()).toBe("")
    await stop(run.p)
  })

  test("an exclusive cpu lease on the host keeps it here, with no look", async () => {
    const hour = 3_600_000
    const w = world(
      0,
      "0.50 20 3 4",
      { PLAYGROUND_PEERS: "eval-peer=me@10.0.0.2", RUNNER_HOST: "10.0.0.2" },
      {
        ops: (ops) =>
          writeFileSync(
            join(ops, "leases.json"),
            JSON.stringify([
              {
                from: new Date(Date.now() - hour).toISOString(),
                holder: "model-eval:a-model",
                mode: "exclusive",
                reason: "eval night: a model",
                resource: "cpu:eval-peer",
                until: new Date(Date.now() + hour).toISOString(),
              },
            ]),
          ),
      },
    )
    const run = w.start("worker-a")
    expect(await w.until(() => existsSync(join(w.host, "look")))).toBe(true)
    await Bun.sleep(3_000)
    expect(w.looks()).toBe(0)
    expect(w.calls()).toBe("")
    await stop(run.p)
  })

  // the names of the waiters marked as ones the host takes, and the tickets in the queue with each one's age
  const marks = (w: ReturnType<typeof world>) => {
    const dir = join(w.m.ops, "run-slot.boxable")
    return existsSync(dir) ? readdirSync(dir) : []
  }
  const tickets = (w: ReturnType<typeof world>) => {
    const dir = join(w.m.ops, "run-slot.waiters")
    return readdirSync(dir).map((name) => `${name} ${statSync(join(dir, name)).mtimeMs}`)
  }

  test("the look is the first waiter's in the queue's order, not the first to join", async () => {
    const w = world(0, "30.00 20 0 4")
    const worker = w.start("a1-worker")
    expect(await w.until(() => marks(w).length === 1)).toBe(true)
    const reviewer = w.start("b1-reviewer")
    expect(await w.until(() => marks(w).length === 2)).toBe(true)
    writeFileSync(join(w.host, "places"), "0.50 20 3 4\n")
    expect(await w.until(() => reviewer.stderr().includes("since the box has room"))).toBe(true)
    expect(worker.stderr()).not.toContain("since the box has room")
    await reviewer.p.exited
    await stop(worker.p)
  })

  test("a run the host sends back (255) has the ticket it had, by name and age", async () => {
    const w = world(255, "30.00 20 0 4")
    const run = w.start("worker-a")
    expect(await w.until(() => marks(w).length === 1)).toBe(true)
    const before = tickets(w)
    writeFileSync(join(w.host, "places"), "0.50 20 3 4\n")
    expect(await w.until(() => run.stderr().includes("could not take it"))).toBe(true)
    expect(await w.until(() => tickets(w).length === 1)).toBe(true)
    expect(tickets(w)).toEqual(before)
    await stop(run.p)
  })

  test("after a no the queue waits the no gap, though the yes gap is over", async () => {
    const w = world(0, "30.00 20 0 4", {
      RUN_SLOT_BOX_LOOK_NO: "600",
      RUN_SLOT_BOX_LOOK_YES: "0",
    })
    const a = w.start("worker-a")
    expect(await w.until(() => w.looks() === 1)).toBe(true)
    const b = w.start("worker-b")
    expect(await w.until(() => marks(w).length === 2)).toBe(true)
    await Bun.sleep(3_000)
    expect(w.looks()).toBe(1)
    await stop(a.p)
    await stop(b.p)
  })

  test("a run that has waited less than the look's wait asks no one", async () => {
    const w = world(0, "0.50 20 3 4", { RUN_SLOT_BOX_LOOK_AFTER: "600" })
    const run = w.start("worker-a")
    expect(await w.until(() => /waiting|queued/.test(run.stderr()))).toBe(true)
    await Bun.sleep(3_000)
    expect(w.looks()).toBe(0)
    await stop(run.p)
  })

  test("a waiter killed outright leaves no mark once the queue is walked", async () => {
    const w = world(0, "30.00 20 0 4")
    const killed = w.start("worker-a")
    expect(await w.until(() => marks(w).length === 1)).toBe(true)
    const [gone] = marks(w)
    killed.p.kill("SIGKILL")
    await killed.p.exited
    const next = w.start("worker-b")
    expect(await w.until(() => marks(w).length === 1 && marks(w)[0] !== gone)).toBe(true)
    await stop(next.p)
  })

  test("a waiter that runs a new copy of run-slot.sh leaves no mark of the old one", async () => {
    const w = world(0, "30.00 20 0 4")
    const copy = join(w.m.root, "run-slot.sh")
    copyFileSync(SCRIPT, copy)
    const run = w.start("worker-a", {}, copy)
    expect(await w.until(() => marks(w).length === 1)).toBe(true)
    const [old] = marks(w)
    copyFileSync(SCRIPT, `${copy}.new`)
    // copyFileSync keeps the source's mtime on macOS, so the copy takes the moment it lands
    utimesSync(`${copy}.new`, new Date(), new Date())
    renameSync(`${copy}.new`, copy)
    expect(await w.until(() => marks(w).some((name) => name !== old))).toBe(true)
    expect(marks(w)).toHaveLength(1)
    await stop(run.p)
  })

  test("a lock a live looker holds stays, however old it is", async () => {
    // the first read ages the lock past a minute and stays open while a reviewer's run, which stands ahead, tries to look
    const age = 'touch -h -t 202001010000 "$(dirname "$0")/look.lock"; sleep 8;'
    const w = world(0, "30.00 20 0 4", {}, { during: age })
    const worker = w.start("a1-worker")
    expect(await w.until(() => w.looks() === 1)).toBe(true)
    const reviewer = w.start("b1-reviewer")
    expect(await w.until(() => marks(w).length === 2)).toBe(true)
    await Bun.sleep(4_000)
    expect(w.looks()).toBe(1)
    await stop(worker.p)
    await stop(reviewer.p)
  })

  test("a lock whose looker has ended is cleared and the queue looks", async () => {
    const w = world(0, "30.00 20 0 4")
    const gone = Bun.spawn(["true"])
    await gone.exited
    symlinkSync(String(gone.pid), join(w.host, "look.lock"))
    const run = w.start("worker-a")
    expect(await w.until(() => w.looks() >= 1)).toBe(true)
    await stop(run.p)
  })

  test("the gap after a look counts from the read's end, not its start", async () => {
    const w = world(0, "30.00 20 0 4", {}, { during: "sleep 8;" })
    const started = Math.floor(Date.now() / 1000)
    const run = w.start("worker-a")
    expect(await w.until(() => existsSync(join(w.host, "look")))).toBe(true)
    const [at] = readFileSync(join(w.host, "look"), "utf8").split(" ")
    expect(Number(at) - started).toBeGreaterThanOrEqual(8)
    await stop(run.p)
  })
})
