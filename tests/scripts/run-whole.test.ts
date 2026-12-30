import { afterAll, describe, expect, test } from "bun:test"
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { check } from "../../scripts/hooks/guards"

const SCRIPT = join(import.meta.dir, "../../scripts/run-whole.sh")
const ME = "a1b2c3-tester"
const root = realpathSync(mkdtempSync(join(tmpdir(), "run-whole-")))
afterAll(() => rmSync(root, { force: true, recursive: true }))

const data = join(root, "data")
const own = join(data, "scratchpad", ME)
const bin = join(root, "bin")
const config = join(root, "claude")
const log = join(root, "calls.log")
const ran = join(root, "ran")
for (const dir of [
  bin,
  own,
  join(config, "sessions"),
  join(data, "scratch", ME),
  join(data, "scratchpad", "z9y8x7-tester"),
])
  mkdirSync(dir, { recursive: true })
const tool = (name: string, text: string) => {
  writeFileSync(join(bin, name), `#!/bin/bash\n${text}\n`)
  chmodSync(join(bin, name), 0o755)
}
// a systemd-run stand-in, since the sandbox hides the user bus: it logs its words, runs what follows its "--" and logs that pid; run-whole-proof.ts has the real one
tool(
  "systemd-run",
  `printf 'run %s\\n' "$*" >> ${log}; while [ "$1" != -- ]; do shift; done; shift; "$@" & echo "pid $!" >> ${log}; wait $!`,
)

const file = (path: string, text = `await Bun.write(${JSON.stringify(ran)}, "ran")`) => {
  writeFileSync(path, text)
  return path
}
const env = (extra: Record<string, string> = {}): Record<string, string | undefined> => ({
  ...process.env,
  CLAUDE_CODE_SESSION_ID: "",
  CLAUDE_CONFIG_DIR: config,
  PATH: `${bin}:${process.env.PATH}`,
  PLAYGROUND_DATA_DIR: data,
  ...extra,
})
const run = (args: string[], extra: Record<string, string> = {}) => {
  rmSync(log, { force: true })
  rmSync(ran, { force: true })
  const p = Bun.spawnSync(["/bin/bash", SCRIPT, ...args], { cwd: root, env: env(extra) })
  const calls = existsSync(log) ? readFileSync(log, "utf8") : ""
  return { calls, code: p.exitCode, err: p.stderr.toString(), out: p.stdout.toString() }
}

test("with no systemd it says so in one line and does not run the script", () => {
  const bare = join(root, "bare")
  mkdirSync(bare)
  const got = run([ME, file(join(own, "a.ts"))], { PATH: bare })
  expect(got.code).toBe(1)
  expect(got.err).toMatch(/^run-whole\.sh: this machine has no systemd, .* it was not run\n$/)
  expect(existsSync(ran)).toBe(false)
})

describe.skipIf(process.platform !== "linux")("run-whole.sh", () => {
  test("it takes a .ts file in the session's own scratch folders and nothing else", () => {
    const theirs = file(join(data, "scratchpad", "z9y8x7-tester", "a.ts"))
    const outside = file(join(root, "outside.ts"))
    const link = join(own, "link.ts")
    symlinkSync(outside, link)
    mkdirSync(join(own, "folder.ts"))
    const good = file(join(own, "a.ts"))
    for (const args of [
      [],
      [ME],
      ["", good],
      ["../x", good],
      ["-x", good],
      [ME, "echo hi"],
      [ME, join(own, "gone.ts")],
      [ME, file(join(own, "a.sh"))],
      [ME, join(own, "folder.ts")],
      [ME, theirs],
      [ME, outside],
      [ME, link],
      [ME, join(own, "..", "z9y8x7-tester", "a.ts")],
    ]) {
      const got = run(args)
      expect([args, got.code, got.calls]).toEqual([args, 1, ""])
      expect(got.err).toStartWith("run-whole.sh: ")
      expect(existsSync(ran)).toBe(false)
    }
    for (const path of [good, file(join(data, "scratch", ME, "b.ts"))]) {
      expect(run([ME, path]).code).toBe(0)
      expect(existsSync(ran)).toBe(true)
    }
  })

  test("the name is the session's own where its launch gives one, whatever the caller writes", () => {
    const row = (sessionId: string, name: string, pid: number) =>
      writeFileSync(
        join(config, "sessions", `${pid}.json`),
        JSON.stringify({ name, pid, sessionId }),
      )
    row("sess-me", ME, process.pid)
    const theirs = file(join(data, "scratchpad", "z9y8x7-tester", "a.ts"))
    const got = run(["z9y8x7-tester", theirs], { CLAUDE_CODE_SESSION_ID: "sess-me" })
    expect([got.code, got.calls]).toEqual([1, ""])
    expect(got.err).toBe(`run-whole.sh: this session is ${ME}, not z9y8x7-tester\n`)
    expect(existsSync(ran)).toBe(false)
    const mine = file(join(own, "a.ts"))
    expect(run([ME, mine], { CLAUDE_CODE_SESSION_ID: "sess-me" }).code).toBe(0)
    expect(run([ME, mine], { CLAUDE_CODE_SESSION_ID: "sess-unknown" }).code).toBe(0)
  })

  test("the script sees its words, folder and variables, and gives its output and exit code", () => {
    const path = file(
      join(own, "see.ts"),
      `console.log(JSON.stringify([process.cwd(), process.env.HOME, process.env.PATH, process.env.MADE_UP, process.argv.slice(2)])); console.error("to stderr"); process.exit(7)`,
    )
    const extra = { MADE_UP: "a value  with $HOME in it" }
    const words = ["two  words", "$HOME", "--unit=x"]
    const got = run([ME, path, ...words], extra)
    const { HOME, PATH } = env()
    expect(JSON.parse(got.out)).toEqual([root, HOME, PATH, extra.MADE_UP, words])
    expect(got.err).toContain("to stderr")
    expect(got.code).toBe(7)
  })

  test("each variable goes by its name alone, so no value is on a command line", () => {
    const { calls } = run([ME, file(join(own, "a.ts"))], { MADE_UP: "kept-off-the-line" })
    expect(calls).toContain(" --setenv=MADE_UP ")
    expect(calls).toContain(" --setenv=PATH ")
    expect(calls).not.toMatch(/--setenv=\w+=/)
    expect(calls).not.toContain("kept-off-the-line")
  })

  test("the end of a caller, a SIGKILL too, ends its own unit alone, and two runs share no unit", async () => {
    const path = file(join(own, "wait.ts"), "console.log('up'); await Bun.sleep(10_000)")
    const start = async () => {
      rmSync(log, { force: true })
      const p = Bun.spawn(["/bin/bash", SCRIPT, ME, path], {
        cwd: root,
        env: env(),
        stdout: "pipe",
      })
      await p.stdout.getReader().read()
      const calls = readFileSync(log, "utf8")
      const unit = / --unit=(\S+)/.exec(calls)![1]!
      return { main: Number(/^pid (\d+)$/m.exec(calls)![1]), p, unit }
    }
    const runs = async (pid: number) => {
      for (let i = 0; i < 50 && existsSync(`/proc/${pid}`); i++) await Bun.sleep(100)
      return existsSync(`/proc/${pid}`)
    }
    const first = await start()
    const second = await start()
    expect(first.unit).not.toBe(second.unit)
    for (const { p, unit } of [first, second]) expect(unit).toStartWith(`${ME}-${p.pid}-`)
    first.p.kill("SIGKILL")
    expect(await runs(first.main)).toBe(false)
    expect(existsSync(`/proc/${second.main}`)).toBe(true)
    second.p.kill("SIGTERM")
    expect(await runs(second.main)).toBe(false)
  })

  test("the guards answer a call through it as they answer the direct call", async () => {
    const path = file(join(own, "a.ts"))
    const ask = (command: string, role: string) =>
      check(
        JSON.stringify({
          cwd: root,
          hook_event_name: "PreToolUse",
          session_id: "x",
          tool_input: { command },
          tool_name: "Bash",
        }),
        { ...env(), PLAYGROUND_ROLE: role },
      )
    const pair = (role: string) =>
      Promise.all([ask(`bun ${path}`, role), ask(`${SCRIPT} ${ME} ${path}`, role)])
    expect(await pair("worker")).toEqual([undefined, undefined])
    // a reviewer whose row names no PR runs no code
    expect(await pair("reviewer")).toEqual([expect.any(String), expect.any(String)])
  })
})
