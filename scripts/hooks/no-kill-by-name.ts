// PreToolUse hook, acting for a factory session alone (role.ts): refuses a Bash command that signals processes chosen by name, pattern or port (pkill, killall, fuser -k, or kill in a call that searches with pgrep, pidof, lsof, ps or fuser, the words after run-slot.sh's -- and an ssh call's remote line each read as the command), since a pattern matches the live dashboard and every worker's stack (31 Oct: a session ran pkill -f on its own watcher). It refuses a portless proxy stop with no port and a portless clean too, run by any launcher and behind portless's global flags, since each stops whichever proxy answers on 443, 80 or 1355. It refuses a kill of every process, a process group or its own group too (a pid operand of -1, a negative number or 0, as kill reads its words, xargs' input included), since one such call ends every session this user runs. A kill given a literal pid, $! or a pid file's contents passes, as does every search alone, `ps -p <pid>` and a proxy stop given `-p <port>`.

import { basename } from "node:path"

import { input, unreadText } from "./input"
import { fromFactory } from "./role"
import {
  argFile,
  examine,
  globSpells,
  lex,
  parse,
  program,
  run,
  shellSlot,
  SHELLS,
  slotFilled,
  slotWords,
  spelledText,
  sshCall,
  stdinOf,
  stdinPath,
  UNKNOWN,
  type Command,
  type Env,
  type Visit,
  type Word,
  type Xargs,
} from "./shell"

const BY_NAME = new Set(["killall", "pkill"])
// The programs whose name in a call, written out or as a glob that may match it (`pk?ll`), sends the call to the full read
const KILLS = ["fuser", "kill", "killall", "pkill"]
const SEARCHES = new Set(["fuser", "lsof", "pgrep", "pidof", "ps"])
const READS_ONLY = new Set(["--help", "--version", "-V", "-h"])
// The programs that run portless from a word of theirs: bunx portless, npx -p portless portless, pnpm dlx portless, yarn portless, node node_modules/portless/dist/cli.js
const LAUNCHERS = new Set(["bun", "bunx", "node", "npm", "npx", "pnpm", "pnpx", "yarn"])
// portless's global flags, which it strips before it reads the subcommand (cli.js:8188-8226), and the ones of them that take a value
const GLOBAL_FLAGS = new Set(["--cloudflare", "--funnel", "--lan", "--ngrok", "--tailscale"])
const GLOBAL_VALUED = new Set(["--ip", "--lan-ip-auto", "--script"])

const WAY_OUT =
  "Stop a background task with TaskStop, a dev stack with bun run dev:stop in its worktree, and a process you spawned with kill <pid> on the pid you hold ($! or its pid file)."

const refuse = (what: string, beside = "") =>
  `no-kill-by-name hook refuses ${what}: a name, pattern or port matches the live dashboard and every worker's stack, not only your own process. ${WAY_OUT}${beside}`

// `command -v pkill` and `pkill --help` only read; `command -v` counts only before the program, since pkill's own -v inverts its match
const readsOnly = (cmd: Command, first: Word | undefined, args: Word[]) => {
  const before = cmd.words.slice(0, first ? cmd.words.indexOf(first) : 0)
  return (
    before.some(
      (w, i) => program(w.value) === "command" && /^-[vV]$/.test(before[i + 1]?.value ?? ""),
    ) ||
    (args.length > 0 && args.every((a) => READS_ONLY.has(a.value)))
  )
}

// portless by its name, a path to it or its dist/cli.js, a package name's trailing @<version or tag> read past (npx portless@0.15.11)
const isPortless = (word: string) => {
  const name = word.replace(/(?<=.)@[^@/]*$/, "")
  return program(name) === "portless" || /(?:^|\/)portless\/dist\/cli\.js$/.test(name)
}

// The words after each word that may run portless: the program itself, or any word of a launcher's, so npx -p portless portless yields both readings and either may be the stop
const portlessRuns = (name: string, args: Word[]): string[][] => {
  const values = args.map((a) => a.value)
  if (isPortless(name)) return [values]
  if (!LAUNCHERS.has(name)) return []
  return values.flatMap((v, i) => (isPortless(v) ? [values.slice(i + 1)] : []))
}

// portless 0.15.11 with its global flags stripped: a proxy stop reads its port as cli.js:7048 does, the word after the first --port, else after the first -p, and with none probes 443, 80 and 1355 and stops whichever proxy answers (cli.js:2121); clean stops the proxy discoverState finds and takes no port (cli.js:6326-6330)
const probingStop = (words: string[]) => {
  const args = words.filter(
    (v, i) =>
      !GLOBAL_FLAGS.has(v) && !GLOBAL_VALUED.has(v) && !GLOBAL_VALUED.has(words[i - 1] ?? ""),
  )
  if (args[0] === "clean") return !args.slice(1).some((v) => v === "--help" || v === "-h")
  if (args[0] !== "proxy" || args[1] !== "stop") return false
  const flag = args.includes("--port") ? args.indexOf("--port") : args.indexOf("-p")
  return flag < 0 || !/^\d+$/.test(args[flag + 1] ?? "")
}

// ps given a pid (-p, -q, --pid, --quick-pid) checks that one process, which is the way out's own liveness check
const isSearch = (name: string, args: Word[]) =>
  SEARCHES.has(name) &&
  !(
    name === "ps" && args.some((a) => /^-[A-Za-z]*[pq]$|^-[pq]\d|^--(?:quick-)?pid\b/.test(a.value))
  )

// kill's words as kill reads them: a first word that is a signal option (-9, -KILL, -$SIG, -s X, -n X) or a list (-l, -L), then pid operands, every word after -- an operand, each read past the blanks and the plus sign kill's number parse skips. A group target is "all" for -1, 0, a pid past 32 bits, which zsh's kill cuts to one (4294967295 is -1), or a minus sign before a value the hook cannot read (`-$PGID`), else the process groups its negative operands name.
const groupTarget = (words: string[]): "all" | number[] => {
  let i = 0
  if (words[0] === "-l" || words[0] === "-L") return []
  if (words[0] === "-s" || words[0] === "-n") i = 2
  else if (words[0] !== "--" && words[0]?.startsWith("-")) i = 1
  if (words[i] === "--") i++
  const operands = words.slice(i).map((w) => w.trim().replace(/^\+/, ""))
  const wide = (w: string) => /^-?\d+$/.test(w) && Math.abs(Number(w)) > 2 ** 31 - 1
  if (
    operands.some(
      (w) => /^(?:-0*1|0+)$/.test(w) || wide(w) || (w.startsWith("-") && w.includes(UNKNOWN)),
    )
  )
    return "all"
  return operands.filter((w) => /^-\d+$/.test(w)).map((w) => Number(w.slice(1)))
}

export type Proc = { comm: string; pgid: number; ppid: number }
// The process table and the pid whose parents lead to the session, the hook's own by default
export type Table = { procs: Map<number, Proc>; self: number }

// One read of the process table through ps; an empty one when ps cannot be read, so every group reads as foreign
export function readTable(): Table {
  const procs = new Map<number, Proc>()
  try {
    const out = Bun.spawnSync(["/bin/ps", "-axo", "pid=,ppid=,pgid=,comm="], { stderr: "ignore" })
    for (const line of out.stdout.toString().split("\n")) {
      const m = line.trim().match(/^(\d+)\s+(\d+)\s+(\d+)\s+(.*)$/)
      if (m) procs.set(Number(m[1]), { comm: m[4]!, pgid: Number(m[3]), ppid: Number(m[2]) })
    }
  } catch {}
  return { procs, self: process.pid }
}

// The pids from `pid` up through its parents, at most 64 hops
const parents = (pid: number, procs: Map<number, Proc>) => {
  const chain: number[] = []
  for (let at = pid; at > 1 && chain.length < 64 && procs.has(at); at = procs.get(at)!.ppid)
    chain.push(at)
  return chain
}

// Whether a process group is the session's own: its leader (the pid the group is named for, still leading it) sits below the nearest claude above `self`, which a group the session started does and the pane's or another session's never does
const ownGroup = (pgid: number, { procs, self }: Table) => {
  const claude = parents(self, procs).find((pid) => basename(procs.get(pid)!.comm) === "claude")
  if (!claude || procs.get(pgid)?.pgid !== pgid) return false
  return parents(pgid, procs).slice(1).includes(claude)
}

// The words a kill xargs runs gets: its own, the -I string filled with what xargs reads from stdin and from each file GNU's -a names, else that input appended; its own alone when the hook cannot read stdin and no -a names a file. The input splits at blanks and at each -0 or -d delimiter too, so no item hides a pid behind a NUL or a comma, and an -a file or a delimiter the reader cannot read reads as an unread pid
const xargsWords = async (cmd: Command, args: Word[], xargs: Xargs, env: Env) => {
  const words = args.map((a) => a.value)
  if (!xargs) return words
  const files = (xargs.files ?? []).filter((f) => !stdinPath(f.file.value))
  const read = await Promise.all(files.map((f) => argFile(f, cmd, env)))
  const fed = await stdinOf(cmd, env)
  if (fed.unknown && files.length === 0) return words
  const delimiters = xargs.delimiters ?? []
  if (read.some((t) => t.unknown) || delimiters.includes(undefined))
    return [...words, `-${UNKNOWN}`]
  const texts = [...(fed.unknown ? [] : [fed.value]), ...read.map((t) => t.value)]
  const items = delimiters
    .reduce(
      (parts, d) => parts.flatMap((p) => p.split(d!)),
      texts.flatMap((t) => t.split(/\s+/)),
    )
    .filter(Boolean)
  const replace = xargs.replace
  return replace && words.some((w) => w.includes(replace))
    ? words.flatMap((w) =>
        w.includes(replace) ? items.map((item) => w.replaceAll(replace, () => item)) : [w],
      )
    : [...words, ...items]
}

// The line an ssh call runs on the other machine, lexed as its shell reads the words ssh joins with blanks; undefined for any other program or an ssh with no remote command
const remoteLine = (parsed: Parameters<typeof sshCall>[0]) => {
  const call = sshCall(parsed)
  return call?.remote.length ? lex(call.remote.map((w) => w.value).join(" ")) : undefined
}

async function inspect(raw: string, readProcs: () => Table) {
  let table: Table | undefined
  const { tool_input: toolInput, tool_name: tool } = JSON.parse(raw) as {
    tool_input?: { command?: unknown }
    tool_name?: unknown
  }
  if (tool !== "Bash" || typeof toolInput?.command !== "string") return
  // Quotes and backslashes go first, since the shell reads p"k"ill and \pkill as pkill. An ANSI-C string's words are read as the lexer decodes them (`$'pkill\x20-f'`). These pass the first look too: 2 or more back-to-back variable reads (`$P$Q`), whose joined name the reader resolves; a glob that may match a kill program (`/usr/bin/pk?ll`), matched on the disk; a brace list or zsh group, spelled out by spelledText (`/usr/bin/pk{i,x}ll`, `/usr/bin/pk(i|x)ll`); and a brace sequence joined to a name (`pk{i..i}ll`), which the reader reads as unread
  const decoded = toolInput.command.includes("$'")
    ? lex(toolInput.command)
        .commands.flatMap((c) => c.words.map((w) => w.value))
        .join(" ")
    : ""
  const spelled = spelledText(`${toolInput.command} ${decoded}`)
  // a second spelling reads each backslash escape as the word break printf, echo -e or $'…' may decode it to, so a name an escape ends (`pkill\0node`, a here-string's `$'pkill\nnode'`) passes too
  const breaks = spelled.replace(/\\(?:x[0-9A-Fa-f]{1,2}|[0-7]{1,4}|.)/g, " ")
  // a third decodes each hex, unicode and octal escape to the letter printf, echo -e or $'…' gives it, and reads the rest as blanks, so a name an escape spells a letter of (`p\x6bill`, `pki\154l`) passes too
  const letters = spelled.replace(
    /\\(?:x([0-9A-Fa-f]{1,2})|u([0-9A-Fa-f]{1,4})|U([0-9A-Fa-f]{1,8})|0?([0-7]{1,3})|.)/g,
    (_, x, u, U, octal) => {
      const code = x || u || U ? parseInt(x ?? u ?? U, 16) : octal ? parseInt(octal, 8) : NaN
      return code > 32 && code <= 0x10ffff ? String.fromCodePoint(code) : " "
    },
  )
  const bare = `${spelled} ${breaks} ${letters}`.replace(/["'\\]/g, "")
  // a kill's name may sit glued to an option it is the value of (`flock /tmp/l -cpkill`), so the first look takes it at a word's end too
  const namesKill =
    /(?:fuser|kill|killall|pkill)\b/.test(bare) ||
    /(?:\$\{?\w+\}?){2,}/.test(bare) ||
    /\w\{[^{}\s]*\.\.[^{}\s]*\}|\{[^{}\s]*\.\.[^{}\s]*\}\w/.test(bare) ||
    globSpells(bare, KILLS)
  if (!namesKill && !/\bportless\b/.test(bare)) return
  const lexed = lex(toolInput.command)
  const fresh = () => ({ files: new Map(), known: {}, process: {}, vars: new Map() })
  // the whole call is read for a search first, since a loop's `done < <(pgrep …)` is read after the kill it feeds
  let search: string | undefined
  const find: Visit = async (cmd, parsed, env) => {
    const slot = slotWords(parsed)
    if (slot?.length) return examine({ ...cmd, words: slot }, env, find, false)
    const far = remoteLine(parsed)
    if (far) return run(far, fresh(), find)
    if (isSearch(parsed.name, parsed.args)) search ??= parsed.name
    return undefined
  }
  await run(lexed, fresh(), find)
  // a pid xargs hands a shell it starts arrives as the -I string (`xargs -I{} sh -c 'kill {}'`)
  const handed = lexed.commands.flatMap((c) => parse(c).xargs?.replace || [])
  const visit: Visit = async (cmd, parsed, env) => {
    // run-slot.sh, typed bare or as a shell's script, runs the words after its -- as the command, with the input an xargs running run-slot hands that command alone, read as xargs fills it (slotFilled)
    const slot =
      slotWords(parsed) ??
      (SHELLS.has(parsed.name) ? shellSlot(parsed.args, parsed.name) : undefined)
    const typed = slot && { ...cmd, words: slot }
    const handsSlot =
      parsed.name === "run-slot.sh" && parsed.args.some((a, i) => i > 0 && a.value === "--")
    const slotted = !typed
      ? []
      : [typed, ...(handsSlot && parsed.xargs ? await slotFilled(typed, parsed.xargs, env) : [])]
    if (slotted.some((s) => s.words.length > 0)) {
      for (const s of slotted.filter((s) => s.words.length > 0)) {
        const verdict = await examine(
          s,
          env,
          (c, p, e) => visit(c, c === s ? { ...p, xargs: p.xargs ?? parsed.xargs } : p, e),
          false,
        )
        if (verdict) return verdict
      }
      return
    }
    // ssh runs its remote line on the peer, whose own dashboard and stacks a name, pattern or port matches as here, so that line is read as a call of its own
    const far = remoteLine(parsed)
    if (far) return run(far, { ...fresh(), visitShells: true }, visit)
    const { args, first, name, xargs } = parsed
    // a command the shell builds from a value the reader cannot read may be any kill, in a call whose text names one
    if (parsed.unread && namesKill)
      return refuse(
        "a command built from a value it cannot read, in a call that names a kill",
        " Write the program and its words out in the call.",
      )
    if (portlessRuns(name, args).some(probingStop))
      return refuse(
        "a portless proxy stop with no port, or a portless clean",
        " portless then probes 443, 80 and 1355 and stops whichever proxy answers, the live one every worktree routes through: stop your own proxy with portless proxy stop -p <its port>.",
      )
    if (BY_NAME.has(name) && !readsOnly(cmd, first, args)) return refuse(name)
    if (name === "fuser" && args.some((a) => /^-\w*k|^--kill\b/.test(a.value)))
      return refuse("fuser -k")
    const target = name === "kill" ? groupTarget(await xargsWords(cmd, args, xargs, env)) : []
    if (target === "all" || target.some((pgid) => !ownGroup(pgid, (table ??= readProcs()))))
      return `no-kill-by-name hook refuses a kill of every process, a process group or its own group: a pid operand of -1, a negative number or 0 signals every process this user may signal, a whole group or the caller's own group, the live dashboard and every session among them. ${WAY_OUT}`
    if (name !== "kill" || !search) return
    const fed =
      xargs ||
      args.some((a) => a.value.includes(UNKNOWN) || handed.some((h) => a.value.includes(h)))
    if (fed)
      return refuse(
        `a kill in a call that searches with ${search}`,
        ` Run a kill of a pid you hold in a Bash call of its own, apart from the search.`,
      )
  }
  return run(lexed, { ...fresh(), visitShells: true }, visit)
}

// Whether a call the reader could not read names a kill by name, or a kill beside a search for its pid.
const readsAsKill = (text: string) =>
  /(?:fkill|killall|pkill)\b/.test(text) ||
  (/\bkill\b/.test(text) && /\b(?:fuser|lsof|pgrep|pidof)\b/.test(text))

// Fails closed only on a call that reads as a kill by name: an error on any other call lets it run, so a parser bug never blocks every Bash command.
export async function check(
  raw: string,
  readProcs: () => Table = readTable,
): Promise<string | undefined> {
  try {
    return await inspect(raw, readProcs)
  } catch (error) {
    if (!readsAsKill(unreadText(raw))) return
    return `no-kill-by-name hook could not read this call (${error}), which reads as a kill by name, so it refuses it. Split it into plain commands and run them again.`
  }
}

if (import.meta.main) {
  const raw = await input("no-kill-by-name", "guard")
  const reason = (await fromFactory(raw)) ? await check(raw) : undefined
  if (reason) {
    console.error(reason)
    process.exit(2)
  }
}
