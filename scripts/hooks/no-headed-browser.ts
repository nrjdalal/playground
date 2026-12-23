// PreToolUse hook for every session run from this repo, through guards.ts: refuses an agent-browser call that opens a headed window (--headed, AGENT_BROWSER_HEADED set, or an extension with no headless launch arg), a playwright call with --headed, or one whose words it cannot read, as scripts/hooks/README.md's section states.
import { isAbsolute } from "node:path"

import { input } from "./input"
import {
  ASSIGN,
  type Command,
  type Env,
  examine,
  knownVariables,
  lex,
  program,
  resolveText,
  run,
  slotWords,
  type Text,
  unreadable,
  type Visit,
  type Word,
} from "./shell"
import { heldWord, namings, steadyNames } from "./steady"

type Environment = Record<string, string | undefined>

const GUARD = "no-headed-browser"
const TOOLS = /^(agent-browser|playwright)(?:@.*)?$/
const MENTION = /agent-browser|playwright/i
const OFF = new Set(["", "0", "false"])
const HEADLESS = new Set(["--headless", "--headless=new"])
// find's actions that run the words after them as a command, up to a ; or +
const FIND_RUNS = new Set(["-exec", "-execdir", "-ok", "-okdir"])

const refused = (form: string, tool = "agent-browser") =>
  `${GUARD} hook refused this ${tool} call: it opens a headed browser window (${form}), and every browser test runs headless (ui-verify skill). A headed window opens only on the owner's yes: tell your lead, who asks the owner with an Inbox decision (playground ask new); on that yes the owner runs the command with the ! prefix in the dispatcher's terminal, where it runs outside the hooks. To test, run it headless: drop --headed, leave AGENT_BROWSER_HEADED unset, and give an --extension session --args "--headless=new".`

const unread = (what: string) =>
  `${GUARD} hook refused this browser call: it cannot read ${what} before the command runs, so it cannot tell whether the call opens a headed window. Write each agent-browser or playwright word, and each AGENT_BROWSER_ variable it sets, literally.`

// A flag's values in the call, by `--flag value` and `--flag=value`, in order.
const flagValues = (values: string[], flag: string): string[] =>
  values.flatMap((v, k) =>
    v === flag && values[k + 1] !== undefined
      ? [values[k + 1]]
      : v.startsWith(`${flag}=`)
        ? [v.slice(flag.length + 1)]
        : [],
  )

// The one URL a word reads whole from a file by `$(cat <absolute path>)`, so a URL known only at run time can open; undefined when the file holds anything more
async function urlFromFile(word: Word, env: Env): Promise<Word | undefined> {
  const [path] = word.reads ?? []
  if (!/^"?\$\(cat [^\s|&;<>()]+\)"?$/.test(word.source ?? "")) return
  if (!path || unreadable(path) || !isAbsolute(path.value)) return
  const { unknown, value } = await resolveText(word, env)
  return !unknown && /^https?:\/\/\S+\n*$/.test(value) ? { quoted: true, value } : undefined
}

// The verdict on one agent-browser or playwright call: its words, the program name excluded, and the variables it runs with; playwright takes no value after --headed, so any --headed is headed there.
function judge(
  tool: string,
  words: Word[],
  variable: (name: string) => Text | undefined,
): string | undefined {
  const hidden = words.find((w) => unreadable(w))
  if (hidden) return unread(hidden.unknown ? `a word built from ${hidden.unknown}` : "a word")
  const values = words.map((w) => w.value)
  if (tool === "playwright") {
    const headed = values.find((v) => v === "--headed" || v.startsWith("--headed="))
    return headed ? refused(headed, tool) : undefined
  }
  const headed = values.find(
    (v, k) =>
      (v === "--headed" && values[k + 1] !== "false") ||
      (v.startsWith("--headed=") && v !== "--headed=false"),
  )
  if (headed) return refused(headed)
  const read = (name: string): string | undefined | null => {
    const text = variable(name)
    if (text === undefined) return undefined
    return unreadable(text) ? null : text.value
  }
  const flag = read("AGENT_BROWSER_HEADED")
  if (flag === null) return unread("the value of AGENT_BROWSER_HEADED")
  // agent-browser lowercases the value and never trims it (env_var_is_truthy, cli/src/flags.rs at v0.43.0)
  if (flag !== undefined && !OFF.has(flag.toLowerCase()))
    return refused(`AGENT_BROWSER_HEADED=${flag}`)
  const extensions = read("AGENT_BROWSER_EXTENSIONS")
  if (extensions === null) return unread("the value of AGENT_BROWSER_EXTENSIONS")
  if (flagValues(values, "--extension").length === 0 && !extensions) return
  const args = flagValues(values, "--args").at(-1) ?? read("AGENT_BROWSER_ARGS")
  if (args === null) return unread("the value of AGENT_BROWSER_ARGS")
  // agent-browser splits at a line break, and at a comma only before spaces or tabs and -- (split_launch_args, cli/src/flags.rs at v0.43.0)
  const launch = (args ?? "").split(/\r|\n|,(?=[ \t]*--)/).map((a) => a.trim())
  if (!launch.some((a) => HEADLESS.has(a)))
    return refused('an extension session with no "--headless=new" in its last --args')
}

export async function check(
  raw: string,
  environment: Environment = process.env,
): Promise<string | undefined> {
  try {
    const {
      cwd,
      tool_input: toolInput,
      tool_name: tool,
    } = JSON.parse(raw) as {
      cwd?: unknown
      tool_input?: { command?: unknown }
      tool_name?: unknown
    }
    if (tool !== "Bash" || typeof toolInput?.command !== "string") return
    const command = toolInput.command
    if (!MENTION.test(command.replace(/["'\\]/g, ""))) return
    const directory = typeof cwd === "string" ? cwd : undefined
    const env: Env = {
      cwd: directory,
      files: new Map(),
      known: knownVariables(command, environment, directory),
      process: {},
      vars: new Map(),
    }
    const lexed = lex(command, env.known)
    // a word built from a variable the line sets once, at its top level, reads as that value (`S=me; agent-browser --session $S`)
    const steadyAt = steadyNames(namings(command), lexed.commands)
    // the line's command each inner command run-slot or find runs came from, whose steady variables it reads
    const outer = new WeakMap<Command, Command>()
    // whether a word follows open with nothing before it on the line, or beside it in a pipeline or the background, that may write a file: a literal assignment or a bare cat alone, no redirect, and no PATH set, which picks the cat that runs
    const opens = (cmd: Command, before: Word | undefined) => {
      const place = lexed.commands.indexOf(outer.get(cmd) ?? cmd)
      const upTo = lexed.commands.slice(0, place + 1)
      const pathSet = upTo.some((c) => c.words.some((w) => /^PATH\+?=/.test(w.value)))
      const quiet = upTo.slice(0, -1).every((c) => {
        const ran = c.words.find((w) => !ASSIGN.test(w.value))
        return (
          (!ran || ran.value === "cat") && c.redirects.length === 0 && !c.words.some(unreadable)
        )
      })
      const alone = cmd.words.filter((w) => /`|[$<>]\(/.test(w.source ?? w.value)).length === 1
      const alongside = cmd.repeated || lexed.commands.some((c) => c.detached)
      return before?.value === "open" && place >= 0 && !alongside && !pathSet && alone && quiet
    }
    const visit: Visit = async (cmd, parsed, at) => {
      const { args, first, local, name, unread: hidden, xargs } = parsed
      // each command run-slot or find runs, with the assignments and wrappers before the program, which it inherits
      const before = first ? cmd.words.slice(0, Math.max(cmd.words.indexOf(first), 0)) : []
      const inner = (words: Word[]) => {
        const runs = { ...cmd, words: [...before, ...words] }
        outer.set(runs, outer.get(cmd) ?? cmd)
        return examine(runs, at, visit, false)
      }
      const slotted = slotWords(parsed)
      if (slotted?.length) return inner(slotted)
      if (program(name) === "find")
        for (const [k, a] of args.entries()) {
          if (!FIND_RUNS.has(a.value)) continue
          const rest = args.slice(k + 1)
          const end = rest.findIndex((w) => w.value === ";" || w.value === "+")
          const verdict = await inner(end === -1 ? rest : rest.slice(0, end))
          if (verdict) return verdict
        }
      if (hidden || (first && unreadable(first)))
        return unread(
          `the program it runs (it comes from ${first?.unknown ?? "a word it cannot read"})`,
        )
      const browser = TOOLS.exec(program(name))?.[1]
      if (!browser) return
      if (xargs !== undefined) return unread("the words xargs appends")
      const steady = steadyAt(outer.get(cmd) ?? cmd)
      const words = await Promise.all(
        args.map(async (w, k) =>
          unreadable(w)
            ? (heldWord(w, at, steady) ??
              (browser === "agent-browser" && opens(cmd, args[k - 1])
                ? await urlFromFile(w, at)
                : undefined) ??
              w)
            : w,
        ),
      )
      return judge(browser, words, (key) => {
        const set = local.get(key) ?? at.vars.get(key)
        if (set) return set
        const inherited = environment[key]
        return inherited === undefined ? undefined : { value: inherited }
      })
    }
    return await run(lexed, env, visit)
  } catch {
    // Fails open: a call the hook cannot parse runs, so a parser bug never blocks a Bash command.
    return undefined
  }
}

if (import.meta.main) {
  const reason = await check(await input("no-headed-browser", "guard"))
  if (reason) {
    console.error(reason)
    process.exit(2)
  }
}
