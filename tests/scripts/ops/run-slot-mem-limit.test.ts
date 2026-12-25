import { describe, expect, setDefaultTimeout, test } from "bun:test"
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs"
import { getPriority } from "node:os"
import { join } from "node:path"

import { procDir, procText } from "../fixtures/proc"
import { SCRIPT, machine, spawn, within } from "./run-slot-fake"

setDefaultTimeout(60_000)

const SCOPE = "/user.slice/run-test.scope"
const GIB_KB = 1024 * 1024
// a systemd-run that logs its argv, adds what systemd does to the command's env and execs the words after "--" in this process, as --scope does
const SYSTEMD_RUN = (log: string) => `#!/bin/bash
echo "$1 $2 $3 $4 $5 $6 $7" >> ${log}
while [ "$1" != -- ]; do shift; done
shift
INVOCATION_ID=from-systemd DBUS_SESSION_BUS_ADDRESS=from-systemd XDG_RUNTIME_DIR=from-systemd exec "$@"
`

// A Linux machine whose user scope is a plain folder: the launcher makes its groups and writes their files there, and the held command writes the readings the kernel would
const scoped = ({ totalKb = 128 * GIB_KB, systemdRun = SYSTEMD_RUN } = {}) => {
  const proc = procDir()
  writeFileSync(
    join(proc, "meminfo"),
    procText().meminfo!.replace(/^MemTotal:.*$/m, `MemTotal:       ${totalKb} kB`),
  )
  mkdirSync(join(proc, "self"))
  writeFileSync(join(proc, "self", "cgroup"), `0::${SCOPE}\n`)
  const scope = join(proc, "sys", "fs", "cgroup", SCOPE)
  mkdirSync(scope, { recursive: true })
  const m = machine({ load1: 2, load5: 2, proc })
  const calls = join(m.root, "systemd-run.log")
  writeFileSync(join(m.bin, "systemd-run"), systemdRun(calls))
  chmodSync(join(m.bin, "systemd-run"), 0o755)
  const env = (extra: Record<string, string> = {}) =>
    m.env({ XDG_RUNTIME_DIR: join(m.root, "runtime"), ...extra })
  const run = (script: string, extra: Record<string, string> = {}, stdin?: string) => {
    const p = Bun.spawnSync(["bash", SCRIPT, "worker-m", "--", "bash", "-c", script], {
      cwd: m.root,
      env: env({ MEMGROUP: join(scope, "run"), ...extra }),
      stdin: stdin === undefined ? "ignore" : Buffer.from(stdin),
    })
    return { code: p.exitCode, err: p.stderr.toString(), out: p.stdout.toString() }
  }
  const group = (file: string) => readFileSync(join(scope, "run", file), "utf8")
  const log = () => readFileSync(join(m.ops, "run-slot.runs.log"), "utf8")
  return { calls, env, group, log, m, proc, run, scope }
}

const UNLIMITED = /^run-slot\.sh: no memory limit is set on this run: .*$/gm

// A Mac's system python3 is 3.9, which reads the whole launcher before it runs any of it, and a CI python is newer: this parses it as 3.9 would, and names each quote a f-string repeats inside itself and each backslash inside its braces, which 3.12 alone allows
const PARSE_AS_39 = `
import ast, io, sys, tokenize
source = sys.stdin.read()
ast.parse(source, feature_version=(3, 9))
inside = []
for token in tokenize.generate_tokens(io.StringIO(source).readline):
    name = tokenize.tok_name[token.type]
    # a f-string's own text is a FSTRING_MIDDLE: every other token inside one is between its braces
    braced = len(inside) > (name in ("FSTRING_MIDDLE", "FSTRING_END"))
    if braced and "\\\\" in token.string:
        print(f"line {token.start[0]}: {token.line.strip()}")
    if name in ("STRING", "FSTRING_START"):
        quote = token.string.lstrip("rRbBuUfF")[0]
        if quote in inside:
            print(f"line {token.start[0]}: {token.line.strip()}")
        if name == "FSTRING_START":
            inside.append(quote)
    if name == "FSTRING_END":
        inside.pop()
`

const parsedAs39 = (source: string) => {
  const p = Bun.spawnSync(["python3", "-I", "-c", PARSE_AS_39], { stdin: Buffer.from(source) })
  return p.stdout.toString() + p.stderr.toString()
}

test("the launcher parses on Python 3.9", () => {
  const launcher = readFileSync(SCRIPT, "utf8").match(/^RUN_SLOT_LAUNCH='\n([\s\S]*?)^'$/m)![1]!
  expect(parsedAs39(launcher)).toBe("")
})

test.each([
  ["a quote repeated inside its f-string", 'x = f"{a["b"]}"\n'],
  ["a backslash inside an f-string's braces", "x = f\"{'\\n'.join(a)}\"\n"],
])("the 3.9 parse refuses %s", (_, source) => {
  expect(parsedAs39(source)).not.toBe("")
})

test("the 3.9 parse takes a backslash in a f-string's own text", () => {
  expect(parsedAs39('x = f"a\\n{b}\\n"\n')).toBe("")
})

describe.skipIf(process.platform !== "linux")("run-slot's memory limit", () => {
  test("the command runs in a sub-group with an eighth of the machine's memory, no swap and one kill for all", () => {
    const s = scoped()
    const run = s.run(
      'echo "$$"; cat; echo "$PPID"; nice; exit 3',
      { RUN_SLOT_NICE: "5" },
      "from stdin\n",
    )
    const [command, stdin, keeper, niceness] = run.out.trim().split("\n")
    expect(run.code).toBe(3)
    expect(Number(niceness)).toBe(Math.min(19, getPriority() + 5))
    expect(stdin).toBe("from stdin")
    expect(s.group("memory.max")).toBe(String(16 * 1024 ** 3))
    expect(s.group("memory.swap.max")).toBe("0")
    expect(s.group("memory.oom.group")).toBe("1")
    expect(readFileSync(join(s.scope, "cgroup.subtree_control"), "utf8")).toBe("+memory")
    expect(s.group("cgroup.procs")).toBe(command!)
    expect(readFileSync(join(s.scope, "keep", "cgroup.procs"), "utf8")).toBe(keeper!)
    expect(readFileSync(s.calls, "utf8")).toContain(
      "--user --scope --quiet --expand-environment=no -p Delegate=memory --",
    )
    expect(run.err).not.toMatch(UNLIMITED)
  })

  test("a machine with little memory gets 12 GB", () => {
    const s = scoped({ totalKb: 32 * GIB_KB })
    s.run("true")
    expect(s.log()).toMatch(/ peak worker-m \d+ peak=- limit=12288MB$/m)
  })

  test("the run's peak goes into the log beside its end line", () => {
    const s = scoped()
    s.run("echo 5368709120 > $MEMGROUP/memory.peak")
    expect(s.log()).toMatch(
      / peak worker-m (\d+) peak=5120MB limit=16384MB\n.* end worker-m \1 rc=0 /,
    )
  })

  test("RUN_SLOT_MEM_MAX sets the limit, and the log says it was set", () => {
    const s = scoped()
    s.run("true", { RUN_SLOT_MEM_MAX: "300" })
    expect(s.group("memory.max")).toBe(String(300 * 1024 ** 2))
    expect(s.log()).toMatch(/ peak worker-m \d+ peak=- limit=300MB override$/m)
  })

  test.each(["20G", "0"])("a RUN_SLOT_MEM_MAX of %s is no count of MB, said and left", (asked) => {
    const s = scoped()
    const run = s.run("true", { RUN_SLOT_MEM_MAX: asked })
    expect(run.code).toBe(0)
    expect(run.err).toContain(
      `RUN_SLOT_MEM_MAX=${asked} is no count of MB, so the limit is 16384 MB`,
    )
  })

  test("a run the limit ends fails, and says which run, its limit and what to do", () => {
    const s = scoped()
    const run = s.run('printf "oom 1\\noom_kill 5\\n" > $MEMGROUP/memory.events; kill -KILL $$', {
      RUN_SLOT_MEM_MAX: "300",
    })
    expect(run.code).toBe(137)
    expect(run.err).toMatch(
      /run-slot\.sh: the memory limit of 300 MB ended this whole run, worker-m pid \d+: bash -c .*RUN_SLOT_MEM_MAX=<MB> before run-slot\.sh/,
    )
    expect(s.log()).toMatch(
      / limit worker-m \d+ killed limit=300MB override, raise it with RUN_SLOT_MEM_MAX=<MB>: bash -c /,
    )
    expect(s.log()).toMatch(/ end worker-m \d+ rc=137 /)
  })

  test("a long command is cut at 120 characters where the limit names it", () => {
    const s = scoped()
    s.run(`printf "oom 1\\noom_kill 1\\n" > $MEMGROUP/memory.events; : ${"x".repeat(200)}`)
    const named = s.log().match(/ limit worker-m .*?: (bash -c .*)$/m)?.[1]
    expect(named).toHaveLength(123)
    expect(named).toEndWith("x...")
  })

  test.each([
    ["one for the whole machine", "oom 0\\noom_kill 1"],
    ["one after a limit that killed nothing", "oom 1\\noom_kill 0"],
  ])("a kill that is not the limit's, as %s, names no limit", (_, events) => {
    const s = scoped()
    const run = s.run(`printf "${events}\\n" > $MEMGROUP/memory.events; kill -KILL $$`)
    expect(run.code).toBe(137)
    expect(run.err).not.toContain("memory limit of")
    expect(s.log()).not.toContain(" limit worker-m ")
  })

  test("the command gets systemd's variables as its caller had them", () => {
    const s = scoped()
    const run = s.run(
      'echo "${INVOCATION_ID-none} ${DBUS_SESSION_BUS_ADDRESS-none} $XDG_RUNTIME_DIR"',
    )
    expect(run.out.trim()).toBe(`none none ${join(s.m.root, "runtime")}`)
  })

  test("a stop of the run ends the command, gives back the slot and still logs the peak", async () => {
    const s = scoped()
    const ready = join(s.m.root, "ready")
    const stopped = join(s.m.root, "stopped")
    const p = spawn(
      [
        "bash",
        SCRIPT,
        "worker-m",
        "--",
        "bash",
        "-c",
        `trap ': > ${stopped}; exit 0' TERM; : > ${ready}; while :; do /bin/sleep 0.1; done`,
      ],
      { cwd: s.m.root, env: s.env(), ops: s.m.ops },
    )
    await within(() => existsSync(ready), "the command", s.m)
    p.kill("SIGTERM")
    expect(await p.exited).toBe(143)
    expect(existsSync(stopped)).toBe(true)
    expect(existsSync(join(s.m.ops, "run-slot"))).toBe(false)
    expect(s.log()).toMatch(/ peak worker-m \d+ [\s\S]* end worker-m \d+ rc=143 /)
  })

  test("what the command leaves in its group is reaped", () => {
    const s = scoped()
    const run = s.run("/bin/sleep 30 > /dev/null 2>&1 & echo done")
    expect(run.code).toBe(0)
    expect(s.log()).toMatch(/ reap worker-m \d+ pid=\d+ .*sleep 30/)
  })

  test("a run-slot call inside the run runs at once in its slot and group", () => {
    const s = scoped()
    const run = s.run(`bash ${SCRIPT} worker-m -- echo inner`)
    expect(run.code).toBe(0)
    expect(run.out).toBe("inner\n")
    expect(run.err).toContain("runs at once in")
    // one scope, the outer run's
    expect(readFileSync(s.calls, "utf8").trim().split("\n")).toHaveLength(1)
  })

  test("a systemd-run that would refuse a second scope is asked for one alone", () => {
    const s = scoped({
      systemdRun: (log) =>
        SYSTEMD_RUN(log).replace("\n", `\n[ -e ${log} ] && { echo refused >&2; exit 1; }\n`),
    })
    const run = s.run("echo ran; exit 4")
    expect(run.out).toBe("ran\n")
    expect(run.code).toBe(4)
  })

  test("what systemd-run says as it makes the scope still reaches stderr", () => {
    const s = scoped({
      systemdRun: (log) => SYSTEMD_RUN(log).replace("\n", "\necho a-warning >&2\n"),
    })
    const run = s.run("true")
    expect(run.err).toContain("a-warning\n")
    expect(run.err).not.toMatch(UNLIMITED)
  })

  test("a stop while systemd-run still makes the scope never runs the command", async () => {
    const root = () => s.m.root
    const s = scoped({
      systemdRun: (log) => `#!/bin/bash\n: > ${log}\nexec /bin/sleep 30\n`,
    })
    const ran = join(root(), "ran")
    const p = spawn(["bash", SCRIPT, "worker-m", "--", "touch", ran], {
      cwd: root(),
      env: s.env(),
      ops: s.m.ops,
    })
    await within(() => existsSync(s.calls), "systemd-run", s.m)
    p.kill("SIGTERM")
    expect(await p.exited).toBe(143)
    expect(existsSync(ran)).toBe(false)
  })
})

describe("run-slot where no memory limit can be set", () => {
  const unlimited = (
    s: ReturnType<typeof scoped>,
    why: string,
    extra: Record<string, string> = {},
  ) => {
    const run = s.run("echo ran; exit 4", extra)
    expect(run.code).toBe(4)
    expect(run.out).toBe("ran\n")
    expect(run.err.match(UNLIMITED)).toEqual([
      `run-slot.sh: no memory limit is set on this run: ${process.platform === "linux" ? why : "only Linux has one"}`,
    ])
  }

  test("with no user bus, and a HOME that is not the account's", () => {
    const s = scoped()
    unlimited(s, "there is no user bus", { XDG_RUNTIME_DIR: "" })
    expect(existsSync(s.calls)).toBe(false)
  })

  // every program on PATH but systemd-run, linked into one folder
  test.skipIf(process.platform !== "linux")("on a machine with no systemd-run", () => {
    const s = scoped()
    rmSync(join(s.m.bin, "systemd-run"))
    const tools = join(s.m.root, "tools")
    mkdirSync(tools)
    const seen = new Set(["systemd-run"])
    for (const dir of process.env.PATH!.split(":").filter((dir) => existsSync(dir)))
      for (const name of readdirSync(dir).filter((name) => !seen.has(name))) {
        seen.add(name)
        symlinkSync(join(dir, name), join(tools, name))
      }
    unlimited(s, "systemd-run made no scope (No such file or directory)", {
      PATH: `${s.m.bin}:${tools}`,
    })
  })

  test("where the memory of the machine cannot be read", () => {
    const s = scoped()
    writeFileSync(join(s.proc, "meminfo"), "MemFree: 1 kB\n")
    unlimited(s, "the memory of this machine could not be read")
  })

  // the group's own procs file is a folder by the time keep forks: keep waits on the FIFO until it is
  test.skipIf(process.platform !== "linux")("where its group takes no process", () => {
    const s = scoped({
      systemdRun: (log) =>
        SYSTEMD_RUN(log).replace(
          "\n",
          `\nG=$(dirname ${log})/proc-scope\nmkfifo "$G/cgroup.subtree_control"\n( until [ -d "$G/run" ]; do /bin/sleep 0.01; done; mkdir "$G/run/cgroup.procs"; cat "$G/cgroup.subtree_control" ) > /dev/null 2>&1 &\n`,
        ),
    })
    symlinkSync(s.scope, join(s.m.root, "proc-scope"))
    unlimited(s, "its group took no process (Is a directory)")
  })

  test("with a log that cannot be written", () => {
    const s = scoped()
    mkdirSync(join(s.m.ops, "run-slot.runs.log"))
    const run = s.run("echo ran; exit 4")
    expect(run.out).toBe("ran\n")
    expect(run.code).toBe(4)
    expect(run.err).not.toContain("Traceback")
  })

  test("where systemd-run makes no scope", () => {
    const s = scoped({
      systemdRun: () =>
        `#!/bin/bash\necho "Failed to connect to bus: No medium found" >&2\nexit 1\n`,
    })
    unlimited(s, "systemd-run made no scope (Failed to connect to bus: No medium found)")
  })

  test.skipIf(process.platform !== "linux")("where a stop still ends the command", async () => {
    const s = scoped({ systemdRun: () => `#!/bin/bash\nexit 1\n` })
    const ready = join(s.m.root, "ready")
    const stopped = join(s.m.root, "stopped")
    // 10 s at most, so a stop that never reaches it reads as a failure and no hang
    const command = `trap ': > ${stopped}; exit 0' TERM; : > ${ready}; for i in {1..100}; do /bin/sleep 0.1; done`
    const p = spawn(["bash", SCRIPT, "worker-m", "--", "bash", "-c", command], {
      cwd: s.m.root,
      env: s.env(),
      ops: s.m.ops,
    })
    await within(() => existsSync(ready), "the command", s.m)
    p.kill("SIGTERM")
    expect(await p.exited).toBe(143)
    expect(existsSync(stopped)).toBe(true)
  })

  test.skipIf(process.platform !== "linux")("where its group cannot be made", () => {
    const s = scoped()
    writeFileSync(join(s.scope, "keep"), "")
    const run = s.run("echo ran")
    expect(run.out).toBe("ran\n")
    expect(run.err.match(UNLIMITED)?.[0]).toContain("its group could not be made")
  })
})
