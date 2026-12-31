// PreToolUse hook: refuses the Bash shapes Claude Code stops on for permission, so a session gets a reason and carries on rather than waiting on a prompt no one answers. Claude Code stops on an rm or an rmdir whose target has two or more parts that start with an unguarded variable (`rm -rf $S/$m`, `rmdir $O/$s`, `rmdir $HOME/$s`, `rmdir $S/$v.d`), and runs one with a single such part (`rmdir "$O"/d`) or a variable after a name (`rmdir $S/p$v`); measured with headless probes. It also stops on an rm or an rmdir of a name directly in / (`rm -f /scratchpad_*`, `rmdir /x`), and runs one a level deeper (`rm -f /usr/x`) and a redirect into / (`echo x > /x`); measured. And it stops on a zsh form its reader does not know (ZSH_FORM), whatever the command does.

import { input } from "./input"
import { fromFactory, sessionOf, sessionRole } from "./role"
import { type Env, lex, run, UNKNOWN, type Visit } from "./shell"

// A `${VAR:?...}` stops the shell when VAR is empty, so it does not count: it is read as this literal, shown back as ${…:?}.
const GUARDED = /\$\{[A-Za-z_][A-Za-z0-9_]*:\?[^}]*\}/g
const GUARD = "__guarded__"
const VARIABLES_TO_STOP = 2

const variables = (path: string) =>
  path.split("/").filter((part) => part.startsWith(UNKNOWN)).length

// The path with each part the shell fills in shown as $…, since the reader keeps no variable's name.
const shown = (path: string) => path.replaceAll(UNKNOWN, "$…").replaceAll(GUARD, "${…:?}")

// rmdir runs guarded, while no-raw-delete refuses an rm whose path it cannot read, guarded or not, so an rm takes a literal path.
const FIX: Record<"rm" | "rmdir", string> = {
  rm: "Name each path literally: a file in your worktree or scratchpad with rm, anything else with playground rm <literal path> (in a script, removeScratch for a folder makeScratch made), and run it again.",
  rmdir: 'Guard each one as ${VAR:?} ("${S:?}/${m:?}"), or name a literal path, and run it again.',
}

const refuse = (name: "rm" | "rmdir", path: string) =>
  `no-prompt-stop hook refuses ${name} ${shown(path)}: Claude Code stops on a removal whose target has two or more parts that start with a variable and waits for a person, who is not there. ${FIX[name]}`

// A literal name directly in /, a glob or a trailing slash included.
const AT_ROOT = /^\/[^/\u0000]+\/?$/

// no-raw-delete refuses an rm of $TMPDIR, a word it cannot read and a folder outside both roots, so an rm moves to the scratchpad.
const AT_ROOT_FIX: Record<"rm" | "rmdir", string> = {
  rm: "Write and remove in the session's scratchpad, a folder there with playground rm <literal path>, and run it again.",
  rmdir: "Write and remove in $TMPDIR or the session's scratchpad, and run it again.",
}

const refuseAtRoot = (name: "rm" | "rmdir", path: string) =>
  `no-prompt-stop hook refuses ${name} ${path}: Claude Code stops on a removal of a name directly in / and waits for a person, who is not there. ${AT_ROOT_FIX[name]}`

// The zsh forms Claude Code's reader does not know, so it cannot rule out a removal in a command that holds one the shell expands: a parameter flag (`${(f)F}`), an expansion in an expansion (`${${F}}`, `${$(ls)}`) and a subscript flag with a word right after it (`${a[(r)x]}`); measured with probes, as `${=F}`, `${F:u}`, `$a[1]` and arithmetic (`${a[(i+1)%n]}`), which run, were.
const ZSH_FORM = /\$\{(?:\(|\$[{(]|\w+\[\([^()]*\)[\w$"'[])[^\s}]*\}*/y

// The first of those forms in a word or a heredoc's body, outside single quotes and past an escape.
function zshFormIn(source: string, heredoc = false): string | undefined {
  const outer: boolean[] = []
  let quoted = heredoc
  for (let i = 0; i < source.length; i++) {
    const at = source[i]
    ZSH_FORM.lastIndex = i
    const form = ZSH_FORM.exec(source)?.[0]
    if (form) return form
    if (at === "\\") i++
    else if (at === "'" && !quoted) {
      const close = source.indexOf("'", i + 1)
      if (close < 0) return
      i = close
    } else if (at === '"' && !(heredoc && !outer.length)) quoted = !quoted
    else if (at === "(" && (!quoted || source[i - 1] === "$")) {
      outer.push(quoted)
      quoted = false
    } else if (at === ")" && !quoted && outer.length) quoted = outer.pop()!
  }
}

// The first zsh form in a command that Claude Code cannot read, as typed; none in a comment, single quotes or a heredoc with a quoted end word, which hold it as text.
export function zshForm(command: string): string | undefined {
  if (!/\$\{(?:\(|\$|\w+\[\()/.test(command)) return
  for (const { redirects, words } of lex(command).commands) {
    for (const word of [...words, ...redirects.flatMap(({ target }) => target ?? [])]) {
      const form = zshFormIn(word.source ?? "")
      if (form) return form
    }
    for (const { body } of redirects) {
      const form = body?.unknown ? zshFormIn(body.value, true) : undefined
      if (form) return form
    }
  }
}

// What a session is told of a command Claude Code cannot read: `who` is whom it tells of a removal, since after a refused removal it sends no other form of it.
export const unreadReason = (who: string): string =>
  `Claude Code could not read this command, so it cannot rule out a removal. If it deletes nothing, write it again in plain syntax: for each line, \`echo "$F" | while read -r f; do ...; done\`; for another change, a tool such as tr, cut or printenv. ${removalAsk(who)}`

export const removalAsk = (who: string): string =>
  `If it deletes something, do not send it again in any form: say what you wanted to delete and why, to ${who}.`

const visit: Visit = async (_cmd, { args, name }) => {
  if (name !== "rm" && name !== "rmdir") return
  const operands = args.filter((a) => !a.value.startsWith("-"))
  const path = operands.find((a) => variables(a.value) >= VARIABLES_TO_STOP)
  if (path) return refuse(name, path.value)
  const atRoot = operands.find((a) => AT_ROOT.test(a.value))
  if (atRoot) return refuseAtRoot(name, atRoot.value)
}

async function inspect(raw: string) {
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
  const form = zshForm(toolInput.command)
  if (form) {
    const dispatcher = (await sessionRole(process.env, sessionOf(raw))) === "dispatcher"
    return `no-prompt-stop hook refuses ${form}: ${unreadReason(dispatcher ? "the owner" : "your manager")}`
  }
  if (!/\brm(?:dir)?\b/.test(toolInput.command)) return
  const command = toolInput.command.replace(GUARDED, GUARD)
  const directory = typeof cwd === "string" ? cwd : undefined
  // HOME, PWD and TMPDIR are counted as variables too, as Claude Code counts them, so nothing is filled in
  const env: Env = {
    cwd: directory,
    files: new Map(),
    known: {},
    process: {},
    vars: new Map(),
  }
  return run(lex(command, env.known), env, visit)
}

// Fails open: a call the hook cannot read runs, so a parser bug never blocks a Bash command.
export async function check(raw: string): Promise<string | undefined> {
  try {
    return await inspect(raw)
  } catch {
    return undefined
  }
}

if (import.meta.main) {
  const raw = await input("no-prompt-stop", "guard")
  const reason = (await fromFactory(raw)) ? await check(raw) : undefined
  if (reason) {
    console.error(reason)
    process.exit(2)
  }
}
