// PreToolUse hook, acting for a factory session alone (role.ts): refuses a headless `claude -p` or `claude --print` unless the same command sets CLAUDE_CODE_OAUTH_TOKEN for it, to a value it can read or one it checked is not empty, since the session's Bash shell lacks the token spawn.sh gave its claude and the run falls back to this machine's own login (21 eval runs billed an account paused at 98%), a session on Linux whose own account is that login aside, and unless it sets PLAYGROUND_ROLE when the session's role is not in its environment, so every role-gated hook acts on the run too.
import "../../packages/env/src/aliases"
import { basename, join } from "node:path"

import { dataDir } from "../../packages/env/src/data-dir"
import { readPolicy } from "../../packages/settings/src/rendered"
import { input } from "./input"
import { registryName, sessionOf, sessionRole } from "./role"
import { type Command, lex, marked, run, type Env, type Parsed, type Visit } from "./shell"
import { namings, NONE, type Steady, steadyNames } from "./steady"

const TOKEN = "CLAUDE_CODE_OAUTH_TOKEN"
const ROLE = "PLAYGROUND_ROLE"
// usage.keychainService's default, which the fix names when the policy sets none or cannot be read; a test holds it to the setting's.
export const KEYCHAIN_SERVICE = "playground-claude-oauth"

// The Keychain service the fix reads the token from, as the policy sets usage.keychainService.
const keychainOf = async (environment: Environment): Promise<string> => {
  const read = await readPolicy(dataDir(environment))
  const service = read.settings?.values["usage.keychainService"]
  return typeof service === "string" && service ? service : KEYCHAIN_SERVICE
}

type Environment = Record<string, string | undefined>

// The session's resume record, which spawn.sh writes at every herdr start and resume, and the account it names: its account line, a login the usage gate picked included, else its --account; undefined with no record.
async function recordOf(
  id: unknown,
  environment: Environment,
): Promise<{ account?: string } | undefined> {
  if (typeof id !== "string") return
  try {
    const name = await registryName(id, environment)
    if (!name) return
    const record = await Bun.file(join(dataDir(environment), "resume", `${name}.sh`)).text()
    const account = /^# account: (\S+)/m.exec(record)?.[1] ?? /--account (\S+)/.exec(record)?.[1]
    return { account }
  } catch {
    return
  }
}

// Whether the session runs on this machine's own login: its record names no account, or the one Claude Code keeps in .claude.json, matched in any case as spawn.sh matches it.
async function onStoredLogin(id: unknown, environment: Environment): Promise<boolean> {
  const record = await recordOf(id, environment)
  if (!record?.account) return !!record
  try {
    const folder = environment.CLAUDE_CONFIG_DIR || environment.HOME || ""
    const { oauthAccount } = await Bun.file(join(folder, ".claude.json")).json()
    return oauthAccount.emailAddress.toLowerCase() === record.account.toLowerCase()
  } catch {
    return false
  }
}

// The names that pick another login than the machine's own, and the wrappers that run claude as another user or with an environment the hook does not follow.
const PICKS_LOGIN = /^(?:ANTHROPIC_\w+|CLAUDE_\w+|HOME)$/
const SWITCHES = new Set(["doas", "env", "pkexec", "sudo"])

// An assignment whose value is one plain read, quoted or not.
const READS = /^\w+="?\$(?:(\w+)|\{(\w+)\})"?$/

// Whether a claude call sets the token to a value that cannot be empty: one the hook reads whole, or a plain read of a variable the line checked first, on the call itself or by an export before it.
function setsToken(
  cmd: Command,
  parsed: Parsed,
  env: Env,
  steadyAt: (cmd: Command) => Steady,
): boolean {
  const steady = steadyAt(cmd)
  const own = parsed.local.get(TOKEN)
  // a plain assignment holds the token in the shell alone, so claude never gets it
  if (!own && !steady.has(TOKEN) && steady.checked?.(TOKEN)) return true
  const token = own ?? (steady.exported?.(TOKEN) ? env.vars.get(TOKEN) : undefined)
  if (!token) return false
  if (!marked(token.value)) return token.value !== ""
  const read = READS.exec("source" in token ? String(token.source) : "")
  const key = read?.[1] ?? read?.[2]
  if (!own || !key) return false
  const value = steady.has(key) ? env.vars.get(key)?.value : undefined
  return !!steady.checked?.(key) || (!!value && !marked(value))
}

// Whether a claude call runs headless: --print, or -p alone or in a cluster of short options
export const headless = ({ args }: Parsed) =>
  args.some((a) => a.value === "--print" || /^-[A-Za-z]*p[A-Za-z]*$/.test(a.value))

const sets = (key: string, { local }: Parsed, env: Env) => {
  const value = local.get(key) ?? env.vars.get(key)
  return value !== undefined && value.value !== ""
}

export async function check(
  raw: string,
  environment: Environment = process.env,
  platform: NodeJS.Platform = process.platform,
): Promise<string | undefined> {
  try {
    const { tool_input: toolInput, tool_name: tool } = JSON.parse(raw) as {
      tool_input?: { command?: unknown }
      tool_name?: unknown
    }
    if (tool !== "Bash" || typeof toolInput?.command !== "string") return
    if (!/claude/.test(toolInput.command.replace(/["'\\]/g, ""))) return
    const id = sessionOf(raw)
    const role = await sessionRole(environment, id)
    if (!role) return
    const missing: string[] = []
    const lexed = lex(toolInput.command)
    const named = namings(toolInput.command)
    const steadyAt = steadyNames(named, lexed.commands)
    const visit: Visit = async (cmd, parsed, shell) => {
      if (parsed.name !== "claude" || !headless(parsed)) return
      // on Linux a session on the machine's own login bills its own account with no token, on a line that runs claude itself, names no other login and loads no environment the hook does not read, which leaves steadyNames nothing to hold
      const ownLogin =
        platform === "linux" &&
        steadyAt(cmd) !== NONE &&
        !cmd.words.some((w) => SWITCHES.has(basename(w.value))) &&
        ![...named.counts.keys()].some((key) => PICKS_LOGIN.test(key)) &&
        (await onStoredLogin(id, environment))
      if (!ownLogin && !setsToken(cmd, parsed, shell, steadyAt)) missing.push(TOKEN)
      if (!environment[ROLE] && !sets(ROLE, parsed, shell)) missing.push(ROLE)
      return missing.length ? "refuse" : undefined
    }
    const env = { files: new Map(), known: {}, process: {}, vars: new Map() }
    if (!(await run(lexed, env, visit))) return
    const account = (await recordOf(id, environment))?.account ?? "<your --account>"
    return `no-headless-login hook refuses a headless claude that does not set ${missing.join(" or ")}: without the token, or with an empty one, it bills this machine's own login, not your account, and without the role the factory's hooks pass it. The token is set once on the line, then checked, so a lookup that finds nothing stops the run; an account it finds nothing for is not stored, and playground accounts list names those that are. Run it as: tk="$(security find-generic-password -s ${await keychainOf(environment)} -a ${account} -w)"; [ -n "$tk" ] || exit 1; ${TOKEN}="$tk" ${ROLE}=${role} env -u CLAUDE_CONFIG_DIR -u ANTHROPIC_API_KEY claude -p ...`
  } catch {
    // Fails open: a call the hook cannot read runs, so a parser bug never blocks a Bash command.
    return undefined
  }
}

if (import.meta.main) {
  const reason = await check(await input("no-headless-login", "guard"))
  if (reason) {
    console.error(reason)
    process.exit(2)
  }
}
