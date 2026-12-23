// PreToolUse hook, acting for a factory session alone (role.ts): refuses a Bash command that prints the whole environment (a bare declare, env, export, printenv, set or typeset), since the environment holds tokens and the output lands in the transcript (13 Oct: a planning subagent's `env` printed this machine's GitHub and Slack tokens). `env VAR=x cmd` runs a command and passes, as do `set -e` and `export VAR=x`. It also refuses an unzip or a tar -x that would extract a private path (archive.ts).

import { extractions, READS_AS_EXTRACTION } from "./archive"
import { input, unreadText } from "./input"
import { fromFactory } from "./role"
import { type Env, knownVariables, lex, program, run, type Visit } from "./shell"
import { heldWord, namings, steadyNames } from "./steady"

const DECLARES = new Set(["declare", "export", "typeset"])

const refuse = (what: string) =>
  `no-env-dump hook refuses ${what}: it prints environment variables, tokens included, into the transcript. To check that a variable is set, run [ -n "\${VAR:-}" ] && echo set; to run a command with a variable, run env VAR=x <command>.`

const visit: Visit = async (cmd, { args, name }) => {
  if (name === "") {
    // an assignment (FOO=/usr/bin/env) is a value, not a program
    if (cmd.words.some((w) => !/^[A-Za-z_]\w*=/.test(w.value) && program(w.value) === "env"))
      return refuse("env with no command")
    return
  }
  if (name === "printenv") return refuse("printenv")
  if (name === "set" && args.length === 0) return refuse("a bare set")
  if (!DECLARES.has(name)) return
  const operands = args.filter((a) => !/^[-+]/.test(a.value))
  // -f and -F list functions, not variables
  if (operands.length === 0 && !args.some((a) => /^[-+]\w*[fF]/.test(a.value)))
    return refuse(`a bare ${name}`)
}

async function inspect(raw: string) {
  const {
    cwd,
    tool_input: toolInput,
    tool_name: tool,
  } = JSON.parse(raw) as {
    cwd?: string
    tool_input?: { command?: unknown }
    tool_name?: unknown
  }
  if (tool !== "Bash" || typeof toolInput?.command !== "string") return
  const { command } = toolInput
  // quotes and backslashes go first, since the shell reads e"n"v and \env as env
  const bare = command.replace(/["'\\]/g, "")
  if (/\b(?:declare|env|export|printenv|set|typeset)\b/.test(bare)) {
    const env = { files: new Map(), known: {}, process: {}, vars: new Map() }
    const reason = await run(lex(command), env, visit, true)
    if (reason) return reason
  }
  // judged after the rule above, so an archive call the reader throws on never hides a printed environment
  if (!/\b(?:bsdtar|tar|unzip)\b/.test(bare)) return
  const known = knownVariables(command, process.env, cwd)
  const lexed = lex(command, known)
  const steadyAt = steadyNames(namings(command), lexed.commands)
  const env: Env = {
    cwd,
    cwdSure: cwd,
    files: new Map(),
    hold: (word, cmd, here) => heldWord(word, here, steadyAt(cmd)),
    known,
    process: process.env,
    vars: new Map(),
  }
  return run(lexed, env, extractions())
}

// Fails closed only on a call that reads as an extraction: an error on any other call lets it run, so a parser bug never blocks every Bash command.
export async function check(raw: string): Promise<string | undefined> {
  try {
    return await inspect(raw)
  } catch (error) {
    if (!READS_AS_EXTRACTION.test(unreadText(raw))) return
    return `no-env-dump hook could not read this call (${error}), which reads as an extraction by unzip or tar, so it refuses it. Split it into plain commands and run them again.`
  }
}

if (import.meta.main) {
  const raw = await input("no-env-dump", "guard")
  const reason = (await fromFactory(raw)) ? await check(raw) : undefined
  if (reason) {
    console.error(reason)
    process.exit(2)
  }
}
