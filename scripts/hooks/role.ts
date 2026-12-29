// A session's factory role, which the hooks read: PLAYGROUND_ROLE, else the role its name in Claude Code's registry, or a Codex thread's name, gives, through the roster's kind for that name first and the name itself second, since a session resumed without its settings (playbook's SPAWN.md, Role and settings) lacks the env var, else "" for a session outside the factory.
import "../../packages/env/src/aliases"
import { readFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"

// By relative source path, never through @packages/config: every guard imports this file from the main checkout, so it reads the source whatever that checkout's node_modules and dist hold, and no failed build or missing link makes a PreToolUse guard refuse every call it guards.
import {
  DISPATCHER_SLOT_LABELS,
  FACTORY_ROLE_OF_KIND,
  isRosterKind,
  roleOfName,
  type RosterKind,
  setSessionNames,
  slotOfName,
} from "../../packages/config/src/kinds"
import { dataDirOf } from "../../packages/env/src/data-dir"

export { roleOfName }

// The roles a manager runs under: the dispatcher's and the leads'.
export const MANAGER_ROLES = new Set(["dispatcher", "lead", "manager"])

type Environment = Record<string, string | undefined>

let names: Promise<void> | undefined

// The machine's managers' names, which roleOfName places a name by, read once a process through setting.ts, since a hook cannot load @packages/settings; a read that fails keeps a fresh install's.
export function loadNames(environment: Environment = process.env): Promise<void> {
  names ??= (async () => {
    try {
      const setting = join(import.meta.dir, "../../packages/scripts/src/playground/setting.ts")
      const read = Bun.spawn(["bun", setting, "sessions.names", "sessions.aliases"], {
        env: { ...process.env, ...environment },
        stderr: "ignore",
        stdout: "pipe",
      })
      const [names, aliases] = (await new Response(read.stdout).text()).trim().split("\n")
      if ((await read.exited) === 0)
        setSessionNames({ aliases: JSON.parse(aliases!), names: JSON.parse(names!) })
    } catch {}
  })()
  return names
}

// The session's name from Claude Code's registry, the file whose sessionId is this session's.
export async function registryName(
  sessionId: string,
  environment: Environment = process.env,
): Promise<string | undefined> {
  const dir = join(environment.CLAUDE_CONFIG_DIR || join(homedir(), ".claude"), "sessions")
  // Read in sync, and parsed only when its text can hold the id (names it, or holds a backslash that may escape it), since a guard reads it on every call; a leading byte-order mark is dropped, as Bun.file's json() drops it
  for (const file of new Bun.Glob("*.json").scanSync(dir)) {
    try {
      const text = readFileSync(join(dir, file), "utf8")
      if (!text.includes(sessionId) && !text.includes("\\")) continue
      const entry = JSON.parse(text.replace(/^\uFEFF/, "")) as {
        name?: unknown
        sessionId?: unknown
      }
      if (entry.sessionId === sessionId && typeof entry.name === "string") return entry.name
    } catch {}
  }
}

// Whether the hook input's session is the lead of that kind: the lead role, and its name in Claude Code's registry has the roster's kind; a read that throws names no one.
async function leadOf(
  raw: string,
  kind: "builder" | "ops",
  environment: Environment,
): Promise<boolean> {
  try {
    const session = sessionOf(raw)
    if (typeof session !== "string" || (await sessionRole(environment, session)) !== "lead")
      return false
    const name = await registryName(session, environment)
    return name !== undefined && (await rosterKind(name, environment)) === kind
  } catch {
    return false
  }
}

// Whether a command may set the role variable a lead's pass reads, or source a file that may: the pass then goes, since the hook reads the role from its own launch.
export const namesRole = (command: string): boolean =>
  /PLAYGROUND_ROLE/.test(command) || /(?:^|[\s;&|({`])(?:source|\.)\s/.test(command)

export const opsLead = (raw: string, environment: Environment = process.env) =>
  leadOf(raw, "ops", environment)

export const builderLead = (raw: string, environment: Environment = process.env) =>
  leadOf(raw, "builder", environment)

// A Codex thread's name, the last one Codex's session index holds for its id, or undefined when CODEX_HOME is unset or the index cannot be read.
export async function codexName(
  sessionId: string,
  environment: Environment = process.env,
): Promise<string | undefined> {
  if (!environment.CODEX_HOME) return
  let name: string | undefined
  try {
    const index = await Bun.file(join(environment.CODEX_HOME, "session_index.jsonl")).text()
    for (const line of index.split("\n")) {
      try {
        const entry = JSON.parse(line) as { id?: unknown; thread_name?: unknown }
        if (entry.id === sessionId && typeof entry.thread_name === "string")
          name = entry.thread_name
      } catch {}
    }
  } catch {}
  return name
}

const nameOf = async (sessionId: string, environment: Environment): Promise<string> =>
  (await registryName(sessionId, environment)) ?? (await codexName(sessionId, environment)) ?? ""

// The roster's kind for a name, or undefined when the roster has no entry of that name with a kind on the list, or cannot be read.
export async function rosterKind(
  name: string,
  environment: Environment = process.env,
): Promise<RosterKind | undefined> {
  const path = join(dataDirOf(environment), "roster.json")
  try {
    const roster = (await Bun.file(path).json()) as {
      agents?: { kind?: unknown; name?: unknown }[]
    }
    const kind = roster.agents?.find((agent) => agent?.name === name)?.kind
    return isRosterKind(kind) ? kind : undefined
  } catch {
    return
  }
}

// The role the roster's kind for a name gives, or "" when the roster has no entry of that name with a kind on the list, or cannot be read.
export async function rosterRole(
  name: string,
  environment: Environment = process.env,
): Promise<string> {
  const kind = await rosterKind(name, environment)
  return kind ? FACTORY_ROLE_OF_KIND[kind] : ""
}

// Whether a session's name is a dispatcher's with a number that is no place in the factory, or its roster row holds a slot that is none.
export async function strayDispatcher(env: Environment, sessionId: unknown): Promise<boolean> {
  try {
    const name = await nameOf(String(sessionId), env)
    const numbers = /(?:-\d+)+$/.exec(name)?.[0] ?? ""
    // a single -2 is always a place, so the second dispatcher's calls never wait for the set names
    if (numbers && numbers !== "-2") {
      await loadNames(env)
      const bases = [...numbers.matchAll(/-/g)].map((dash) =>
        name.slice(0, dash.index - numbers.length),
      )
      if (!slotOfName(name) && bases.some(slotOfName)) return true
    }
    const roster = await Bun.file(join(dataDirOf(env), "roster.json")).json()
    const slot = roster.agents.find((a: { name?: unknown }) => a?.name === name)?.slot
    return Boolean(slot) && !DISPATCHER_SLOT_LABELS[Number(slot) - 1]
  } catch {
    return false
  }
}

// The names of the roster's live rows (`live` in scripts/roster-statuses.json, read here rather than imported, so role.ts loads from a bare checkout), or none when either cannot be read; an ended row's name (probe-dashboard) is an everyday word again.
export async function rosterNames(environment: Environment = process.env): Promise<string[]> {
  const path = join(dataDirOf(environment), "roster.json")
  try {
    const { live } = (await Bun.file(
      join(import.meta.dir, "..", "roster-statuses.json"),
    ).json()) as {
      live: string[]
    }
    const roster = (await Bun.file(path).json()) as {
      agents?: { name?: unknown; status?: unknown }[]
    }
    return (roster.agents ?? []).flatMap((agent) =>
      typeof agent?.name === "string" && live.includes(String(agent.status)) ? [agent.name] : [],
    )
  } catch {
    return []
  }
}

// "" when none tells: a registry that cannot be read places no session in the factory.
export async function sessionRole(environment: Environment, sessionId: unknown): Promise<string> {
  if (environment.PLAYGROUND_ROLE) return environment.PLAYGROUND_ROLE
  if (typeof sessionId !== "string") return ""
  try {
    const name = await nameOf(sessionId, environment)
    const role = name && (await rosterRole(name, environment))
    if (role) return role
    await loadNames(environment)
    return roleOfName(name)
  } catch {
    return ""
  }
}

// Whether a hook's input comes from a factory session: the hooks that guard the factory alone pass the owner's own sessions untouched, which load them too from the project settings.
export async function fromFactory(
  raw: string,
  environment: Environment = process.env,
): Promise<boolean> {
  return (await sessionRole(environment, sessionOf(raw))) !== ""
}

// The hook input's session_id, or undefined when the input does not read.
export function sessionOf(raw: string): unknown {
  try {
    return (JSON.parse(raw) as { session_id?: unknown }).session_id
  } catch {
    return undefined
  }
}
