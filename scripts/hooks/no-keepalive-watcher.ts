// PreToolUse hook on Bash, acting for a factory session alone (role.ts): refuses a call that runs the reachability watcher, playground alerts-wait, as a persistent process, read through the shared shell reader so only a command the shell runs counts, never a heredoc body or a quoted argument: in a loop (for, while, until), sent to the background with a lone &, under nohup or setsid, or handed to a detacher (crontab, screen, systemd-run, tmux, watch), directly or through a shell's -c script. The watcher is a one-shot: it blocks until the next line addressed to its name, prints it and exits, and the harness wakes the session on exit, so in a loop or detached it never exits, the session never wakes, and the owner's message waits. It fails closed on a hook input it cannot read.
import { input } from "./input"
import { fromFactory } from "./role"
import { type Command, type Env, knownVariables, lex, type Parsed, run, type Word } from "./shell"

type Environment = Record<string, string | undefined>
type Seen = { cmd: Command; parsed: Parsed }

const DETACHERS = new Set(["crontab", "screen", "systemd-run", "tmux", "watch"])
const SHELLS = new Set(["bash", "dash", "ksh", "sh", "zsh"])
const WRAPPERS = new Set(["nohup", "setsid"])
const CRON_TIME = /^\s*(?:@\w+|(?:\S+\s+){5})/
const DEPTH = 4

const REASON = `no-keepalive-watcher hook refuses to launch a reachability watcher (playground alerts-wait) as a persistent process: a for, while or until loop, a background &, nohup or setsid, or a crontab, screen, systemd-run, tmux or watch detach makes the watcher never exit, so the harness never wakes the session and the owner's message waits instead of reaching you. It is a one-shot: it blocks until the next line addressed to its name, prints it and exits, and the harness wakes the session on exit. Run it plain, or let the harness run it in the background, and start a fresh one each time it fires.`

const base = (word: string) => word.slice(word.lastIndexOf("/") + 1)

// playground alerts-wait itself, or the CLI file run by its path (bun packages/scripts/src/playground/cli.ts alerts-wait)
const direct = (name: string, args: Word[]) =>
  (base(name) === "playground" && args[0]?.value === "alerts-wait") ||
  args.some(
    (a, k) => /(?:^|\/)playground\/cli\.ts$/.test(a.value) && args[k + 1]?.value === "alerts-wait",
  )

async function walk(command: string, environment: Environment, cwd?: string): Promise<Seen[]> {
  const env: Env = {
    cwd,
    files: new Map(),
    known: knownVariables(command, environment, cwd),
    process: environment,
    vars: new Map(),
    visitShells: true,
  }
  const seen: Seen[] = []
  await run(lex(command, env.known), env, async (cmd, parsed) => {
    seen.push({ cmd, parsed })
    return undefined
  })
  return seen
}

// Whether the command runs the watcher: itself, or a shell's -c script, a detacher's argv or the cron line a crontab reads that does, read again by the same walk.
async function runsWatcher(
  { cmd, parsed }: Seen,
  environment: Environment,
  depth: number,
): Promise<boolean> {
  if (direct(parsed.name, parsed.args)) return true
  if (depth >= DEPTH) return false
  const { args, name } = parsed
  const texts: string[] = []
  if (SHELLS.has(base(name))) {
    const flag = args.findIndex((a) => /^-[a-z]*c[a-z]*$/.test(a.value))
    if (flag !== -1 && args[flag + 1]) texts.push(args[flag + 1]!.value)
  }
  if (DETACHERS.has(base(name))) {
    if (args.some((a, k) => direct(a.value, args.slice(k + 1)))) return true
    texts.push(args.map((a) => a.value).join(" "), ...args.map((a) => a.value))
    if (cmd.stdin)
      texts.push(...cmd.stdin.words.slice(1).map((w) => w.value.replace(CRON_TIME, "")))
  }
  for (const text of texts)
    for (const inner of await walk(text, environment))
      if (await runsWatcher(inner, environment, depth + 1)) return true
  return false
}

// A loop's pass, a substitution after a loop's head, a detacher, a nohup or setsid before the program, or a lone & (a background, never a pipe's)
function persistent(
  { cmd, parsed }: Seen,
  next: Seen | undefined,
  piped: Set<Command>,
  before: Seen[],
): boolean {
  if (cmd.repeated || DETACHERS.has(base(parsed.name))) return true
  const program = cmd.words.findIndex((w) => w === parsed.first)
  if (cmd.words.slice(0, Math.max(program, 0)).some((w) => WRAPPERS.has(base(w.value)))) return true
  if (before.some((o) => o.cmd.scope < cmd.scope && o.cmd.repeated)) return true
  return (cmd.detached === true && !cmd.stdin && !piped.has(cmd)) || next?.cmd.follows === "&"
}

export async function check(
  raw: string,
  environment: Environment = process.env,
): Promise<string | undefined> {
  let command: string
  let cwd: string | undefined
  try {
    const payload = JSON.parse(raw) as {
      cwd?: unknown
      tool_input?: { command?: unknown }
      tool_name?: unknown
    }
    if (payload.tool_name !== "Bash" || typeof payload.tool_input?.command !== "string") return
    command = payload.tool_input.command
    cwd = typeof payload.cwd === "string" ? payload.cwd : undefined
  } catch {
    return "no-keepalive-watcher hook cannot read this call's hook input, so it refuses it rather than let a looped or detached playground alerts-wait through; run the call again, and tell your lead if the refusal repeats."
  }
  if (!command.includes("alerts-wait")) return
  try {
    const seen = await walk(command, environment, cwd)
    const piped = new Set(seen.flatMap(({ cmd }) => (cmd.stdin ? [cmd.stdin] : [])))
    for (const [k, s] of seen.entries())
      if (
        persistent(s, seen[k + 1], piped, seen.slice(0, k)) &&
        (await runsWatcher(s, environment, 0))
      )
        return REASON
  } catch (error) {
    return `no-keepalive-watcher hook could not read this call (${error}), which names playground alerts-wait, so it refuses it. Split it into plain commands and run them again.`
  }
}

if (import.meta.main) {
  const raw = await input("no-keepalive-watcher", "guard")
  const reason = (await fromFactory(raw)) ? await check(raw) : undefined
  if (reason) {
    console.error(reason)
    process.exit(2)
  }
}
