#!/usr/bin/env bun
// The memory limit on a real user scope, which run-slot-mem-limit.test.ts cannot reach, since the test sandbox hides the user bus: run it bare on Linux from a session, `bun tests/scripts/ops/run-slot-mem-limit-proof.ts`. It runs this checkout's run-slot.sh in a scratch ops folder with a 300 MB limit, and prints a line per check.
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const SCRIPT = join(import.meta.dir, "../../../scripts/ops/run-slot.sh")
const root = mkdtempSync(join(tmpdir(), "run-slot-proof-"))
const ops = join(root, "ops")
mkdirSync(ops)
const env = {
  ...process.env,
  PLAYGROUND_DATA_DIR: root,
  RUN_SLOT_MEM_MAX: "300",
  RUN_SLOT_OPS: ops,
}
const HOG = `python3 -I -c 'import time
held = []
for _ in range(30):
    held.append(bytearray(b"x") * (20 << 20))
    time.sleep(0.05)'`
const GROUP = "cut -d: -f3 /proc/self/cgroup"

const run = (script: string, stdin = "") => {
  const p = Bun.spawnSync(["bash", SCRIPT, "proof", "--", "bash", "-c", script], {
    cwd: root,
    env,
    stdin: Buffer.from(stdin),
  })
  return { code: p.exitCode, err: p.stderr.toString(), out: p.stdout.toString() }
}
const log = () => readFileSync(join(ops, "run-slot.runs.log"), "utf8")
let failed = 0
const check = (what: string, ok: boolean, got: unknown) => {
  if (!ok) failed++
  console.log(`${ok ? "PASS" : "FAIL"} ${what}${ok ? "" : `: ${JSON.stringify(got)}`}`)
}

const pass = run("cat", "from stdin")
check("a small run reads its stdin and exits 0", pass.code === 0 && pass.out === "from stdin", pass)
check(
  "its peak is in the log",
  / peak proof \d+ peak=\d+MB limit=300MB override$/m.test(log()),
  log(),
)

const bad = run("exit 7")
check("a failing command keeps its exit code", bad.code === 7, bad)

// the controllers the run's scope has beside it: cpu there would let a run weigh as much as every session together, whatever its nice
const beside = run(
  `cat "/sys/fs/cgroup$(dirname "$(dirname "$(${GROUP})")")/cgroup.subtree_control"`,
)
check(
  "no cpu controller is on beside the run",
  /\bmemory\b/.test(beside.out) && !/\bcpu\b/.test(beside.out),
  beside,
)

const bystander = Bun.spawn(["sleep", "60"])
const over = run(`(sleep 3; echo SIBLING-ALIVE) & ${HOG}; echo PARENT-ALIVE`)
check("a run past the limit fails with 137", over.code === 137, over)
check("every process of it ended", !over.out.includes("ALIVE"), over.out)
check(
  "one line names the limit and what to do",
  over.err.includes("the memory limit of 300 MB ended this whole run"),
  over.err,
)
check(
  "the log says so",
  / limit proof \d+ killed limit=300MB override, raise it with RUN_SLOT_MEM_MAX=<MB>: /m.test(
    log(),
  ),
  log(),
)
// the spawnSync above blocked the loop, which has to turn once to see an exit
await Bun.sleep(100)
check(
  "a process outside the run lives",
  bystander.exitCode === null && !bystander.killed,
  bystander.exitCode,
)
bystander.kill()

const nested = run(`${GROUP}; bash ${SCRIPT} proof --model-bound -- bash -c '${GROUP}'`)
const [outer, inner] = nested.out.trim().split("\n")
check(
  "a run of its own lane inside gets a scope of its own",
  nested.code === 0 && !!inner && inner.endsWith(".scope/run") && inner !== outer,
  nested,
)

const stopped = Bun.spawn(["bash", SCRIPT, "proof", "--", "bash", "-c", "echo up; sleep 30"], {
  cwd: root,
  env,
  stderr: "ignore",
  stdout: "pipe",
})
await stopped.stdout.getReader().read()
stopped.kill("SIGTERM")
check("a stop of the run ends it with 143", (await stopped.exited) === 143, stopped.exitCode)
check("its slot is given back", !Bun.spawnSync(["test", "-e", join(ops, "run-slot")]).success, ops)

rmSync(root, { force: true, recursive: true })
process.exit(failed ? 1 : 0)
