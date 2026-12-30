#!/usr/bin/env bun
// run-whole.sh on real systemd units, which run-whole.test.ts cannot reach, since the test sandbox hides the user bus: run it bare on Linux from a session, `bun tests/scripts/run-whole-proof.ts`. Its made-up script starts two servers on 127.0.0.1, one a plain child and one in a session of its own that ignores SIGTERM, as a stuck browser's daemon can, and it prints a line per check.
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const SCRIPT = join(import.meta.dir, "../../scripts/run-whole.sh")
const root = realpathSync(mkdtempSync(join(tmpdir(), "run-whole-proof-")))
const own = join(root, "scratchpad", "proof")
mkdirSync(own, { recursive: true })
const made = join(own, "made-up.ts")
writeFileSync(
  made,
  `import { appendFileSync, readFileSync } from "node:fs"
const [how, out] = process.argv.slice(2)
const server = 'if (process.argv[1]) process.on("SIGTERM", () => {}); const s = Bun.serve({ fetch: () => new Response("ok"), hostname: "127.0.0.1", port: 0 }); console.log(s.port)'
for (const detached of [false, true]) {
  const p = Bun.spawn([process.execPath, "-e", server, ...(detached ? ["stuck"] : [])], { detached, stdin: "ignore", stdout: "pipe" })
  const port = new TextDecoder().decode((await p.stdout.getReader().read()).value).trim()
  appendFileSync(out, p.pid + " " + port + "\\n")
}
const nice = Bun.spawnSync(["nice"]).stdout.toString().trim()
if (how === "limits") {
  const group = "/sys/fs/cgroup" + readFileSync("/proc/self/cgroup", "utf8").trim().split("::")[1]
  console.log(["memory.max", "memory.swap.max"].map((f) => readFileSync(group + "/" + f, "utf8").trim()).join(" "))
} else console.log(JSON.stringify([process.cwd(), nice, Object.entries({ ...process.env, DBUS_SESSION_BUS_ADDRESS: "", SHLVL: "", _: "" }).sort()]))
if (how === "throw") throw new Error("made-up fault")
if (how === "kill") process.kill(process.pid, "SIGKILL")
if (how === "wait") await Bun.sleep(30_000)
process.exit(how === "seven" ? 7 : 0)
`,
)
const env = {
  ...process.env,
  CLAUDE_CODE_SESSION_ID: "",
  MADE_UP: "a value with $HOME in it",
  PWD: own,
  PLAYGROUND_DATA_DIR: root,
}
const servers = (out: string) =>
  readFileSync(out, "utf8")
    .trim()
    .split("\n")
    .map((line) => line.split(" ").map(Number) as [number, number])
const up = async (out: string) => {
  const answers = servers(out).map(([, port]) =>
    fetch(`http://127.0.0.1:${port}`, { signal: AbortSignal.timeout(1000) }).then(
      (r) => r.ok,
      () => false,
    ),
  )
  return (await Promise.all(answers)).filter(Boolean).length
}
const start = (argv: string[], how: string, out: string, more: Record<string, string> = {}) => {
  const p = Bun.spawn([...argv, made, how, out], {
    cwd: own,
    env: { ...env, ...more },
    stderr: "ignore",
    stdout: "pipe",
  })
  return { p, said: new Response(p.stdout).text() }
}
let failed = 0
const check = (what: string, ok: boolean, got: unknown) => {
  if (!ok) failed++
  console.log(`${ok ? "PASS" : "FAIL"} ${what}: ${JSON.stringify(got)}`)
}

await Promise.all(
  ["normal", "seven", "throw", "kill"].map(async (how) => {
    const [bare, whole] = [join(own, `${how}.bare`), join(own, `${how}.whole`)]
    const direct = start(["nice", "-n", "3", process.execPath], how, bare)
    const code = await direct.p.exited
    const left = await up(bare)
    for (const [pid] of servers(bare)) process.kill(pid, "SIGKILL")
    const run = start(["nice", "-n", "3", SCRIPT, "proof"], how, whole)
    const same = await run.p.exited
    check(
      `${how}: a direct run leaves both servers, this one none`,
      left === 2 && (await up(whole)) === 0,
      {
        direct: left,
        whole: await up(whole),
      },
    )
    check(`${how}: the exit code is the direct run's`, code === same, [code, same])
    const seen = await run.said
    check(
      `${how}: so are its folder, priority, output and every variable, the desktop's own left out`,
      seen !== "" && seen === (await direct.said),
      seen.length,
    )
  }),
)

const limits = start([SCRIPT, "proof"], "limits", join(own, "limits"))
const held = (await limits.said).trim()
check("12 GB of memory at most, and no swap", held === `${12 * 1024 ** 3} 0`, held)

// each way a caller ends early, beside a run of the same name that goes on
const other = join(own, "other")
const beside = start([SCRIPT, "proof"], "wait", other)
const signals = ["SIGHUP", "SIGINT", "SIGKILL", "SIGTERM"] as const
const ready = async (out: string) => {
  const until = Date.now() + 20_000
  while (!(await Bun.file(out).exists()) || servers(out).length < 2) {
    if (Date.now() > until) throw new Error(`no two servers in ${out} after 20 seconds`)
    await Bun.sleep(100)
  }
}
await ready(other)
await Promise.all(
  signals.map(async (signal) => {
    const out = join(own, signal)
    const { p } = start([SCRIPT, "proof"], "wait", out)
    await ready(out)
    p.kill(signal)
    await p.exited
    for (let i = 0; i < 70 && (await up(out)) > 0; i++) await Bun.sleep(100)
    check(`${signal} of a caller ends its two servers`, (await up(out)) === 0, await up(out))
  }),
)
// a session's Claude process ends and its shell, this caller, lives on
const claude = Bun.spawn(["sleep", "60"])
const orphan = join(own, "orphan")
const after = start([SCRIPT, "proof"], "wait", orphan, { CLAUDE_PID: String(claude.pid) })
await ready(orphan)
const alive = await up(orphan)
claude.kill("SIGKILL")
for (let i = 0; i < 80 && (await up(orphan)) > 0; i++) await Bun.sleep(100)
check(
  "the end of the Claude session ends its two servers",
  alive === 2 && (await up(orphan)) === 0,
  { after: await up(orphan), before: alive },
)
await after.p.exited
check("a second run under the same name goes on", (await up(other)) === 2, await up(other))
beside.p.kill("SIGTERM")
for (let i = 0; i < 70 && (await up(other)) > 0; i++) await Bun.sleep(100)

rmSync(root, { force: true, recursive: true })
process.exit(failed ? 1 : 0)
