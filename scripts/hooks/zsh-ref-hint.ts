// A hint guards.ts adds to a Bash call it lets run, never a guard: zsh reads some letters after `$NAME:` as a modifier, in double quotes too, so `git show $H:hooks/x` asks git for another ref, and sessions answer git's error with the wrong fix. Every error in it gives no hint.
import { gitCommand } from "./no-stash"
import { fromFactory } from "./role"
import { type Env, knownVariables, lex, program, run, type Visit } from "./shell"

type Environment = Record<string, string | undefined>

// each letter zsh 5.9 changes a parameter by, past the ones that only change how the next one acts (`:web/x` reads as `:we`); it leaves `:docs` and `:packages` as written
const TRAP = /\$[A-Za-z_]\w*:[Ffgw]*[APQacehlqrstu]/
// a shell of another name, or a remote one, which may read the ref as written
const OTHER_SHELL = /(?:^|[\s;&|(/])(?:ba|da|k|s)?sh\s/
// a single-quoted part, an escaped character, or a double-quoted part, whose quotes stay so `"$H":x` holds no trap
const PARTS = /'[^']*'|\\[\s\S]|"(?:\\[\s\S]|[^"\\])*"/g
const read = (source: string) =>
  source.replace(PARTS, (part) => (part[0] === '"' ? part.replace(/\\[\s\S]/g, " ") : " "))

const HINT =
  "zsh-ref-hint: this git call holds a ref of the form `$NAME:path`. zsh reads some letters after `$NAME:` as a modifier, such as t, r, e and s, inside double quotes too, so git can get a ref other than the one written. The form zsh leaves alone is `${NAME}:path`."

const visit: Visit = async (_cmd, { args, name }) => {
  if (name !== "git") return
  const { rest } = gitCommand(args)
  const end = rest.findIndex((word) => word.value === "--")
  const refs = end === -1 ? rest : rest.slice(0, end)
  return refs.some(({ source }) => source && TRAP.test(read(source))) ? HINT : undefined
}

export async function hint(
  raw: string,
  environment: Environment = process.env,
): Promise<string | undefined> {
  try {
    const { cwd, tool_input, tool_name, turn_id } = JSON.parse(raw)
    const command: unknown = tool_input?.command
    if (tool_name !== "Bash" || turn_id !== undefined || typeof command !== "string") return
    if (!TRAP.test(command) || OTHER_SHELL.test(command)) return
    if (program(environment.SHELL ?? "zsh") !== "zsh" || !(await fromFactory(raw, environment)))
      return
    const known = knownVariables(command, environment, cwd)
    const env: Env = { cwd, files: new Map(), known, process: environment, vars: new Map() }
    // a walk that hangs gives no hint, inside the runner's timeout, which would refuse the call
    return await Promise.race([
      run(lex(command, known), env, visit),
      Bun.sleep(1_000).then(() => undefined),
    ])
  } catch {
    return
  }
}
