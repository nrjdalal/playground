#!/usr/bin/env bun
// The new-user gate: a fresh scratch HOME installs Playground at a given sha the way `curl | bash` does, then each step a new user meets is checked in turn, printed PASS, FAIL or INCONCLUSIVE and screenshotted; it exits 1 when any step does not pass, and 3 with no box made when this machine's load stays over the refuse line (afterRoom).
// Usage: bun run gate:new-user <tag|sha> [--box <parent dir>] [--keep] [--pr <n>] [--slot <name>], or --clean <box> [--keep], which stops what a left box still runs and, without --keep, removes it; one run holds the box port at a time (lock.ts), a second waiting for it; --pr posts the run's verdict on PR n, which pr-merge's new-user gate reads; --slot waits for the load first and then runs the box in a run slot taken as <name> (gated). The box (makeBox's /tmp/pg-gate-<sha7>-<random> unless --box names its folder, short since herdr's socket path must fit 104 bytes) holds the HOME, the stand-ins, a bare source repo and the screenshots.
import {
  chmodSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs"
import { homedir } from "node:os"
import { basename, dirname, join, resolve } from "node:path"

import { dataDir } from "@packages/env/data-dir"
import { makeScratch, removeScratch } from "@packages/safe-delete"
import { gateSettings, SCHEMA_VERSION } from "@packages/settings"

import { networkChangedWait } from "../agent-browser-retry"
import { boxEnv } from "../box-env"
import { procSource, type SysctlName, sysctlOf } from "../ops-machine/readings"
import { gateLine, type GateWord } from "../pr-merge/ship-lines"
import { onStop } from "../pr-merge/stop"
import { BOX_LABEL } from "./docker"
import { withGateLock } from "./lock"
import {
  alphaChange,
  type AlphaReading,
  CouldNotAct,
  followsChange,
  type FollowsReading,
  installChange,
  type InstallReading,
  type Proof,
  prove,
  routeChange,
  scriptsChange,
  type ScriptsReading,
  usageChange,
} from "./proof"
import { stubs, usageReading } from "./stubs"

const REPO = resolve(import.meta.dir, "../../../..")
const PROXY_PORT = "14155"
const PORTLESS = join(REPO, "node_modules", ".bin", "portless")
export const INSTALL_LIMIT_S = 1200
const ROUTE_WAIT_MS = 180_000
const SCRIPTS_WAIT_MS = 150_000
const USAGE_WAIT_MS = 60_000
const ROOM_WAIT_MS = 600_000
// The refuse line, as a share of the cores: the ship runs measured between the wait line and this one passed every step, so only a load over it means the run would measure this machine.
const REFUSE_SHARE = 1.25
// How long step 3 waits for the page to show first run or Alpha, past the spinner it opens on.
const FIRST_RUN_WAIT_MS = 60_000
// The waits steps 5 to 7 add for their own actions: up.py's pass, a job to stop, one to beat again, its red row to show, and the supervisor's 30s look at main.
const UP_WAIT_MS = 45_000
// up.py's START_WINDOW, 10s, and a second over: it keeps a start this recent as another pass's, so an ask inside it can start nothing.
const START_WINDOW_MS = 11_000
const STOP_WAIT_MS = 10_000
const BEAT_WAIT_MS = 45_000
const RED_WAIT_MS = 45_000
const MOVE_WAIT_MS = 75_000
// The job steps 5 and 6 restart, by its name in jobs.json and its row's under Scripts.
const USAGE_JOB = "ops-usage"
const USAGE_SCRIPT = "Claude usage readings"
// The 5-hour window's used percent step 5 writes over usageReading's.
const NEW_FIVE_HOUR = 37
// The exit of a run the load held, apart from a failed step's or spawn's 1 and a refused run's 2 (its usage, its start inside run-slot, its missing zsh, its sha, its checkout, its stand-ins or the lock).
export const LOAD_EXIT = 3
// The exit of the copy in a slot that found another gate run's lock held, so the run that started it waits for that lock outside again.
export const LOCK_EXIT = 4
// Set by a run on the copy of itself it starts through run-slot, and by nothing else, so a run someone starts inside run-slot is told apart from it.
const COPY_ENV = "PLAYGROUND_GATE_COPY"
// The box's PLAYGROUND_LOAD_MULT: the gate checks what a new user meets on a quiet Mac, so spawn.sh's load gate in the box allows this many times the cores and the host's other sessions never hold a start; its memory and usage gates stay as they are.
export const BOX_LOAD_MULT = 10

// A step is inconclusive when it failed while spawn.sh's capacity gate refused a start, or when its own action could not run with the load over the refuse line, since each reads this machine, not the build.
export type Step = {
  detail: string
  inconclusive?: boolean
  name: string
  ok: boolean
  shot?: string
}

// The steps main checks, in order, so a run that stopped short of its last one is no pass.
export const STEP_COUNT = 7

// Pure: a run's word, FAIL for a step reading FAIL or a run that stopped short, else INCONCLUSIVE when a step was, else PASS.
const gateWord = (steps: Step[]): GateWord =>
  steps.length < STEP_COUNT || steps.some((s) => !s.ok && !s.inconclusive)
    ? "FAIL"
    : steps.some((s) => s.inconclusive)
      ? "INCONCLUSIVE"
      : "PASS"

// Pure: the exit of a run whose box was made, 0 when every step passed and its verdict posted, else 1, an INCONCLUSIVE step's too, since LOAD_EXIT means no box ran.
export const boxExit = (steps: Step[], postFailed: boolean): number =>
  steps.every((s) => s.ok) && !postFailed ? 0 : 1

// Pure: the gate's last line, which ship:merge reads in the ship PR's body: PASS only for a run whose every step passed.
export const resultLine = (sha: string, steps: Step[]): string => gateLine(sha, gateWord(steps))

// Pure: the verdict --pr posts on a PR, which pr-merge's new-user gate reads at the head: the word resultLine reads, then the count, each step that did not pass, and each step that passed with a `no shot:` shot named by its reason.
// A run whose spawn could not start (spawnOrFault) reads INCONCLUSIVE with that fault, since it reads this machine, not the build.
export const verdictLine = (sha: string, steps: Step[], fault?: string): string => {
  if (fault) return `## NewUserGate · INCONCLUSIVE at ${sha.slice(0, 7)} · ${fault}`
  const short = steps.length < STEP_COUNT
  const unsure = steps.filter((s) => s.inconclusive).length
  const word = gateWord(steps)
  const why = [
    `${steps.filter((s) => s.ok).length} of ${STEP_COUNT} passed${unsure ? `, ${unsure} inconclusive` : ""}`,
    ...steps.flatMap((s, i) =>
      s.ok ? [] : [`${i + 1}. ${s.name}${s.detail ? `: ${s.detail.replace(/\s+/g, " ")}` : ""}`],
    ),
    ...steps.flatMap((s, i) =>
      s.ok && s.shot && s.shot.startsWith("no shot: ")
        ? [
            `${i + 1}. ${s.name}: no shot (${s.shot.replace(/^no shot: /, "").replace(/\s+/g, " ")})`,
          ]
        : [],
    ),
    ...(short ? [`stopped after ${steps.length} of ${STEP_COUNT} steps`] : []),
  ]
  return `## NewUserGate · ${word} at ${sha.slice(0, 7)} · ${why.join("; ")}`
}

// Writes the verdict to a file in dir and returns the gh call that posts it, the file named by its literal path, since the comment hooks read a body from a file.
export const verdictPost = (n: number, line: string, dir: string): string[] => {
  const file = join(dir, `new-user-verdict-${n}.md`)
  writeFileSync(file, `${line}\n`)
  return ["gh", "pr", "comment", String(n), "--body-file", file]
}

// Pure: the report a run prints, a PASS, FAIL or INCONCLUSIVE line per step with its detail and any shot it could not take, then the count.
export const report = (steps: Step[]): string => {
  const unsure = steps.filter((s) => s.inconclusive).length
  return [
    ...steps.map(
      (s, i) =>
        `${s.ok ? "PASS" : s.inconclusive ? "INCONCLUSIVE" : "FAIL"} ${i + 1}. ${s.name}${s.detail ? `: ${s.detail}` : ""}${s.shot?.startsWith("no shot: ") ? ` (${s.shot})` : ""}`,
    ),
    `${steps.filter((s) => s.ok).length} of ${steps.length} passed${unsure ? `, ${unsure} inconclusive` : ""}`,
  ].join("\n")
}

// Pure: each start spawn.sh's capacity gate refused at or after since, from the lines of its capacity.jsonl, as `<gate> gate: <its words>`.
export const capacityRefusals = (log: string, since: string): string[] =>
  log.split("\n").flatMap((line) => {
    try {
      const row = JSON.parse(line) as {
        at?: unknown
        detail?: unknown
        gate?: unknown
        verdict?: unknown
      }
      return row.verdict === "refused" && typeof row.at === "string" && row.at >= since
        ? [`${row.gate} gate: ${row.detail}`]
        : []
    } catch {
      return []
    }
  })

// A second-precision UTC time, as capacity.jsonl writes its rows' at.
const isoNow = () => `${new Date().toISOString().slice(0, 19)}Z`

// Pure: the words the dispatcher row's usage says to a screen reader, or null when it shows no reading.
export const usageWords = (text: string): string | null => {
  const words = /Claude usage: ([^\n]+)/.exec(text)?.[1]?.trim() ?? null
  if (!words) return null
  return /^(Could not be read|No usage windows read|Not read yet|Sampling has stopped)$/.test(words)
    ? null
    : words
}

// Pure: the reading the install's own job shows before step 5 acts; none is the build's fault, so it throws here, before a stop that finds no job could read as the gate's own.
export const firstUsage = (words: string | null): string => {
  if (words === null)
    throw new Error("no usage reading on the dispatcher's row from the install's own job")
  return words
}

// Pure: the finish list's "Left for you" lines from install.sh's output, empty when it left nothing.
export const leftForYou = (out: string): string[] => {
  const at = out.lastIndexOf("Left for you:")
  if (at < 0) return []
  return out
    .slice(at)
    .split("\n")
    .slice(1)
    .filter((line) => line.startsWith("  - "))
    .map((line) => line.slice(4))
}

// Pure: the box's .zshenv and .zprofile. Every zsh the stack's jobs start reads .zshenv, and a login one has path_helper reorder PATH after it, so .zprofile puts the stand-ins first again; a Claude account's profile read and ops-usage's probe go to a closed loopback port and ops-usage's stored-login reads to the box's usage reading, so no made-up token leaves the Mac; and spawn.sh's load gate takes BOX_LOAD_MULT.
export const zshStartup = (box: string): string =>
  `export PATH="${join(box, "stubs")}:$PATH"\nexport PLAYGROUND_PROFILE_URL=http://127.0.0.1:9/profile\nexport PLAYGROUND_PROBE_URL=http://127.0.0.1:9/v1/messages\nexport PLAYGROUND_LOAD_MULT=${BOX_LOAD_MULT}\nexport PLAYGROUND_USAGE_API=file://${join(box, "usage-api")}\n`

// Each stand-in that the box's zsh, plain and login, finds anywhere but the box's stubs folder, as `mode name path`; a job the box starts runs in one of the two, so an empty list means none of them reaches the real binary.
export const strayStandIns = (box: string, home: string, names: string[]): string[] =>
  ["-c", "-lc"].flatMap((mode) =>
    Bun.spawnSync(
      ["zsh", mode, `for n in ${names.join(" ")}; do print -r -- "$n $(whence -p $n)"; done`],
      { env: { HOME: home, PATH: "/usr/bin:/bin:/usr/sbin:/sbin" }, stderr: "ignore" },
    )
      .stdout.toString()
      .split("\n")
      .filter(Boolean)
      .filter((line) => !line.slice(line.indexOf(" ") + 1).startsWith(`${join(box, "stubs")}/`))
      .map((line) => `${mode} ${line}`),
  )

// Pure: whether a page's text shows the sidebar's Scripts group, whose header reads the word and its count.
export const scriptsGroup = (text: string): boolean =>
  text.split("\n").some((line) => /^Scripts(\s*\d+)?$/.test(line.trim()))

// A program missing from PATH reads as exit 127 with its error, never a throw, so a finally's later steps (the box's clean) still run.
export const run = (
  argv: string[],
  opts: { cwd?: string; env?: Record<string, string>; timeout?: number } = {},
) => {
  try {
    const out = Bun.spawnSync(argv, {
      cwd: opts.cwd,
      env: opts.env,
      stderr: "pipe",
      stdout: "pipe",
      timeout: opts.timeout,
    })
    return { code: out.exitCode, err: out.stderr.toString(), out: out.stdout.toString() }
  } catch (error) {
    return { code: 127, err: error instanceof Error ? error.message : String(error), out: "" }
  }
}

const realBin = (name: string) => {
  const found = Bun.which(name)
  if (!found) throw new Error(`${name} is not on PATH`)
  return found
}

// The box's tools folder on its PATH: this host's uv linked alone, as a Mac's /opt/homebrew/bin gives it, so install.sh's uv step finds it and downloads nothing; its own folder (~/.local/bin on Linux) can hold other real programs.
export const hostTools = (box: string, uv: string | null): string => {
  const tools = join(box, "tools")
  mkdirSync(tools, { recursive: true })
  if (uv) symlinkSync(uv, join(tools, "uv"))
  return tools
}

// The box's PATH: the stand-ins first, then tools (hostTools' folder), the host's bun, node and docker, and the system's folders.
export const boxPath = (box: string, tools: string): string => {
  const node = dirname(
    Bun.spawnSync(["realpath", realBin("node")])
      .stdout.toString()
      .trim(),
  )
  return [
    join(box, "stubs"),
    tools,
    join(homedir(), ".bun", "bin"),
    node,
    dirname(realBin("docker")),
    "/opt/homebrew/bin",
    "/usr/bin",
    "/bin",
    "/usr/sbin",
    "/sbin",
  ].join(":")
}

// A box for sha: a scratch folder in parent named pg-gate-<sha7>-<random>, which dropBox alone removes.
export const makeBox = (sha: string, parent = "/tmp") =>
  makeScratch(`pg-gate-${sha.slice(0, 7)}-`, parent)

// Removes a box makeBox made, or leaves it and says why, false then.
export const dropBox = (box: string) => {
  const refused = removeScratch(box, dirname(box))
  if (refused) console.error(`gate: ${refused}`)
  return !refused
}

// The made-up stored login where the box's security reads it: the stand-in's Keychain file on a Mac, and on Linux, where install links Playground's own security first on PATH, Claude's ~/.claude/.credentials.json (packages/scripts/src/security/cli.ts).
export const plantLogin = (box: string, home: string, reading: ReturnType<typeof usageReading>) => {
  writeFileSync(join(box, "keychain"), reading.keychain)
  mkdirSync(join(home, ".claude"), { recursive: true })
  writeFileSync(join(home, ".claude", ".credentials.json"), reading.credentials, { mode: 0o600 })
}

// A box at sha: the HOME, the stand-ins first on PATH, a bare source.git holding sha as pinned and as main, as a ship leaves it, beside origin's canary (HEAD main, as GitHub's), its clone at HOME/playground where install.sh finds it, and the box's own portless proxy on a high port with no TLS, so the box's stack never routes through this Mac's proxy.
const prep = (box: string, sha: string) => {
  const home = join(box, "h")
  mkdirSync(join(box, "stubs"), { recursive: true })
  mkdirSync(join(box, "shots"), { recursive: true })
  mkdirSync(home, { recursive: true })
  for (const [name, text] of Object.entries(
    stubs(box, realBin("bunx"), realBin("curl"), realBin("docker")),
  )) {
    writeFileSync(join(box, "stubs", name), text)
    chmodSync(join(box, "stubs", name), 0o755)
  }
  writeFileSync(join(box, "tty"), "y\n")
  for (const rc of [".zshenv", ".zprofile"]) writeFileSync(join(home, rc), zshStartup(box))
  writeFileSync(join(box, "proxy-up"), "")
  const path = boxPath(box, hostTools(box, Bun.which("uv")))
  run(["git", "fetch", "-q", "origin"], { cwd: REPO })
  run(["git", "init", "-q", "--bare", join(box, "source.git")])
  // a push into the box runs its receive side's maintenance --auto --detach, whose commit-graph write races the clone's hardlinks below; the repo's own config turns it off, since the receive side drops the pusher's -c
  run(["git", "-C", join(box, "source.git"), "config", "maintenance.auto", "false"])
  const pushed = run(
    [
      "git",
      "push",
      "-q",
      "--no-verify",
      join(box, "source.git"),
      `${sha}:refs/heads/pinned`,
      `${sha}:refs/heads/main`,
      "refs/remotes/origin/canary:refs/heads/canary",
    ],
    { cwd: REPO },
  )
  if (pushed.code !== 0) throw new Error(`could not push ${sha} into the box: ${pushed.err.trim()}`)
  run(["git", "-C", join(box, "source.git"), "symbolic-ref", "HEAD", "refs/heads/main"])
  const cloned = run([
    "git",
    "clone",
    "-q",
    "-b",
    "pinned",
    join(box, "source.git"),
    join(home, "playground"),
  ])
  if (cloned.code !== 0) throw new Error(`could not clone ${sha} in the box: ${cloned.err.trim()}`)
  // the made-up stored login goes in only where ops-usage reads PLAYGROUND_USAGE_API, since an older run.py would send it to Claude's usage read
  const usageJob = join(home, "playground", "scripts", "ops", "usage", "run.py")
  if (existsSync(usageJob) && readFileSync(usageJob, "utf8").includes("PLAYGROUND_USAGE_API")) {
    const reading = usageReading(process.env.USER ?? "", Date.now())
    plantLogin(box, home, reading)
    mkdirSync(join(box, "usage-api"))
    writeFileSync(join(box, "usage-api", "profile"), JSON.stringify(reading.profile))
    writeFileSync(join(box, "usage-api", "usage"), JSON.stringify(reading.usage))
  }
  const proxy = run([PORTLESS, "proxy", "start", "-p", PROXY_PORT, "--no-tls"], {
    env: boxEnv(home, { PORTLESS_SYNC_HOSTS: "0" }),
  })
  if (proxy.code !== 0)
    throw new Error(`the box's portless proxy did not start: ${proxy.err.trim()}`)
  return { home, path }
}

// install.sh's whole env in the box: the box's HOME and the test sandbox's stand-ins for the terminal, Homebrew and portless's service, with no INSTALL_OS, so install.sh takes this host's from uname as a new user's run does.
export const installEnv = (box: string, home: string, path: string): Record<string, string> => ({
  BUN_INSTALL_CACHE_DIR: join(homedir(), ".bun", "install", "cache"),
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_TERMINAL_PROMPT: "0",
  HOME: home,
  INSTALL_BREW_PREFIXES: "",
  INSTALL_PORTLESS_PLIST: join(box, "plist"),
  INSTALL_PROXY_UP: join(box, "proxy-up"),
  INSTALL_TTY: join(box, "tty"),
  LOGNAME: process.env.USER ?? "",
  PATH: path,
  PLAYGROUND_LOAD_MULT: String(BOX_LOAD_MULT),
  PORTLESS_SYNC_HOSTS: "0",
  SHELL: "/bin/zsh",
  TERM: "dumb",
  TEST_SANDBOX_HOME: home,
  USER: process.env.USER ?? "",
})

// A spawn that cannot start is a gate environment fault naming the program and the folder it ran in, never a throw: Bun's posix_spawn fails with ENOENT for a missing folder once the lookup found the program, as one gate run met it.
export const spawnOrFault = <T>(
  program: string,
  cwd: string,
  start: () => T,
): { child: T } | { fault: string } => {
  try {
    return { child: start() }
  } catch (error) {
    const missing = existsSync(cwd) ? "" : ", which is missing"
    return {
      fault: `gate environment fault: could not start ${program} in ${cwd}${missing}: ${error instanceof Error ? error.message : String(error)}`,
    }
  }
}

// Pure: install's spawn, bash alone in a process group of its own (detached), which groupLimit stops whole at the limit, so no program outside the clean PATH holds it.
export const installSpawn = () => ({
  argv: ["bash"],
  detached: true as const,
  limitMs: INSTALL_LIMIT_S * 1000,
})

// Sends SIGTERM to child's whole process group once limitMs passes, as coreutils' timeout does, so a hung grandchild holding the pipes ends with it, and SIGKILL when the run itself is stopped, which its group does not hear of; a child that exits first is never signalled.
export const groupLimit = (
  child: { exited: Promise<unknown>; pid: number },
  limitMs: number,
  kill: (pid: number, signal: NodeJS.Signals) => void = process.kill,
) => {
  const timer = setTimeout(() => {
    try {
      kill(-child.pid, "SIGTERM")
    } catch {
      return
    }
  }, limitMs)
  const ended = onStop(async () => kill(-child.pid, "SIGKILL"))
  void child.exited.finally(() => clearTimeout(timer)).finally(ended)
}

// install.sh piped to bash as `curl | bash` runs it, with installEnv's clean environment; a fault when bash cannot start.
const install = async (
  box: string,
  home: string,
  path: string,
): Promise<{ fault: string } | { out: string }> => {
  const { argv, detached, limitMs } = installSpawn()
  const started = spawnOrFault(argv[0], home, () =>
    Bun.spawn(argv, {
      cwd: home,
      detached,
      env: installEnv(box, home, path),
      stderr: "pipe",
      stdin: Bun.file(join(home, "playground", "install.sh")),
      stdout: "pipe",
    }),
  )
  if ("fault" in started) return started
  const { child } = started
  groupLimit(child, limitMs)
  const [out, err, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ])
  writeFileSync(join(box, "install.log"), `${out}\n${err}\ninstall.sh exit ${code}\n`)
  return { out: `${out}\n${err}\ninstall.sh exit ${code}` }
}

// The made-up account the gate adds through the Dashboard's Add a Claude account.
const GATE_ACCOUNT = "gate@example.com"

// Whether Add account kept account's token where this host's security keeps it: the stand-in's Keychain file on a Mac, and on Linux Playground's own security's file under the box's data folder, secrets/keychain/<service>/<account> with its dots encoded too (fileOf in security/cli.ts).
export const accountKept = (box: string, home: string, account: string): boolean => {
  const keychain = join(box, "keychain")
  if (existsSync(keychain) && readFileSync(keychain, "utf8").includes(account)) return true
  const store = join(home, ".playground", "secrets", "keychain")
  const file = encodeURIComponent(account).replaceAll(".", "%2E")
  return (
    existsSync(store) &&
    readdirSync(store).some((service) => existsSync(join(store, service, file)))
  )
}

// Adds a Claude account through the Dashboard's own Add, on the stand-ins: setup-token is the repo's made-up one; null once this host's security keeps the token (accountKept), else why not. A commit with no PLAYGROUND_PROFILE_URL would send the made-up token to Claude's profile read, so the gate adds none there.
const addAccount = (browser: Browser, box: string, home: string): string | null => {
  const setup = join(home, "playground", "api", "hono", "src", "lib", "accounts", "claude-setup.ts")
  if (!existsSync(setup) || !readFileSync(setup, "utf8").includes("PLAYGROUND_PROFILE_URL"))
    return "Alpha waits on a Claude account, which this commit cannot add without a profile read off the Mac (it predates PLAYGROUND_PROFILE_URL)"
  browser.cmd("find", "role", "button", "click", "--name", "Add a Claude account")
  browser.cmd("find", "label", "Email of the account to add", "fill", GATE_ACCOUNT)
  browser.cmd("find", "role", "button", "click", "--name", "Open sign-in")
  browser.cmd("wait", "3000")
  browser.cmd("find", "label", "Code", "fill", "gate-code")
  browser.cmd("find", "role", "button", "click", "--name", "Add account")
  for (let i = 0; i < 30; i++) {
    if (accountKept(box, home, GATE_ACCOUNT)) return null
    Bun.sleepSync(1000)
  }
  return "Add account kept no token where this host's security keeps it within 30s"
}

// The shot a step ends on, taken once the page settles: a settle or screenshot that fails is named in the shot's place, so the step's verdict stays its own check's.
export const shotAfter = (take: () => string, settle?: () => void): string => {
  try {
    settle?.()
    return take()
  } catch (error) {
    return `no shot: ${(error as Error).message}`
  }
}

// A read a settle wait goes before: a wait that fails leaves the page not yet settled, so the read still runs and its text is what the step judges.
export const readAfter = (settle: () => void, read: () => string): string => {
  try {
    settle()
  } catch {}
  return read()
}

// Pure: install.log's text as step 1 reads it, null before install.sh has run.
export const installReading = (log: string | null): InstallReading => ({
  exit: log === null ? null : Number(/install\.sh exit (\d+)/.exec(log)?.[1] ?? -1),
  left: leftForYou(log ?? ""),
})

// Pure: what step 3 reads off the page: Alpha, or first run's checks.
export const alphaReading = (text: string): AlphaReading => ({
  alpha: text.includes("Alpha"),
  firstRun: /Let's check this (Mac|computer)/.test(text),
})

// Pure: the Scripts group's rows a page shows Down or Failing, each by the name on the line above its state.
export const scriptsReading = (text: string): ScriptsReading => {
  const lines = text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
  return {
    broken: lines.flatMap((line, i) =>
      /^Script\s*·\s*(Down|Failing)\b/.test(line) ? [lines[i - 1] ?? ""] : [],
    ),
    failing: lines.filter((line) => /\bFailing\b/.test(line)),
    listed: scriptsGroup(text),
  }
}

// Pure: supervisor.log's text and upstream.sh's word as step 7 reads them.
export const followsReading = (log: string, upstream: string): FollowsReading => ({
  canary: log.includes("canary moved"),
  moved: [...log.matchAll(/\bmain moved: \w+ -> (\w+)/g)].at(-1)?.[1] ?? null,
  upstream,
})

// The box's own live.container, named after its folder: the box shares this Mac's Docker, so with the default name its first run reused the live dashboard's running database as its own.
export const boxContainer = (box: string): string => `${basename(box)}-db`

// Pure: the containers in a `docker ps -a` name list that first run made under name, name-<4 letters or digits>, the only ones the gate counts as its own or removes.
export const boxContainers = (listed: string, name: string): string[] =>
  listed
    .split("\n")
    .map((line) => line.trim())
    .filter((c) => c.startsWith(`${name}-`) && /^[0-9a-zA-Z]{4}$/.test(c.slice(name.length + 1)))

// Pure: step 2's FAIL detail when calls.log's text holds a call the box's docker refused (docker.ts), or null when it holds none.
export const dockerRefusal = (calls: string): string | null => {
  const refused = calls
    .split("\n")
    .filter((line) => line.startsWith("docker refused "))
    .map((line) => line.slice("docker refused ".length))
  return refused.length
    ? `the box's docker refused ${refused.join("; ")}, a container or call the box did not make`
    : null
}

// Pure: why the gate refuses to run from a checkout whose gate code is not the sha's, or null when it is: an older gate's box once reached the live dashboard's database.
export const gateDrift = (diffCode: number | null, sha: string): string | null =>
  diffCode === 0
    ? null
    : `this checkout's packages/scripts/src/new-user-gate/ differs from ${sha.slice(0, 7)}'s, so its box is not the one that sha ships; run the gate from a checkout at that sha: git worktree add --detach <dir> ${sha.slice(0, 7)}, bun install there, then bun run --cwd <dir> gate:new-user ${sha.slice(0, 7)} --slot <your name>`

// Pure: the POSTGRES_URL a dotenv file sets, or "" when it sets none.
export const postgresUrl = (env: string): string =>
  (/^POSTGRES_URL=(.*)/m.exec(env)?.[1] || "").trim()

// Pure: the port a postgres:// URL names, or NaN when the URL names none or does not parse, so step 2 fails with its own detail and screenshot.
export const urlPort = (url: string): number => {
  const port = URL.parse(url)?.port
  return port ? Number(port) : NaN
}

// Pure: the host ports `docker port <name> 5432` prints, one per line like 127.0.0.1:33210 or [::]:33210, de-duped.
export const hostPorts = (out: string): number[] =>
  Array.from(
    new Set(
      out
        .split("\n")
        .map((l) => l.trim())
        .filter(Boolean)
        .map((l) => {
          const m = /:(\d+)/.exec(l)
          return m ? Number(m[1]) : NaN
        })
        .filter((n) => !Number.isNaN(n)),
    ),
  )

// Pure: the box's own `playground settings set` of its live.container, run with its checkout's CLI.
export const seedArgv = (home: string, name: string): string[] => [
  "bun",
  "--no-env-file",
  join(home, "playground", "packages", "scripts", "src", "playground", "cli.ts"),
  "settings",
  "set",
  "live.container",
  name,
  "--reason",
  "the new-user gate's box keeps a database of its own",
]

// The box's own database, so a first run that shares this Mac's Docker fails closed when it has no container of the box's own.
export const ownDatabaseVerdict = ({
  error,
  made,
  own,
  saved,
  seeded,
  port,
  ports,
  refused,
}: {
  error: string
  made: number
  own: string
  saved: { detail: string; ok: boolean }
  seeded: boolean
  port?: number
  ports?: number[]
  refused?: string | null
}): { detail: string; ok: boolean } => {
  // fail closed: with no live.container of its own the click would reuse the host's live database
  if (!seeded) {
    return { detail: `the box could not set its own live.container ${own}: ${error}`, ok: false }
  }
  if (refused) {
    return { detail: `the box did not make its own database: ${refused}`, ok: false }
  }
  if (saved.ok && made === 0) {
    return {
      detail: `first run saved a database, but no container of the box's own (${own}-<4>) exists`,
      ok: false,
    }
  }
  if (saved.ok && ports && port !== undefined && !ports.includes(port)) {
    return {
      detail: `the saved database's port ${port} is not a host port of the box's own containers`,
      ok: false,
    }
  }
  return { detail: saved.detail, ok: saved.ok }
}

// made is the box's own containers, port the saved URL's and ports theirs on this host, saved whether the click landed and the URL was written.
export type DatabaseReading = {
  made: string[]
  port: number
  ports: number[]
  refused: string | null
  saved: { detail: string; ok: boolean }
}

// Pure: the click made a container of the box's own and saved its URL.
export const databaseChange =
  (own: string) =>
  (before: DatabaseReading, after: DatabaseReading): string | null => {
    const verdict = ownDatabaseVerdict({
      ...after,
      error: "",
      made: after.made.filter((name) => !before.made.includes(name)).length,
      own,
      seeded: true,
    })
    return verdict.ok ? null : verdict.detail
  }

// Step 2's wait: the click can land before the button renders under load, so the click retries each poll until POSTGRES_URL lands, the way step 3 retries Continue; the button has buttonMs to show, after which the step gives up and names it, and the URL has urlMs, whose miss names it. Each poll the button is missing, reopen runs before the next click, since a page read before the box's name registered stays a 404.
export const databaseCheck = async (
  click: () => boolean,
  saved: () => boolean,
  waits: { buttonMs: number; pollMs: number; urlMs: number } = {
    buttonMs: 60_000,
    pollMs: 2_000,
    urlMs: 120_000,
  },
  reopen: () => void = () => {},
): Promise<Pick<Step, "detail" | "ok">> => {
  let clicked = false
  for (
    const urlEnd = Date.now() + waits.urlMs, buttonEnd = Date.now() + waits.buttonMs;
    Date.now() < urlEnd;
    await Bun.sleep(waits.pollMs)
  ) {
    if (click()) clicked = true
    if (saved()) return { detail: "", ok: true }
    if (!clicked && Date.now() >= buttonEnd)
      return {
        detail: `the Start the database button never showed in ${waits.buttonMs / 1000}s`,
        ok: false,
      }
    if (!clicked) reopen()
  }
  if (click()) clicked = true
  if (saved()) return { detail: "", ok: true }
  return {
    detail: clicked
      ? `no POSTGRES_URL in the desk's .env after ${waits.urlMs / 1000}s`
      : `the Start the database button never showed in ${waits.buttonMs / 1000}s`,
    ok: false,
  }
}

// Pure: clickInView's page script. agent-browser's own find takes the first match and refuses it when no scroll brings it into view, so this one passes over a match whose centre the page does not show.
export const clickInViewScript = (text: string): string =>
  `(() => { for (const el of document.querySelectorAll("a, button")) { if (!el.textContent.includes(${JSON.stringify(text)})) continue; el.scrollIntoView({ behavior: "instant", block: "center" }); const box = el.getBoundingClientRect(); if (!el.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2))) continue; el.click(); return true } return false })()`

// One agent-browser session for the box, named by its folder so stopBox closes it once the run has gone, its screenshots in the box.
export class Browser {
  constructor(readonly shots: string) {}
  get session() {
    return basename(dirname(this.shots))
  }
  // One command, tried again up to twice when the daemon took it but sent no reply (os error 35 while the browser starts), and an open as networkChangedWait allows.
  cmd(...args: string[]) {
    for (let tries = 0; ; tries++) {
      const out = run(["agent-browser", "--session", this.session, "--json", ...args])
      let reply: { data?: Record<string, unknown>; error?: string; success?: boolean } = {}
      try {
        reply = JSON.parse(out.out || "{}")
      } catch {}
      if (reply.success) return reply.data ?? {}
      const error = reply.error ?? out.err.trim()
      const noReply =
        tries < 2 && /no response came back|Resource temporarily unavailable/.test(error)
      const wait = networkChangedWait(args, error, tries) ?? (noReply ? 3_000 : null)
      if (wait === null) throw new Error(`agent-browser ${args[0]}: ${error}`)
      Bun.sleepSync(wait)
    }
  }
  text(): string {
    return String(this.cmd("eval", "document.body.innerText").result ?? "")
  }
  shot(name: string, settle?: () => void): string {
    const path = join(this.shots, `${name}.png`)
    return shotAfter(() => {
      this.cmd("screenshot", "--full", path)
      return path
    }, settle)
  }
  // Clicks the button whose words are name once it is enabled; false while there is none.
  clickEnabled(name: string): boolean {
    const script = `(() => { const b = [...document.querySelectorAll("button")].find((b) => b.textContent.trim() === ${JSON.stringify(name)} && !b.disabled); b?.click(); return Boolean(b) })()`
    return this.cmd("eval", script).result === true
  }
  // Clicks the first link or button holding text that a click would reach once scrolled into view, in one page script, so no late layout moves it between the scroll and the click; false while there is none.
  clickInView(text: string): boolean {
    return this.cmd("eval", clickInViewScript(text)).result === true
  }
  close() {
    run(["agent-browser", "--session", this.session, "close"])
  }
}

const waitFor = async (ok: () => boolean, ms: number) => {
  for (const end = Date.now() + ms; Date.now() < end; await Bun.sleep(2_000)) if (ok()) return true
  return ok()
}

// Step 4's click on Alpha, tried until it lands: a page whose every match stays out of a click's reach fails the step, since a new user meets it too.
export const alphaClick = async (
  click: () => boolean,
  waitMs = 30_000,
): Promise<Pick<Step, "detail" | "ok">> => {
  const ok = await waitFor(click, waitMs)
  return { detail: ok ? "" : `no Alpha link a click would reach in ${waitMs / 1000}s`, ok }
}

// A failed step whose time saw spawn.sh's capacity gate refuse a start in the box (capacity, its log) is inconclusive, and names the refusal; so is one whose own action could not run while busy names a load over the refuse line. shot is taken once the step is judged, whatever its word.
export const judgeStep = async <R>(
  steps: Step[],
  name: string,
  proof: Proof<R>,
  capacity: { busy: () => string | null; log: string; since: string },
  shot?: () => string,
) => {
  let got: Step
  try {
    got = { name, ...(await prove(proof)) }
  } catch (error) {
    const busy = error instanceof CouldNotAct ? capacity.busy() : null
    got = {
      detail: `${(error as Error).message}${busy ? `, while ${busy}` : ""}`,
      name,
      ok: false,
      ...(busy && { inconclusive: true }),
    }
  }
  if (shot) got.shot = shot()
  const held =
    !got.ok && existsSync(capacity.log)
      ? capacityRefusals(readFileSync(capacity.log, "utf8"), capacity.since)
      : []
  steps.push(
    held.length
      ? {
          ...got,
          detail: `spawn.sh's capacity gate refused a start (${held.at(-1)})`,
          inconclusive: true,
        }
      : got,
  )
  console.log(report(steps).split("\n").at(-2))
}

// The cores and max(load1, load5) as spawn.sh's load gate reads them: sysctl's answer, else Linux's /proc text (sysctlOf), each null when neither reads.
export const roomReadings = (sysctl: (name: SysctlName) => { code: number; out: string }) => {
  const cores = sysctlOf("hw.ncpu", sysctl("hw.ncpu"))
  const loads = sysctlOf("vm.loadavg", sysctl("vm.loadavg"))
  const [load1, load5] = (loads ?? "").replace(/[{}]/g, "").trim().split(/\s+/).map(Number)
  return {
    cores: cores === null ? null : Number(cores),
    load: loads === null ? null : Math.max(load1!, load5!),
  }
}

const sysctlRun = (name: SysctlName) => {
  const { code, out } = run(["sysctl", "-n", name])
  return { code: code ?? 1, out }
}

// This machine's max(load1, load5), the wait line, the one spawn.sh's load gate holds a dispatcher's start to, and the refuse line; an unread load fails the gate, since a load is never 0.
const loadAndLines = (read: () => ReturnType<typeof roomReadings>) => {
  const { cores, load } = read()
  if (cores === null)
    throw new Error(`gate: neither sysctl hw.ncpu nor ${procSource("hw.ncpu")} reads`)
  if (load === null)
    throw new Error(`gate: neither sysctl vm.loadavg nor ${procSource("vm.loadavg")} reads`)
  const mult = Number(process.env.PLAYGROUND_LOAD_MULT) || 1
  const reserve = gateSettings.get(
    { schemaVersion: SCHEMA_VERSION, values: {} },
    "gates.smallReserve",
  )
  return { line: cores * mult * (1 - reserve), load, refuse: cores * mult * REFUSE_SHARE }
}

// The load over the refuse line in words, or null while it is not, since a run started under that line is judged.
export const overLine = (read = () => roomReadings(sysctlRun)): string | null => {
  const { load, refuse } = loadAndLines(read)
  return load > refuse ? `load ${load.toFixed(2)} is over the refuse line ${refuse}` : null
}

// Waits up to waitMs for this machine's load to fall under the wait line, the one spawn.sh's load gate holds a dispatcher's start to, and says how long it waited; null once a box may run, else why none may, the load still over the refuse line.
export const waitForRoom = async (
  read = () => roomReadings(sysctlRun),
  waitMs = ROOM_WAIT_MS,
): Promise<string | null> => {
  let { line, load: last, refuse } = loadAndLines(read)
  if (last < line) return null
  const started = Date.now()
  let fell = false
  if (waitMs > 0) {
    console.log(
      `gate: load ${last.toFixed(2)} is at or over the wait line ${line}; waiting up to ${waitMs / 60_000} minutes`,
    )
    fell = await waitFor(() => {
      last = loadAndLines(read).load
      return last < line
    }, waitMs)
  }
  const waited = `${Math.round((Date.now() - started) / 1000)}s`
  if (last > refuse)
    return `load ${last.toFixed(2)} is still over the refuse line ${refuse}${waitMs > 0 ? ` after ${waited}` : ""}, so no box ran; run it again once the load falls`
  console.log(
    fell
      ? `gate: waited ${waited}; load ${last.toFixed(2)} is under the wait line ${line}`
      : `gate: waited ${waited}; load ${last.toFixed(2)} is at or over the wait line ${line} and not over the refuse line ${refuse}, so the box runs; read a step that fails with that load in mind`,
  )
  return null
}

// Runs start once room reads null; else the run ends INCONCLUSIVE with no box made, its reason in the verdict post takes, its last line the one ship:merge refuses on, and an exit code of its own.
export const afterRoom = async (
  sha: string,
  room: () => Promise<string | null>,
  start: () => Promise<number>,
  post: (line: string) => void,
): Promise<number> => {
  const held = await room()
  if (held === null) return start()
  console.error(`gate: ${held}`)
  post(verdictLine(sha, [], held))
  console.log(gateLine(sha, "INCONCLUSIVE"))
  return LOAD_EXIT
}

// A run from its waits on. With queue (--slot) it waits for another gate run's lock, lets go of it, and waits for the load, then starts a copy of itself in a slot, which takes the lock. A wait there would keep the slot from other work, so the copy (held) asks for the lock and reads the load once, and leaves when another gate beat it to the lock, for the run that started it to wait again.
export const gated = async ({
  box,
  held,
  lock,
  post,
  queue,
  read,
  sha,
  waitMs = ROOM_WAIT_MS,
}: {
  box: () => Promise<number>
  held: boolean
  lock: (body: () => Promise<number>, inSlot: boolean) => Promise<number>
  post: (line: string) => void
  queue: (() => Promise<number>) | null
  read?: () => ReturnType<typeof roomReadings>
  sha: string
  waitMs?: number
}): Promise<number> => {
  if (queue)
    for (;;) {
      const free = await lock(async () => 0, false)
      if (free !== 0) return free
      const code = await afterRoom(sha, () => waitForRoom(read, waitMs), queue, post)
      if (code !== LOCK_EXIT) return code
    }
  return lock(() => afterRoom(sha, () => waitForRoom(read, held ? 0 : waitMs), box, post), held)
}

// Pure: args without --slot and its name.
const withoutSlot = (args: string[]): string[] => {
  const at = args.indexOf("--slot")
  return args.filter((_, i) => at < 0 || (i !== at && i !== at + 1))
}

// Pure: the copy of this run that run-slot starts as who, marked by COPY_ENV.
export const slotArgv = (script: string, who: string, args: string[]): string[] => {
  const gate = ["bun", "run", "--cwd", REPO, "gate:new-user", ...withoutSlot(args)]
  return [script, who, "--", "env", `${COPY_ENV}=1`, ...gate]
}

// Pure: why a run started inside run-slot is refused at any load, with the command to run instead; null for a run outside one and for the copy a run starts there.
export const slotRefusal = (
  env: Record<string, string | undefined>,
  args: string[],
): string | null => {
  if (env.RUN_SLOT_HELD === undefined || env[COPY_ENV] !== undefined) return null
  const who = args.includes("--slot") ? args[args.indexOf("--slot") + 1] : "<your name>"
  const command = ["bun run gate:new-user", ...withoutSlot(args), "--slot", who].join(" ")
  return `a run started inside run-slot is refused, since its waits would hold that slot; run \`${command}\` outside run-slot, which takes a slot once its waits end`
}

// Starts the copy from this checkout, since run-slot records its owner by the folder it starts in, and hands it a stop until it ends; fault takes why it could not start.
export const startCopy = async (argv: string[], fault: (why: string) => void): Promise<number> => {
  const started = spawnOrFault(argv[0]!, REPO, () =>
    Bun.spawn(argv, { cwd: REPO, stdio: ["ignore", "inherit", "inherit"] }),
  )
  if ("fault" in started) {
    fault(started.fault)
    return 1
  }
  const stop = (signal: NodeJS.Signals) => started.child.kill(signal)
  process.on("SIGINT", stop).on("SIGTERM", stop)
  const code = await started.child.exited
  process.off("SIGINT", stop).off("SIGTERM", stop)
  return code
}

// Posts line on PR n from a file in dir, and says whether it landed.
const postVerdict = (n: string, line: string, dir: string): boolean => {
  const posted = run(verdictPost(Number(n), line, dir), { cwd: REPO })
  if (posted.code !== 0)
    console.error(`gate: posting the verdict on #${n} failed: ${posted.err.trim()}`)
  else console.log(`gate: posted the verdict on #${n}: ${posted.out.trim()}`)
  return posted.code === 0
}

// value as a pid whose command line runs a script inside the box, else null, since a pid the box recorded can be another process's by now.
const ownPid = (home: string, value: unknown): number | null => {
  // the box's folder name is its own, however the path before it is spelled (/tmp or /private/tmp)
  const inside = `/${basename(dirname(home))}/${basename(home)}/`
  const pid = Number(value)
  if (!Number.isInteger(pid) || pid < 2) return null
  return run(["ps", "-o", "command=", "-p", String(pid)]).out.includes(inside) ? pid : null
}

// The pid the box's own heartbeat records for job, else null: the one process steps 5 and 6 stop.
export const boxJobPid = (home: string, job: string): number | null => {
  const beat = join(home, ".playground", "ops", `${job}.json`)
  try {
    return ownPid(home, JSON.parse(readFileSync(beat, "utf8")).pid)
  } catch {
    return null
  }
}

// Stops the box's job by that pid, and waits for it to go.
export const stopJob = async (home: string, job: string, waitMs = STOP_WAIT_MS) => {
  const pid = boxJobPid(home, job)
  if (pid === null) throw new CouldNotAct(`the box records no running ${job} to stop`)
  process.kill(pid, "SIGTERM")
  if (!(await waitFor(() => boxJobPid(home, job) === null, waitMs)))
    throw new CouldNotAct(`${job} (pid ${pid}) still ran ${waitMs / 1000}s after its stop`)
}

// When up.py last started the box's job, in ms, 0 when its state names no start.
const lastStart = (home: string, job: string): number => {
  try {
    const starts = JSON.parse(
      readFileSync(join(home, ".playground", "ops", "up-state.json"), "utf8"),
    )
    return Number(starts[job]) * 1000 || 0
  } catch {
    return 0
  }
}

// Starts the box's stopped job through up.py, as an update does, once its last start is past START_WINDOW_MS, and waits for its first beat; up.py waits out a running pass, so its own time is limited too.
export const startJob = async (home: string, path: string, job: string, upMs = UP_WAIT_MS) => {
  const up = join(home, "playground", ".claude", "worktrees", "desk", "scripts", "ops", "up.py")
  const left = lastStart(home, job) + START_WINDOW_MS - Date.now()
  if (left > 0) await Bun.sleep(Math.min(left, START_WINDOW_MS))
  const { code, err, out } = run(["python3", "-I", up, "--restarted", job], {
    env: boxEnv(home, { PATH: path }),
    timeout: upMs,
  })
  if (code === null)
    throw new CouldNotAct(`up.py still ran ${upMs / 1000}s after it was asked to start ${job}`)
  if (code !== 0) throw new CouldNotAct(`up.py exited ${code}: ${(err || out).trim().slice(-200)}`)
  if (!(await waitFor(() => boxJobPid(home, job) !== null, BEAT_WAIT_MS)))
    throw new CouldNotAct(`${job} did not beat within ${BEAT_WAIT_MS / 1000}s of its start`)
}

// Puts one empty commit on each branch of the box's bare repo.
export const pushHeads = (source: string, branches: string[]) => {
  const who = ["-c", "user.name=gate", "-c", "user.email=gate@example.com"]
  for (const branch of branches) {
    const ref = `refs/heads/${branch}`
    const made = run([
      "git",
      "-C",
      source,
      ...who,
      "commit-tree",
      `${ref}^{tree}`,
      "-p",
      ref,
      "-m",
      "chore: the new-user gate moves this branch",
    ])
    const moved = run(["git", "-C", source, "update-ref", ref, made.out.trim()])
    if (made.code !== 0 || moved.code !== 0)
      throw new CouldNotAct(`could not move ${branch}: ${(made.err || moved.err).trim()}`)
  }
}

// Stops what the box started, each by its own handle: its browser by the session's name, herdr's servers (whose panes run the ops jobs) through ops-herdr's own stop, the supervisor by the pid its job wrote, the dashboard's stack by the process groups procs.sh recorded, the box's proxy through portless on its own port, since a bare stop probes 443, 80 and 1355 and stops the machine's proxy there, and the gate's containers by the names its label lists.
// A --keep run stops them too and keeps the box's files, so the port is free once its lock is let go.
export const stopBox = (box: string, home: string, portless = PORTLESS, docker = "docker") => {
  const env = boxEnv(home)
  new Browser(join(box, "shots")).close()
  const desk = join(home, "playground", ".claude", "worktrees", "desk")
  const checkout = existsSync(desk) ? desk : join(home, "playground")
  const herdrCli = join(checkout, "packages", "scripts", "src", "ops-herdr", "cli.ts")
  if (existsSync(herdrCli)) run(["bun", "--no-env-file", herdrCli, "stop-all"], { env })
  const supervisor = join(home, ".playground", "ops", "ops-dashboard.pid")
  const pid = existsSync(supervisor) ? ownPid(home, readFileSync(supervisor, "utf8")) : null
  if (pid !== null) {
    try {
      process.kill(pid, "SIGTERM")
    } catch {}
  }
  const procs = join(checkout, "scripts", "ops", "dashboard", "procs.sh")
  for (const job of ["dashboard-dev", "dashboard-ingest", "dashboard-web", "dashboard-web-next"])
    if (existsSync(procs)) run(["bash", procs, "stop", job], { env })
  // with no pid of the box's own to read, portless would stop whatever holds the port
  if (existsSync(join(home, ".portless", "proxy.pid")))
    run([portless, "proxy", "stop", "-p", PROXY_PORT], { env })
  const names = run([
    docker,
    "ps",
    "-a",
    "--filter",
    `label=${BOX_LABEL}=${basename(box)}`,
    "--format",
    "{{.Names}}",
  ])
    .out.split("\n")
    .filter(Boolean)
  const own = boxContainers(
    run([docker, "ps", "-a", "--format", "{{.Names}}"]).out,
    boxContainer(box),
  )
  for (const name of [...names, ...own]) run([docker, "rm", "-fv", name])
}

// Stops what the box started, then removes the box, false when it is refused.
export const clean = (box: string, home: string, portless = PORTLESS, docker = "docker") => {
  stopBox(box, home, portless, docker)
  return dropBox(box)
}

// Ends a box: what it started stopped and, without keep, its files removed; its clean log stays only while the box could not be cleaned; false when its removal is refused.
export const endBox = (box: string, keep: boolean) => {
  const home = join(box, "h")
  if (keep) stopBox(box, home)
  const ended = keep || clean(box, home)
  if (keep || !existsSync(box)) rmSync(`${box}-clean.log`, { force: true })
  return ended
}

// Has the box cleaned once this run ends, unless endBox did it, which the log shows: it is made here and gone once the box is clean. A shell waits on a pipe that this run alone holds open, which closes with the run however it ends, blocked in a call or killed included. The shell's parent exits at once, since a stop from an agent session kills the run's whole tree.
const cleanAfter = async (box: string, keep: boolean) => {
  const [log, pipe] = [`${box}-clean.log`, join(box, "pipe")]
  run(["mkfifo", pipe])
  openSync(pipe, "r+")
  const [end, out] = [openSync(pipe, "r"), openSync(log, "a")]
  rmSync(pipe)
  const wait = '{ cat <&3; [ ! -e "$0" ] || exec "$@"; } &'
  const command = [process.execPath, import.meta.path, "--clean", box, ...(keep ? ["--keep"] : [])]
  const stdio: [null, number, number, number] = [null, out, out, end]
  await Bun.spawn(["sh", "-c", wait, log, ...command], { detached: true, stdio }).exited
}

// Makes a box, its clean after the run set up first, and gets it ready; null, with no box, while port is held, since on a port another portless proxy holds portless starts nothing, exits 0 and leaves the box to find the live proxy.
export const startBox = async <T>(
  make: () => string,
  ready: (box: string) => T,
  keep: boolean,
  port = Number(PROXY_PORT),
): Promise<({ box: string } & T) | null> => {
  const socket = { data() {} }
  const held = await Bun.connect({ hostname: "127.0.0.1", port, socket }).catch(() => null)
  if (held) {
    held.end()
    console.error(
      `gate: port ${port}, the box's own, is held already, so this run stops; when a killed run left its box, bun run gate:new-user --clean <box> clears it`,
    )
    return null
  }
  const box = make()
  await cleanAfter(box, keep)
  return { box, ...ready(box) }
}

const main = async (args: string[]) => {
  if (args[0] === "--clean" && args[1]) {
    const box = resolve(args[1])
    return withGateLock(dataDir(), async () => (endBox(box, args.includes("--keep")) ? 0 : 1))
  }
  const sha = args.find((a) => !a.startsWith("--"))
  const pr = args.includes("--pr") ? (args[args.indexOf("--pr") + 1] ?? "") : null
  const who = args.includes("--slot") ? (args[args.indexOf("--slot") + 1] ?? "") : null
  if (!sha || (pr !== null && !/^\d+$/.test(pr)) || (who !== null && !/^\w[\w-]*$/.test(who))) {
    console.error(
      "usage: bun run gate:new-user <tag|sha> [--box <parent dir>] [--keep] [--pr <n>] [--slot <name>] | --clean <box> [--keep]",
    )
    return 2
  }
  const refusal = slotRefusal(process.env, args)
  if (refusal) {
    console.error(`gate: ${refusal}`)
    return 2
  }
  // the box's stand-ins are checked through zsh (strayStandIns), so a machine without it stops before any wait, with no verdict
  if (!Bun.which("zsh")) {
    console.error("gate: needs zsh, which is not installed here; run it on a machine that has it")
    return 2
  }
  // a tag reads from origin, since a checkout can hold a stale local tag of the same name
  const tagged = run(["git", "ls-remote", "origin", `refs/tags/${sha}`, `refs/tags/${sha}^{}`], {
    cwd: REPO,
  })
    .out.split("\n")
    .filter(Boolean)
    .map((line) => line.split("\t"))
  const fromTag = (tagged.find(([, ref]) => ref?.endsWith("^{}")) ?? tagged[0])?.[0]
  if (fromTag) run(["git", "fetch", "-q", "origin", fromTag], { cwd: REPO })
  const full = run(["git", "rev-parse", `${fromTag ?? sha}^{commit}`], { cwd: REPO }).out.trim()
  if (!full) {
    console.error(`gate: ${sha} is no commit in this checkout`)
    return 2
  }
  const drift = gateDrift(
    run(["git", "diff", "--quiet", full, "--", "packages/scripts/src/new-user-gate"], { cwd: REPO })
      .code,
    full,
  )
  if (drift) {
    console.error(`gate: ${drift}`)
    return 2
  }
  const parent = args.includes("--box") ? resolve(args[args.indexOf("--box") + 1]!) : "/tmp"
  const post = (line: string) => pr !== null && postVerdict(pr, line, parent)
  const fault = (why: string) => {
    console.error(`gate: ${why}`)
    post(verdictLine(full, [], why))
    console.log(gateLine(full, "FAIL"))
  }
  const script = join(dataDir(), "ops", "run-slot.sh")
  return gated({
    box: () => runBox(full, parent, pr, args.includes("--keep")),
    held: process.env[COPY_ENV] !== undefined,
    lock: (body, inSlot) =>
      withGateLock(dataDir(), body, inSlot ? { busy: LOCK_EXIT, waitMs: 0 } : {}),
    post,
    queue: who === null ? null : () => startCopy(slotArgv(script, who, args), fault),
    sha: full,
  })
}

// The box's whole run at full: its install, its steps, its clean and its verdict.
const runBox = async (full: string, parent: string, pr: string | null, keep: boolean) => {
  const steps: Step[] = []
  const started = await startBox(
    () => makeBox(full, parent),
    (box) => prep(box, full),
    keep,
  )
  if (!started) return 2
  const { box, home, path } = started
  const stray = strayStandIns(box, home, Object.keys(stubs(box, "")))
  if (stray.length) {
    endBox(box, false)
    console.error(
      `gate: the box's zsh reaches past a stand-in, so a job could call the real one:\n${stray.join("\n")}`,
    )
    return 2
  }
  const desk = join(home, "playground", ".claude", "worktrees", "desk")
  const browser = new Browser(join(box, "shots"))
  console.log(`gate: ${full.slice(0, 10)} in ${box}`)
  console.log(
    `gate: the box sets PLAYGROUND_LOAD_MULT=${BOX_LOAD_MULT}, so spawn.sh's load gate there is relaxed to ${BOX_LOAD_MULT}x the cores; its memory and usage gates are not`,
  )
  // each step is judged against the capacity refusals since the one before it ended, the first since before the install
  const capacity = {
    busy: () => overLine(),
    log: join(home, ".playground", "ops", "capacity.jsonl"),
    since: isoNow(),
  }
  const check = async <R>(name: string, shot: () => string, proof: Proof<R>) => {
    await judgeStep(steps, name, proof, capacity, shot)
    capacity.since = isoNow()
  }
  const textOf = (file: string) => (existsSync(file) ? readFileSync(file, "utf8") : "")
  const calls = join(box, "calls.log")
  let postFailed = false
  let fault: string | undefined
  try {
    // the bare name the live checkout aliases, as a new user opens it, on the box's own proxy
    const dashboard = `http://playground.localhost:${PROXY_PORT}/dashboard`
    // the page opened again and settled, as a reload shows it
    const fresh = () => {
      browser.cmd("open", dashboard)
      return readAfter(
        () => browser.cmd("wait", "--load", "networkidle"),
        () => browser.text(),
      )
    }
    const log = join(box, "install.log")
    const installed = () => installReading(existsSync(log) ? readFileSync(log, "utf8") : null)
    await check(
      "curl | bash exits 0 with no Left for you",
      () =>
        browser.shot("1-install", () => {
          browser.cmd("open", dashboard)
          browser.cmd("wait", "--load", "networkidle")
        }),
      {
        act: async () => {
          const ran = await install(box, home, path)
          if ("fault" in ran) {
            fault = ran.fault
            throw new Error(fault)
          }
        },
        after: installed,
        before: installed,
        change: installChange,
      },
    )
    if (fault) {
      console.error(`gate: ${fault}`)
      return 1
    }
    const own = boxContainer(box)
    const env = join(desk, ".env")
    let saved: DatabaseReading["saved"] = { detail: "", ok: false }
    const database = (): DatabaseReading => {
      const made = boxContainers(run(["docker", "ps", "-a", "--format", "{{.Names}}"]).out, own)
      return {
        made,
        port: urlPort(postgresUrl(textOf(env))),
        ports: made.flatMap((name) => hostPorts(run(["docker", "port", name, "5432"]).out)),
        refused: dockerRefusal(textOf(calls)),
        saved,
      }
    }
    await check("first run starts the database with one click", () => browser.shot("2-database"), {
      act: async () => {
        const seeded = run(seedArgv(home, own), { env: boxEnv(home) })
        if (seeded.code !== 0) {
          const error = (seeded.err || seeded.out).trim().slice(-200)
          const { detail } = ownDatabaseVerdict({ error, made: 0, own, saved, seeded: false })
          throw new Error(detail)
        }
        saved = await databaseCheck(
          () => browser.clickEnabled("Start the database"),
          () => /^POSTGRES_URL=\S/m.test(textOf(env)),
          undefined,
          () => {
            try {
              if (/\b404\b/.test(browser.text())) browser.cmd("open", dashboard)
            } catch {}
          },
        )
      },
      after: database,
      before: database,
      change: databaseChange(own),
    })
    await check("the Dashboard shows Alpha", () => browser.shot("3-alpha"), {
      // first run's Continue makes and signs in the owner once every needed check passes; a click before the page hydrates does nothing, so it is clicked again until the dashboard shows
      act: async () => {
        await waitFor(() => {
          const { alpha, firstRun } = alphaReading(browser.text())
          if (!alpha && firstRun) browser.clickEnabled("Continue")
          return alpha
        }, 120_000)
      },
      after: () => alphaReading(browser.text()),
      // the page opens on a spinner, which shows neither
      before: async () => {
        browser.cmd("open", dashboard)
        let read = alphaReading("")
        await waitFor(() => {
          read = alphaReading(browser.text())
          return read.alpha || read.firstRun
        }, FIRST_RUN_WAIT_MS)
        return read
      },
      change: alphaChange,
    })
    const opened = () =>
      textOf(calls)
        .split("\n")
        .filter((line) => line.startsWith("gh pr create")).length
    await check(
      "Alpha routes one small task: a manager starts and a worker opens a PR",
      () => browser.shot("4-route"),
      {
        act: async () => {
          const already = opened()
          const clicked = await alphaClick(() => browser.clickInView("Alpha"))
          if (!clicked.ok) throw new Error(clicked.detail)
          // Alpha's chat opens once it runs; until then its pane names the step it waits on, the first numbered one, or offers Start Alpha once every step is done
          const waitsOn = () => {
            const text = browser.text()
            const at = text.indexOf("Alpha is not running")
            if (at < 0) return null
            // the pane alone, which ends on its System line, since the panes beside it hold counts too
            const pane = text.slice(at).split("Every agent's state")[0]!
            const step = /\n\s*\d+\s*\n\s*([^\n]+)/.exec(pane)?.[1]?.trim()
            return step ?? (pane.includes("Start Alpha") ? "Start Alpha" : "")
          }
          if (waitsOn() === "Claude account") {
            const added = addAccount(browser, box, home)
            if (added) throw new Error(added)
            await waitFor(() => waitsOn() !== "Claude account", 30_000)
          }
          if (waitsOn() === "Start Alpha") {
            browser.clickEnabled("Start Alpha")
            await waitFor(() => waitsOn() === null, 60_000)
          }
          const waiting = waitsOn()
          if (waiting !== null)
            throw new Error(
              waiting === "Start Alpha"
                ? "Alpha is not running 60s after Start Alpha"
                : `Alpha is not running${waiting ? `; it waits on ${waiting}` : ""}`,
            )
          browser.cmd("find", "role", "textbox", "fill", "Add a line to the README saying hello")
          browser.cmd("press", "Enter")
          await waitFor(() => opened() > already, ROUTE_WAIT_MS)
        },
        after: opened,
        before: opened,
        change: routeChange(ROUTE_WAIT_MS),
      },
    )
    const usage = usageChange(NEW_FIVE_HOUR)
    // a read can land before the machine's reading does, so the last read is the one judged
    const usageUntil = async (done: (words: string | null) => boolean) => {
      let words: string | null = null
      await waitFor(() => {
        words = usageWords(fresh())
        return done(words)
      }, USAGE_WAIT_MS)
      return words
    }
    await check("Usage shows", () => browser.shot("5-usage"), {
      act: async () => {
        const reading = usageReading("", Date.now()).usage
        reading.five_hour.utilization = NEW_FIVE_HOUR
        writeFileSync(join(box, "usage-api", "usage"), JSON.stringify(reading))
        await stopJob(home, USAGE_JOB)
        await startJob(home, path, USAGE_JOB)
      },
      after: () => usageUntil((words) => usage("", words) === null),
      // the install's own job shows a reading with no help, as a new user meets it
      before: async () => firstUsage(await usageUntil((words) => words !== null)),
      change: usage,
    })
    // a read can land before the sidebar renders, so the last read that shows the group is the one judged
    const scriptsUntil = async (done: (read: ScriptsReading) => boolean, waitMs: number) => {
      let last = scriptsReading("")
      await waitFor(() => {
        const read = scriptsReading(fresh())
        if (read.listed) last = read
        return read.listed && done(read)
      }, waitMs)
      return last
    }
    await check("the Scripts group has no Failing row", () => browser.shot("6-scripts"), {
      act: () => startJob(home, path, USAGE_JOB),
      // the supervisor checks its follower each 30s, so a row that failed before the database started has a few ticks to clear
      after: () =>
        scriptsUntil(
          ({ broken, failing }) => !failing.length && !broken.includes(USAGE_SCRIPT),
          SCRIPTS_WAIT_MS,
        ),
      before: async () => {
        await stopJob(home, USAGE_JOB)
        return scriptsUntil(({ broken }) => broken.includes(USAGE_SCRIPT), RED_WAIT_MS)
      },
      change: scriptsChange(USAGE_SCRIPT),
    })
    const follows = () =>
      followsReading(
        textOf(join(home, ".playground", "ops", "dashboard", "supervisor.log")),
        run(["bash", join(desk, "scripts", "ops", "dashboard", "upstream.sh")], {
          cwd: desk,
        }).out.trim(),
      )
    await check("the Dashboard follows main", () => browser.shot("7-follows-main"), {
      act: async () => {
        const { moved } = follows()
        pushHeads(join(box, "source.git"), ["canary", "main"])
        await waitFor(() => follows().moved !== moved || follows().canary, MOVE_WAIT_MS)
      },
      after: follows,
      before: follows,
      change: followsChange,
    })
  } finally {
    console.log(report(steps))
    if (keep) {
      endBox(box, true)
      console.log(
        `gate: kept ${box}, its processes stopped; bun run gate:new-user --clean ${box} removes it`,
      )
    } else {
      const shots = join(dirname(box), `${box.split("/").at(-1)}-shots`)
      if (existsSync(join(box, "shots"))) run(["cp", "-R", join(box, "shots"), shots])
      mkdirSync(shots, { recursive: true })
      const logs = join(home, ".playground", "ops", "dashboard")
      for (const file of [
        join(box, "install.log"),
        join(box, "calls.log"),
        join(logs, "supervisor.log"),
        join(logs, "results.log"),
        join(logs, "dev.log"),
        join(home, ".playground", "dashboard-ingest.log"),
        join(home, ".playground", "ops", "ops-dashboard.json"),
        join(home, ".playground", "ops", "ops-usage.json"),
      ])
        if (existsSync(file)) run(["cp", file, shots])
      endBox(box, false)
      console.log(`gate: screenshots and logs in ${shots}`)
    }
    console.log(resultLine(full, steps))
    if (pr !== null) postFailed = !postVerdict(pr, verdictLine(full, steps, fault), parent)
  }
  return boxExit(steps, postFailed)
}

if (import.meta.main) process.exit(await main(process.argv.slice(2)))
