import { describe, expect, setDefaultTimeout, test } from "bun:test"
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"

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
  ],
}

// a machine whose sysctl reads the free share and the swap used (MB) from two files the held command rewrites mid-run
const brake = () => {
  const m = machine({ roster: ROSTER })
  const free = join(m.root, "free")
  const swap = join(m.root, "swap")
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
`,
  )
  chmodSync(join(m.bin, "sysctl"), 0o755)
  // `script` is the held command's own shell: it moves the readings, then holds the slot long enough for several looks
  const run = (who: string, script: string) =>
    Bun.spawnSync(["bash", SCRIPT, who, "--", "bash", "-c", script], {
      cwd: m.root,
      env: m.env({ RUN_SLOT_BRAKE_POLL: "0.1" }),
    })
  const lines = () => {
    const path = join(m.root, "claude", "playground", "ops", "outbox", "ops-mem-brake.jsonl")
    return existsSync(path)
      ? readFileSync(path, "utf8")
          .trim()
          .split("\n")
          .map((line) => JSON.parse(line) as { job: string; text: string; to: string })
      : []
  }
  return { free, lines, m, run, swap }
}

describe("run-slot's memory brake", () => {
  test("free memory under 20% mid-run sends the holder's lead one line, and the run goes on", () => {
    const b = brake()
    const run = b.run("aaaaaa-worker", `echo 15 > ${b.free}; sleep 1.5; echo done`)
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

  test("swap used 10 GB past its start sends one line, naming both swap figures", () => {
    const b = brake()
    const run = b.run("aaaaaa-worker", `sleep 0.5; echo 15300.00 > ${b.swap}; sleep 1.5`)
    expect(run.exitCode).toBe(0)
    const sent = b.lines()
    expect(sent).toHaveLength(1)
    expect(sent[0]!.text).toContain("swap used 14.9 GB, up 10.1 GB since the run started at 4.9 GB")
  })

  test("a checker's line goes to its worker's lead", () => {
    const b = brake()
    b.run("cccccc-reviewer", `echo 12 > ${b.free}; sleep 1.5`)
    expect(b.lines().map((line) => line.to)).toEqual(["ops"])
  })

  test("a quiet run, and swap that grows under 10 GB, send nothing", () => {
    const b = brake()
    const run = b.run(
      "aaaaaa-worker",
      `sleep 0.3; echo 14000.00 > ${b.swap}; echo 21 > ${b.free}; sleep 1`,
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
