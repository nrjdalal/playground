import { describe, expect, setDefaultTimeout, test } from "bun:test"
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"

import { SCRIPT, machine, runSlot } from "./run-slot-fake"

// a check waits on its run's exit or a line it prints, so the timeout only catches a hang
setDefaultTimeout(60_000)

type Machine = ReturnType<typeof machine>

// issue 3675, 12 Dec 23:51Z: a hand hard stop freed a slot, and run-slot gave it to the next waiter 3 s later
const HARD = "run-slot.hard-stop"
const OVER = "run-slot.over20"
const UNDER = "run-slot.under12"
const WAITING_HOLD =
  /^run-slot\.sh: waiting for the hard stop to lift: load5 read 20 or more for 3 min from \d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ; it lifts once load5 reads under 12 for 10 min /gm
const HELD = "run-slot.sh: held by the hard stop: load5 read 20 or more for 3 min from "
const now = () => Math.floor(Date.now() / 1000)

// a machine at the fake load5 given, its CPU idle, with the hold standing since 5 minutes back when `held`, and a fake git and bun that touch their last word, so a commit or a quick run can start
const at = (load5: number, held: boolean, cores = 15) => {
  const m = machine({ cores, load1: 2, load5 })
  if (held) writeFileSync(join(m.ops, HARD), `${now() - 300}\n`)
  for (const bin of ["bun", "git"]) {
    writeFileSync(
      join(m.bin, bin),
      `#!/bin/bash\ncase " $* " in *" rev-parse "*) exit 0 ;; esac\ncase "$*" in */leases/cli.ts*) exec ${process.execPath} "$@" ;; esac\ntouch "\${@: -1}"\n`,
    )
    chmodSync(join(m.bin, bin), 0o755)
  }
  return m
}
// a mark of readings from `ago` seconds back to 10 s back, the shape run-slot.under takes
const mark = (m: Machine, file: string, ago: number) =>
  writeFileSync(join(m.ops, file), `${now() - ago} ${now() - 10}\n`)
const heavy = (m: Machine, who = "worker-h") => m.start(who, { RUN_SLOT_SIZE: "small" })
const lane = (m: Machine, who: string) =>
  readFileSync(join(m.ops, "run-slot.runs.log"), "utf8")
    .split("\n")
    .find((l) => l.split(" ")[1] === "start" && l.split(" ")[2] === who)
    ?.split(" ")[4]

describe("run-slot holds its heavy lanes itself once load5 reads 20 or more for 3 minutes", () => {
  test("3 minutes of readings at 20 or more turn the hold on, and the waiter's line names it and when it lifts", async () => {
    const m = at(21, false)
    mark(m, OVER, 200)
    const run = heavy(m)
    expect(await run.saw(WAITING_HOLD)).toBe(true)
    expect(existsSync(join(m.ops, HARD))).toBe(true)
    expect(run.stderr()).toContain("(load5 reads 21 now)")
    expect(await run.waits()).toBe(true)
  })

  // review round 1: the 3 minutes count, so readings at 20 or more for less than that hold nothing
  test("readings at 20 or more for under 3 minutes write no hold, and the run starts", async () => {
    const m = at(21, false)
    mark(m, OVER, 100)
    expect(await heavy(m).ran()).toBe(true)
    expect(existsSync(join(m.ops, HARD))).toBe(false)
  })

  // review round 1: a gap over 90 s between readings under 12 may have hidden one at 12 or more, so the 10 minutes start again
  test("an under-12 mark whose last reading is over 90 s old starts again, so the head waits", async () => {
    const m = at(5, true)
    writeFileSync(join(m.ops, UNDER), `${now() - 700} ${now() - 200}\n`)
    const run = heavy(m)
    expect(await run.saw(WAITING_HOLD)).toBe(true)
    expect(await run.waits()).toBe(true)
    expect(existsSync(join(m.ops, HARD))).toBe(true)
  })

  // review round 1: a reading at 12 or more starts the 10 minutes again, however long the mark had run
  test("a reading at 12 or more removes the under-12 mark, so the head waits", async () => {
    const m = at(13, true)
    mark(m, UNDER, 601)
    const run = heavy(m)
    expect(await run.saw(WAITING_HOLD)).toBe(true)
    expect(await run.waits()).toBe(true)
    expect(existsSync(join(m.ops, UNDER))).toBe(false)
  })

  test("a slot freed during the hold stays empty", async () => {
    const m = at(15, true)
    m.hold("run-slot", 1, "small")
    const run = heavy(m)
    expect(await run.saw(WAITING_HOLD)).toBe(true)
    m.release("run-slot")
    expect(await run.waits()).toBe(true)
  })

  test("the head waits through 5 minutes under 12, and its line says when the 10 end", async () => {
    const m = at(5, true)
    mark(m, UNDER, 300)
    const run = heavy(m)
    expect(await run.saw(WAITING_HOLD)).toBe(true)
    expect(run.stderr()).toMatch(/\(under 12 since \S+Z, so it lifts at \S+Z\)$/m)
    expect(await run.waits()).toBe(true)
  })

  test("the head starts once load5 has read under 12 for 10 minutes, and the hold is gone", async () => {
    const m = at(5, true)
    mark(m, UNDER, 601)
    expect(await heavy(m).ran()).toBe(true)
    expect(existsSync(join(m.ops, HARD))).toBe(false)
  })

  test("Ops removing run-slot.hard-stop by hand lifts it, so the next pass runs the head", async () => {
    const m = at(15, true)
    const run = heavy(m)
    expect(await run.saw(WAITING_HOLD)).toBe(true)
    rmSync(join(m.ops, HARD))
    expect(await run.ran()).toBe(true)
  })

  test("a commit and a quick run keep their own gate and start during the hold", async () => {
    const m = at(15, true)
    expect(await m.start("worker-c", {}, undefined, ["git", "merge", "--no-edit"]).ran()).toBe(true)
    expect(lane(m, "worker-c")).toBe("run-slot-commit")
    expect(await m.start("worker-q", {}, undefined, ["bun", "run", "docs:wrap"]).ran()).toBe(true)
    expect(lane(m, "worker-q")).toBe("run-slot-quick")
  })

  for (const who of ["ops-merge-train", "ops-dashboard"])
    test(`${who} passes the hold, as it passes every load hold`, async () => {
      expect(await heavy(at(15, true), who).ran()).toBe(true)
    })

  test("can-take exits 1 and names the hold", () => {
    const m = at(15, true)
    const r = Bun.spawnSync(["bash", SCRIPT, "can-take", "run-slot", "worker-x"], {
      cwd: m.root,
      env: m.env(),
    })
    expect(r.exitCode).toBe(1)
    expect(r.stderr.toString()).toContain(HELD)
  })
})

// issue 4057, 19 Dec: lines of 20 and 12 set for a 15-core Mac held a 20-core machine at its resting load for 46 minutes, so they scale with the cores at that Mac's ratios, over cores x 4/3 and under cores x 4/5, rounded
describe("the hard stop's lines scale with the core count", () => {
  for (const [cores, over, under] of [
    [15, 20, 12],
    [20, 27, 16],
  ])
    test(`${cores} cores hold at ${over} and lift under ${under}`, () => {
      const m = at(over, true, cores)
      const r = Bun.spawnSync(["bash", SCRIPT, "can-take", "run-slot", "worker-x"], {
        cwd: m.root,
        env: m.env(),
      })
      expect(r.exitCode).toBe(1)
      expect(r.stderr.toString()).toContain(
        `held by the hard stop: load5 read ${over} or more for 3 min from `,
      )
      expect(r.stderr.toString()).toContain(`it lifts once load5 reads under ${under} for 10 min`)
    })

  test("20 cores at load5 21 for 3 minutes write no hold, and the run starts", async () => {
    const m = at(21, false, 20)
    mark(m, OVER, 200)
    expect(await heavy(m).ran()).toBe(true)
    expect(existsSync(join(m.ops, HARD))).toBe(false)
  })
})

// issue 4045, 19 Dec: load5 stayed over 20 for half an hour while the peer's load1 read under 4, so a run the hard stop holds goes to the peer through the runner-host route when the peer reads low
describe("a run the hard stop holds goes to the peer when the peer's load is low", () => {
  const FOUR = ["tests/a.test.ts", "tests/b.test.ts", "tests/c.test.ts", "tests/d.test.ts"]
  const HOST = "10.0.0.2"
  // a stub ci.sh that answers its first `load` with 6 of 20, which loses the start's own box rule against this machine's 2 of 15, then each later one with `there` (exit 255 when null), logging each read and every other call; the hold stands
  // `busy` more reads of 10 of 20 follow the first before `there`, `rc` is the exec's exit code, and `block` makes an exec wait until the file `block` in the host's folder is removed
  const peer = (
    there: string | null,
    off?: string,
    night = false,
    { busy = 0, rc = 0, block = false, gap = "30" } = {},
  ) => {
    const m = at(21, true)
    const host = join(m.ops, "runner-host")
    mkdirSync(host)
    writeFileSync(join(m.root, ".git"), "gitdir: x\n")
    mkdirSync(join(m.root, "scripts", "ops"), { recursive: true })
    writeFileSync(join(m.root, "scripts", "ops", "run-slot.sh"), "")
    if (off) writeFileSync(join(host, off), "")
    if (block) writeFileSync(join(host, "block"), "")
    const answer = there === null ? "exit 255" : `echo "${there}"; exit 0`
    writeFileSync(
      join(host, "ci.sh"),
      `#!/bin/bash
if [ "$1" = load ]; then
  n=$(cat ${join(host, "loads")} 2>/dev/null | wc -l)
  echo load >> ${join(host, "loads")}
  [ "$n" = 0 ] && { echo "6.00 20"; exit 0; }
  [ "$n" -le ${busy} ] && { echo "10.00 20"; exit 0; }
  ${answer}
fi
echo "$*" >> ${join(host, "calls")}
while [ -e ${join(host, "block")} ]; do sleep 0.1; done
exit ${rc}
`,
    )
    chmodSync(join(host, "ci.sh"), 0o755)
    if (night) {
      const hour = 3_600_000
      writeFileSync(
        join(m.ops, "leases.json"),
        JSON.stringify([
          {
            from: new Date(Date.now() - hour).toISOString(),
            holder: "model-eval:a-model",
            mode: "exclusive",
            reason: "a quiet eval",
            resource: "cpu:eval-peer",
            until: new Date(Date.now() + hour).toISOString(),
          },
        ]),
      )
      writeFileSync(
        join(m.bin, "bun"),
        `#!/bin/bash\ncase "$*" in */leases/cli.ts*) exec ${process.execPath} "$@" ;; esac\ntouch "\${@: -1}"\n`,
      )
    }
    const read = (f: string) => (existsSync(f) ? readFileSync(f, "utf8") : "")
    const run = m.start(
      "worker-h",
      {
        RUN_SLOT_PEER_GAP: gap,
        RUN_SLOT_SIZE: "small",
        RUNNER_HOST: HOST,
        ...(night ? { PLAYGROUND_PEERS: "eval-peer=me@10.0.0.2" } : {}),
      },
      SCRIPT,
      ["bun", "test", ...FOUR],
    )
    return {
      calls: () => read(join(host, "calls")),
      host,
      loads: () => read(join(host, "loads")).split("\n").filter(Boolean).length,
      log: () => read(join(m.ops, "run-slot.runs.log")),
      m,
      run,
    }
  }

  test("a peer at 4 of 20 takes the run, with no slot here, and this machine logs one line naming it", async () => {
    const p = peer("4.00 20")
    await p.run.p.exited
    expect(p.calls()).toContain("exec ")
    expect(p.calls()).toContain(`-- bun test ${FOUR.join(" ")}`)
    expect(p.run.stderr()).toContain("the hard stop holds this run")
    expect(existsSync(p.run.marker)).toBe(false)
    expect(
      p
        .log()
        .split("\n")
        .filter((l) => l.includes(" peer worker-h ")),
    ).toHaveLength(1)
    expect(p.log()).toContain(`host=${HOST}`)
  })

  // the reviewer's round 1: the waiter's ticket stayed queued while its run was on the peer, so the queue stalled after the hold lifted
  test("while the peer has a run, the next waiter starts once the hold lifts", async () => {
    const p = peer("4.00 20", undefined, false, { block: true })
    while (!p.calls().includes("exec ") && p.run.p.exitCode === null) await Bun.sleep(50)
    expect(p.calls()).toContain("exec ")
    rmSync(join(p.m.ops, HARD))
    const next = p.m.start("worker-n", { RUN_SLOT_SIZE: "small" })
    expect(await next.ran()).toBe(true)
    rmSync(join(p.host, "block"))
    await p.run.p.exited
  })

  // the reviewer's round 1: a peer that reads busy and then idle took no run, since nothing woke an idle waiter for its next read
  test("a peer that reads busy once and then idle takes the run on a later read", async () => {
    const p = peer("4.00 20", undefined, false, { busy: 1, gap: "2" })
    await p.run.p.exited
    expect(p.calls()).toContain("exec ")
    expect(p.loads()).toBeGreaterThanOrEqual(3)
  })

  // the reviewer's round 1: an exec the box could not take (255) is not tried again by the same run
  test("an exec the peer cannot take is tried once, and the run keeps waiting with its place", async () => {
    const p = peer("4.00 20", undefined, false, { rc: 255, gap: "0" })
    while (!p.calls().includes("exec ") && p.run.p.exitCode === null) await Bun.sleep(50)
    // every look past the gap would try again, so the counts follow the looks waits() makes, never the clock
    expect(await p.run.waits()).toBe(true)
    expect(
      p
        .calls()
        .split("\n")
        .filter((l) => l.startsWith("exec ")),
    ).toHaveLength(1)
    expect(
      p
        .log()
        .split("\n")
        .filter((l) => l.includes(" peer worker-h ")),
    ).toHaveLength(1)
  })

  // the reviewer's round 2: a run the peer took wrote no end line, so a run asked with --after on it exited 2
  test("a run asked with --after on a run the peer took runs once it ends", async () => {
    const p = peer("4.00 20")
    await p.run.p.exited
    expect(p.calls()).toContain("exec ")
    // the hold still stands, and the run asked after holds under it too, so it is lifted once A has ended
    rmSync(join(p.m.ops, HARD))
    const marker = join(p.m.root, "after-peer")
    const argv = ["bash", SCRIPT, "worker-h", "--after", String(p.run.p.pid), "--", "touch", marker]
    const b = runSlot(argv, { cwd: p.m.root, env: p.m.env(), stderr: "pipe", ops: p.m.ops })
    expect(await b.exited).toBe(0)
    expect(existsSync(marker)).toBe(true)
  })

  test("a peer at 10 of 20 leaves the run waiting here", async () => {
    const p = peer("10.00 20")
    expect(await p.run.waits()).toBe(true)
    expect(p.calls()).toBe("")
  })

  test("a peer that does not answer leaves the run waiting here", async () => {
    const p = peer(null)
    expect(await p.run.waits()).toBe(true)
    expect(p.calls()).toBe("")
  })

  for (const off of ["off", "slot-off"])
    test(`runner-host/${off} leaves the run waiting here`, async () => {
      const p = peer("4.00 20", off)
      expect(await p.run.waits()).toBe(true)
      expect(p.calls()).toBe("")
    })

  test("a peer an exclusive cpu lease holds leaves the run waiting here, and is not read", async () => {
    const p = peer("4.00 20", undefined, true)
    expect(await p.run.waits()).toBe(true)
    expect(p.calls()).toBe("")
  })

  test("a run the box cannot take, a build, waits here", async () => {
    const m = at(21, true)
    const host = join(m.ops, "runner-host")
    mkdirSync(host)
    writeFileSync(join(m.root, ".git"), "gitdir: x\n")
    mkdirSync(join(m.root, "scripts", "ops"), { recursive: true })
    writeFileSync(join(m.root, "scripts", "ops", "run-slot.sh"), "")
    writeFileSync(
      join(host, "ci.sh"),
      `#!/bin/bash\necho "$*" >> ${join(host, "calls")}\necho "4.00 20"\n`,
    )
    chmodSync(join(host, "ci.sh"), 0o755)
    const run = m.start("worker-h", { RUN_SLOT_SIZE: "small", RUNNER_HOST: HOST }, SCRIPT, [
      "bun",
      "run",
      "build",
    ])
    expect(await run.waits()).toBe(true)
    expect(existsSync(join(host, "calls"))).toBe(false)
  })
})
