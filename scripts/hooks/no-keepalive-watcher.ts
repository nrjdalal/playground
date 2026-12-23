// PreToolUse hook on Bash, acting for a factory session alone (role.ts): refuses a call that runs the reachability watcher, playground alerts-wait, as a persistent process, read through the shared shell reader so only a command the shell runs counts, never a heredoc body or a quoted argument: in a loop (for, while, until), sent to the background with a lone &, under nohup or setsid, or handed to a detacher (crontab, screen, systemd-run, tmux, watch), directly, or through a shell's -c script, an eval or a script piped or fed to a shell. The watcher is a one-shot: it blocks until the next line addressed to its name, prints it and exits, and the harness wakes the session on exit, so in a loop or detached it never exits, the session never wakes, and the owner's message waits. It fails closed on a hook input it cannot read.
import { input } from "./input"
import { fromFactory } from "./role"
import {
  type Command,
  type Env,
  knownVariables,
  lex,
  type Parsed,
  parse,
  run,
  scriptStdin,
  SHELLS,
  type Word,
} from "./shell"

type Environment = Record<string, string | undefined>
type Seen = { cmd: Command; parsed: Parsed }

const DETACHERS = new Set(["crontab", "screen", "systemd-run", "tmux", "watch"])
const WRAPPERS = new Set(["nohup", "setsid"])
const CRON_TIME = /^\s*(?:@\w+|(?:\S+\s+){5})/
const DEPTH = 4

const REASON = `no-keepalive-watcher hook refuses to launch a reachability watcher (playground alerts-wait) as a persistent process: a for, while or until loop, a background &, nohup or setsid, or a crontab, screen, systemd-run, tmux or watch detach makes the watcher never exit, so the harness never wakes the session and the owner's message waits instead of reaching you. It is a one-shot: it blocks until the next line addressed to its name, prints it and exits, and the harness wakes the session on exit. Run it plain, or let the harness run it in the background, and start a fresh one each time it fires. A loop that reads a line and then breaks is refused too: to skip lines that match a pattern, run playground alerts-wait <name> --quiet <pattern> instead of a loop.`

const base = (word: string) => word.slice(word.lastIndexOf("/") + 1)

// playground alerts-wait itself, or the CLI file run by its path (bun packages/scripts/src/playground/cli.ts alerts-wait)
const direct = (name: string, args: Word[]) =>
  (base(name) === "playground" && args[0]?.value === "alerts-wait") ||
  args.some(
    (a, k) => /(?:^|\/)playground\/cli\.ts$/.test(a.value) && args[k + 1]?.value === "alerts-wait",
  )

// The lexer drops a lone & no command follows, and ends a chain at a newline, so each lone & gets a no-op of its own after it, and a chain's line end, with the blank and comment lines after it, becomes a line continuation, but on a line that opens a heredoc, whose body starts at that newline
const ended = (text: string) =>
  text
    .replace(/(&&|\|\||\|&?)(?:[ \t]*(?:#[^\n'"`]*)?\n)+/g, (all, op: string, at: number) =>
      text.slice(text.lastIndexOf("\n", at) + 1, at).includes("<<")
        ? all
        : `${op} ${"\\\n".repeat(all.split("\n").length - 1)}`,
    )
    .replace(/(?<![&|<>;\\])&(?![&>])/g, "& :;")

const word0 = (c?: Command) => c?.words[0]?.value ?? ""
const OPENERS = new Set(["{", "if", "case", "for", "select", "until", "while"])
const CLOSERS = new Set(["}", "fi", "esac", "done"])
const CONTINUES = new Set([undefined, "&&", "||", "|", "|&"])

// Every command a loop repeats or a lone & sends to the background, read off the whole lexed list, so a holder the walk never visits (an assignment, a group) counts
function marks(all: Command[]): Set<Command> {
  const out = new Set<Command>()
  // the first index of what command i holds: its substitutions' and its group's commands, which the lexer puts right before it
  const holds = (i: number) => {
    let k = i
    while (k > 0 && all[k - 1]!.scope > all[i]!.scope) k--
    return k
  }
  // whether a chain or a pipe joins command i to the one before it; a subshell's follows reads ; whatever came before it, so its join is read off its chain
  const joined = (i: number) => {
    const c = all[i]!
    if (CONTINUES.has(c.follows)) return true
    const first = all[holds(i)]!
    const before = all[holds(i) - 1]
    if (!c.group || before?.scope !== c.scope) return false
    return !!c.chained || !!first.orRun || (!!before.detached && before.chain === first.chain)
  }
  for (const [i, c] of all.entries()) {
    if (c.repeated) {
      out.add(c)
      if (!["done", "for", "select"].includes(word0(c)))
        for (const n of all.slice(holds(i), i)) out.add(n)
    }
    if (c.follows !== "&") continue
    let k = holds(i) - 1
    if (k < 0 || all[k]!.scope !== c.scope) continue
    const end = k
    for (let depth = 0; ;) {
      const w = all[k]!.words.map((x) => (x.quoted ? "" : x.value))
      if (CLOSERS.has(w[0] ?? "")) depth++
      const lead = ["then", "do", "else"].includes(w[0] ?? "") ? w[1] : w[0]
      if (OPENERS.has(lead ?? "")) depth--
      const from = holds(k)
      if (depth <= 0 && !joined(k)) {
        k = from
        break
      }
      if (from === 0 || all[from - 1]!.scope !== c.scope) {
        k = from
        break
      }
      k = from - 1
    }
    for (const n of all.slice(k, end + 1)) out.add(n)
  }
  return out
}

async function walk(
  command: string,
  environment: Environment,
  cwd?: string,
  marked = new Set<Command>(),
): Promise<Seen[]> {
  const env: Env = {
    cwd,
    files: new Map(),
    known: knownVariables(command, environment, cwd),
    process: environment,
    vars: new Map(),
    visitShells: true,
  }
  const seen: Seen[] = []
  const lexed = lex(ended(command), env.known)
  for (const c of marks(lexed.commands)) marked.add(c)
  await run(lexed, env, async (cmd, parsed) => {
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
    for (const f of feeds(cmd.stdin))
      texts.push(...f.words.slice(1).map((w) => w.value.replace(CRON_TIME, "")))
  }
  for (const text of texts)
    for (const inner of await walk(text, environment))
      if (await runsWatcher(inner, environment, depth + 1)) return true
  return false
}

// A loop's pass, the watcher in a substitution or group whose holder a loop repeats, a detacher, a nohup or setsid before the program, or a list a lone & ends
function persistent({ cmd, parsed }: Seen, marked: Set<Command>): boolean {
  if (
    marked.has(cmd) ||
    (cmd.bareOf && marked.has(cmd.bareOf)) ||
    cmd.repeated ||
    DETACHERS.has(base(parsed.name))
  )
    return true
  const program = cmd.words.findIndex((w) => w === parsed.first)
  return cmd.words.slice(0, Math.max(program, 0)).some((w) => WRAPPERS.has(base(w.value)))
}

// The commands whose output a pipe into this one carries, those of a group, nested ones too, in place of its closing word
const feeds = (cmd?: Command): Command[] => (cmd ? (cmd.inner?.().flatMap(feeds) ?? [cmd]) : [])

// The scripts a line hands a shell or an eval, each judged as a line of its own, since its commands are lexed apart from the line's
async function scripts(text: string, environment: Environment, cwd?: string): Promise<string[]> {
  const known = knownVariables(text, environment, cwd)
  const env: Env = { cwd, files: new Map(), known, process: environment, vars: new Map() }
  const out: string[] = []
  for (const cmd of lex(text, known).commands) {
    const { args, name } = parse(cmd)
    if (name === "eval") out.push(args.map((a) => a.value).join(" "))
    if (!SHELLS.has(base(name))) continue
    const flag = args.findIndex((a) => /^-[a-z]*c[a-z]*$/.test(a.value))
    if (flag !== -1) out.push(args[flag + 1]?.value ?? "")
    else for (const t of await scriptStdin(cmd, env)) out.push(t.value)
  }
  return out.filter((t) => t.includes("alerts-wait"))
}

async function refused(
  text: string,
  environment: Environment,
  cwd?: string,
  depth = 0,
): Promise<boolean> {
  const marked = new Set<Command>()
  const seen = await walk(text, environment, cwd, marked)
  for (const s of seen)
    if (persistent(s, marked) && (await runsWatcher(s, environment, 0))) return true
  if (depth < DEPTH)
    for (const script of await scripts(text, environment, cwd))
      if (await refused(script, environment, cwd, depth + 1)) return true
  return false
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
    if (await refused(command, environment, cwd)) return REASON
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
