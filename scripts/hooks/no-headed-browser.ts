// PreToolUse hook for every session run from this repo, through guards.ts: refuses an agent-browser call that opens a headed window (--headed, AGENT_BROWSER_HEADED set, or an extension with no headless launch arg), or one whose words it cannot read, as scripts/hooks/README.md's section states.
import { input } from "./input"
import {
  type Env,
  examine,
  knownVariables,
  lex,
  program,
  run,
  slotWords,
  type Text,
  unreadable,
  type Visit,
  type Word,
} from "./shell"

type Environment = Record<string, string | undefined>

const GUARD = "no-headed-browser"
const TOOL = /^agent-browser(?:@.*)?$/
const MENTION = /agent-browser/i
const OFF = new Set(["", "0", "false"])
const HEADLESS = new Set(["--headless", "--headless=new"])

const refused = (form: string) =>
  `${GUARD} hook refused this agent-browser call: it opens a headed browser window (${form}), and every agent-browser session runs headless (ui-verify skill). A headed window opens only on the owner's yes: tell your lead, who asks the owner with an Inbox decision (playground ask new); on that yes the owner runs the command with the ! prefix in the dispatcher's terminal, where it runs outside the hooks. To test, run it headless: drop --headed, leave AGENT_BROWSER_HEADED unset, and give an --extension session --args "--headless=new".`

const unread = (what: string) =>
  `${GUARD} hook refused this agent-browser call: it cannot read ${what} before the command runs, so it cannot tell whether the call opens a headed window. Write each agent-browser word, and each AGENT_BROWSER_ variable it sets, literally.`

// A flag's values in the call, by `--flag value` and `--flag=value`, in order.
const flagValues = (values: string[], flag: string): string[] =>
  values.flatMap((v, k) =>
    v === flag && values[k + 1] !== undefined
      ? [values[k + 1]]
      : v.startsWith(`${flag}=`)
        ? [v.slice(flag.length + 1)]
        : [],
  )

// The verdict on one agent-browser call: its words, the program name excluded, and the variables it runs with.
function judge(words: Word[], variable: (name: string) => Text | undefined): string | undefined {
  const hidden = words.find((w) => unreadable(w))
  if (hidden) return unread(hidden.unknown ? `a word built from ${hidden.unknown}` : "a word")
  const values = words.map((w) => w.value)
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
  if (flag !== undefined && !OFF.has(flag.trim().toLowerCase()))
    return refused(`AGENT_BROWSER_HEADED=${flag}`)
  const extensions = read("AGENT_BROWSER_EXTENSIONS")
  if (extensions === null) return unread("the value of AGENT_BROWSER_EXTENSIONS")
  if (flagValues(values, "--extension").length === 0 && !extensions) return
  const args = flagValues(values, "--args").at(-1) ?? read("AGENT_BROWSER_ARGS")
  if (args === null) return unread("the value of AGENT_BROWSER_ARGS")
  const launch = (args ?? "").split(/[,\n]/).map((a) => a.trim())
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
    const visit: Visit = async (cmd, parsed, at) => {
      const { args, first, local, name, unread: hidden, xargs } = parsed
      const slotted = slotWords(parsed)
      if (slotted?.length) return examine({ ...cmd, words: slotted }, at, visit, false)
      if (hidden || (first && unreadable(first)))
        return unread(
          `the program it runs (it comes from ${first?.unknown ?? "a word it cannot read"})`,
        )
      if (!TOOL.test(program(name))) return
      if (xargs !== undefined) return unread("the words xargs appends")
      return judge(args, (key) => {
        const set = local.get(key) ?? at.vars.get(key)
        if (set) return set
        const inherited = environment[key]
        return inherited === undefined ? undefined : { value: inherited }
      })
    }
    return await run(lex(command, env.known), env, visit)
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
