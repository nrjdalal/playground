import { describe, expect, setDefaultTimeout, test } from "bun:test"
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"

import { procDir } from "../fixtures/proc"
import { SCRIPT, machine } from "./run-slot-fake"

setDefaultTimeout(60_000)

// a builder's worker, and a reviewer whose worker reports to ops, so a line reaches the holder's lead by each path
const ROSTER = {
  agents: [
    { kind: "builder", name: "builder", status: "working" },
    { kind: "ops", name: "ops", status: "working" },
    { name: "aaaaaa-worker", reportsTo: "builder", status: "working" },
    { name: "bbbbbb-worker", reportsTo: "ops", status: "working" },
    { name: "cccccc-reviewer", status: "working", worker: "bbbbbb-worker" },
    { kind: "orchestrator", name: "dddddd-orchestrator", status: "working" },
    { name: "eeeeee-worker", reportsTo: "dddddd-orchestrator", status: "working" },
  ],
}

// a machine whose sysctl reads the free share and the swap used (MB) from two files the held command rewrites mid-run, and logs each name once its value is read, so the held command waits on the brake's own reads rather than the clock
const brake = () => {
  const m = machine({ roster: ROSTER })
  const free = join(m.root, "free")
  const swap = join(m.root, "swap")
  const reads = join(m.root, "reads.log")
  const outbox = join(m.root, "claude", "playground", "ops", "outbox", "ops-mem-brake.jsonl")
  writeFileSync(free, "80\n")
  writeFileSync(swap, "5000.00\n")
  writeFileSync(
    join(m.bin, "sysctl"),
    `#!/bin/bash
case "$2" in
  hw.ncpu) echo 15 ;;
  vm.loadavg) echo "{ 2.00 2.00 2.00 }" ;;
  kern.memorystatus_level) cat ${free} ;;
  kern.memorystatus_vm_pressure_level) echo 1 ;;
  vm.swapusage) echo "total = 6144.00M  used = $(cat ${swap})M  free = 1144.00M  (encrypted)" ;;
esac
echo "$2" >> ${reads}
`,
  )
  chmodSync(join(m.bin, "sysctl"), 0o755)
  // `script` is the held command's own shell: it moves the readings, then holds the slot long enough for several looks
  const run = (who: string, script: string) =>
    Bun.spawnSync(["bash", SCRIPT, who, "--", "bash", "-c", script], {
      cwd: m.root,
      env: m.env({ RUN_SLOT_BRAKE_POLL: "0.1" }),
    })
  // shell steps for the held command, each capped at 20 s so a brake that never reads fails its test rather than hanging it: wait for the brake's start read of the swap, for its line, or for `n` reads of the free share
  const started = `for i in $(seq 400); do grep -q vm.swapusage ${reads} 2>/dev/null && break; sleep 0.05; done`
  const sent = `for i in $(seq 400); do [ -s ${outbox} ] && break; sleep 0.05; done`
  const looked = (n: number) =>
    `n0=$(grep -c kern.memorystatus_level ${reads}); for i in $(seq 400); do [ "$(grep -c kern.memorystatus_level ${reads})" -ge $((n0 + ${n})) ] && break; sleep 0.05; done`
  const lines = () =>
    existsSync(outbox)
      ? readFileSync(outbox, "utf8")
          .trim()
          .split("\n")
          .map((line) => JSON.parse(line) as { job: string; text: string; to: string })
      : []
  return { free, lines, looked, m, run, sent, started, swap }
}

describe("run-slot's memory brake", () => {
  test("free memory under 20% mid-run sends the holder's lead one line, and the run goes on", () => {
    const b = brake()
    const run = b.run("aaaaaa-worker", `${b.started}; echo 15 > ${b.free}; ${b.sent}; echo done`)
    expect(run.exitCode).toBe(0)
    expect(run.stdout.toString()).toContain("done")
    const sent = b.lines()
    expect(sent).toHaveLength(1)
    expect(sent[0]!.to).toBe("builder")
    expect(sent[0]!.text).toMatch(/aaaaaa-worker's run \(pid \d+\)/)
    expect(sent[0]!.text).toContain("free memory 15%")
    expect(readFileSync(join(b.m.ops, "run-slot.runs.log"), "utf8")).toMatch(
      / brake aaaaaa-worker \d+ free=15% /,
    )
  })

  test("a run that starts under the free line and drops little raises no alert", () => {
    const b = brake()
    writeFileSync(b.free, "15\n")
    const run = b.run(
      "aaaaaa-worker",
      `${b.started}; echo 6 > ${b.free}; ${b.looked(3)}; echo done`,
    )
    expect(run.exitCode).toBe(0)
    expect(run.stdout.toString()).toContain("done")
    expect(b.lines()).toEqual([])
  })

  test("a run that starts under the free line and drops 10 points sends one line, naming the line it is judged by", () => {
    const b = brake()
    writeFileSync(b.free, "15\n")
    const run = b.run("aaaaaa-worker", `${b.started}; echo 5 > ${b.free}; ${b.sent}; echo done`)
    expect(run.exitCode).toBe(0)
    expect(run.stdout.toString()).toContain("done")
    const sent = b.lines()
    expect(sent).toHaveLength(1)
    expect(sent[0]!.text).toContain("free memory 5%")
    expect(sent[0]!.text).toContain("line a 10 point drop from 15% at the start")
  })

  test("a run that starts under 10% free and takes free near zero alerts, though the drop is under 10 points", () => {
    const b = brake()
    writeFileSync(b.free, "9\n")
    const run = b.run("aaaaaa-worker", `${b.started}; echo 2 > ${b.free}; ${b.sent}; echo done`)
    expect(run.exitCode).toBe(0)
    expect(run.stdout.toString()).toContain("done")
    const sent = b.lines()
    expect(sent).toHaveLength(1)
    expect(sent[0]!.text).toContain("free memory 2%")
    expect(sent[0]!.text).toContain("from 9% at the start, or free under 5%")
  })

  test("a run that starts under 5% free and stays there sends nothing", () => {
    const b = brake()
    writeFileSync(b.free, "3\n")
    const run = b.run("aaaaaa-worker", `${b.started}; ${b.looked(3)}; echo done`)
    expect(run.exitCode).toBe(0)
    expect(run.stdout.toString()).toContain("done")
    expect(b.lines()).toEqual([])
  })

  test("a Linux run reads its free share from /proc, and stays silent while it drops little", () => {
    const m = machine({ proc: procDir({ free: 15 }), roster: ROSTER })
    const reads = join(m.root, "sysctl.log")
    const outbox = join(m.root, "claude", "playground", "ops", "outbox", "ops-mem-brake.jsonl")
    const run = Bun.spawnSync(
      [
        "bash",
        SCRIPT,
        "aaaaaa-worker",
        "--",
        "bash",
        "-c",
        `for i in $(seq 400); do grep -q kern.memorystatus_level ${reads} 2>/dev/null && break; sleep 0.05; done; n0=$(grep -c kern.memorystatus_level ${reads} 2>/dev/null); for i in $(seq 400); do [ "$(grep -c kern.memorystatus_level ${reads} 2>/dev/null)" -ge $((n0 + 3)) ] && break; sleep 0.05; done; echo done`,
      ],
      { cwd: m.root, env: m.env({ RUN_SLOT_BRAKE_POLL: "0.1" }) },
    )
    expect(run.exitCode).toBe(0)
    expect(run.stdout.toString()).toContain("done")
    expect(existsSync(outbox) ? readFileSync(outbox, "utf8").trim() : "").toBe("")
  })

  test("swap used 10 GB past its start sends one line, naming both swap figures", () => {
    const b = brake()
    const run = b.run("aaaaaa-worker", `${b.started}; echo 15300.00 > ${b.swap}; ${b.sent}`)
    expect(run.exitCode).toBe(0)
    const sent = b.lines()
    expect(sent).toHaveLength(1)
    expect(sent[0]!.text).toContain("swap used 14.9 GB, up 10.1 GB since the run started at 4.9 GB")
  })

  test("a checker's line goes to its worker's lead", () => {
    const b = brake()
    b.run("cccccc-reviewer", `${b.started}; echo 12 > ${b.free}; ${b.sent}`)
    expect(b.lines().map((line) => line.to)).toEqual(["ops"])
  })

  test("a worker an orchestrator started sends its line to that orchestrator", () => {
    const b = brake()
    b.run("eeeeee-worker", `${b.started}; echo 12 > ${b.free}; ${b.sent}`)
    expect(b.lines().map((line) => line.to)).toEqual(["dddddd-orchestrator"])
  })

  test("a quiet run, and swap that grows under 10 GB, send nothing", () => {
    const b = brake()
    const run = b.run(
      "aaaaaa-worker",
      `${b.started}; echo 14000.00 > ${b.swap}; echo 21 > ${b.free}; ${b.looked(3)}`,
    )
    expect(run.exitCode).toBe(0)
    expect(b.lines()).toEqual([])
  })

  test("the brake stops with its run, so a reading after the end sends nothing", () => {
    const b = brake()
    b.run("aaaaaa-worker", "sleep 0.3")
    writeFileSync(b.free, "5\n")
    Bun.sleepSync(600)
    expect(b.lines()).toEqual([])
  })
})
