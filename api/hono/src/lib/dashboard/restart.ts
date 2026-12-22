import { readFileSync, renameSync, writeFileSync } from "node:fs"
import { join } from "node:path"

import { spawnEnv } from "@packages/env/api-hono"

import { checkoutRoot, readsLive } from "@/lib/dashboard/fixture"
import { unstickPath } from "@/lib/dashboard/unstick"
import { dataDir } from "@/lib/sessions/paths"

// A session whose Claude login expired, restarted from the app: spawn.sh closes the pane it opened, then resumes the same conversation on the account the owner just added, or with none on this Mac's own login, a reviewer or tester with --pr naming its PRs since spawn.sh refuses every checker start that names none, so no step needs a terminal, and on the model and the effort its resume record names, which a checker takes as effort alone. A fixture stack runs nothing: it clears the session's login block, as a fresh start would.

export type Run = (argv: string[]) => Promise<{ code: number; stderr: string; stdout: string }>

export type Restarted = { status: "restarted" } | { detail: string; status: "refused" }

const run: Run = async (argv) => {
  const child = Bun.spawn(argv, {
    env: spawnEnv(),
    stderr: "pipe",
    stdin: "ignore",
    stdout: "pipe",
  })
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ])
  return { code, stderr, stdout }
}

const said = (text: string) => text.trim().split("\n").at(-1) ?? ""

// Pure: the PRs a restart's resume names with --pr (its pr first, as spawn.sh sets an ended row's pr to the first named), since spawn.sh refuses every checker start that names no pull request: a checker's pr, then the rest of its prs, else null, as for a row naming only issues or extension items, which the route refuses before the close, failing closed; none for a session that is no checker or has no row.
const PULL = /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/[1-9]\d*$/

export const restartPrs = (
  checker: boolean,
  row?: { pr?: string; prs?: string[] },
): string[] | null | undefined => {
  if (!checker || !row) return undefined
  const prs = [...new Set([row.pr, ...(row.prs ?? [])].filter((u): u is string => !!u))]
  return prs.some((u) => PULL.test(u)) ? prs : null
}

// A file's text, or none where it does not read, since a resume record and a backend pin that are not there each add nothing.
const text = (path: string): string => {
  try {
    return readFileSync(path, "utf8")
  } catch {
    return ""
  }
}

// The words an exec line holds, split as Python's shlex.split does, since spawn.sh restore reads it that way: null where a quote never closes, which shlex refuses too.
const shellWords = (line: string): string[] | null => {
  const words: string[] = []
  let word = ""
  let seen = false
  for (let at = 0; at < line.length;) {
    const char = line[at]
    if (char === " " || char === "\t") {
      if (seen) words.push(word)
      word = ""
      seen = false
      at++
      continue
    }
    if (char === "'" || char === '"') {
      const quote = char
      let out = ""
      let next = at + 1
      while (next < line.length && line[next] !== quote) {
        out +=
          quote === '"' && line[next] === "\\" && next + 1 < line.length ? line[++next] : line[next]
        next++
      }
      if (next >= line.length) return null
      word += out
      seen = true
      at = next + 1
      continue
    }
    if (char === "\\") {
      word += line[at + 1]
      seen = true
      at += 2
      continue
    }
    word += char
    seen = true
    at++
  }
  if (seen) words.push(word)
  return words
}

const RESUME_KEYS = new Set(["--account", "--effort", "--model", "--pr"])

// The pairs an exec line names after its session id, read as spawn.sh restore reads them: null where the line is not a resume restore runs, so a record of another shape adds nothing.
const recordPairs = (name: string, data: string): Record<string, string> | null => {
  const exec = text(join(data, "resume", `${name}.sh`))
    .split("\n")
    .find((line) => line.startsWith("exec "))
  const words = exec && shellWords(exec)
  if (!words || words.length < 6) return null
  const extras = words.slice(6)
  const keys = extras.filter((_, at) => at % 2 === 0)
  if (
    extras.length % 2 !== 0 ||
    !words[1].endsWith("/scripts/spawn.sh") ||
    words[2] !== "resume" ||
    words[3] !== name ||
    new Set(keys).size !== keys.length ||
    !keys.every((key) => RESUME_KEYS.has(key))
  )
    return null
  return Object.fromEntries(keys.map((key, at) => [key, extras[at * 2 + 1]]))
}

// What a resume may add beside the pin spawn.sh keeps at <data>/backends/<name>: --model on the Claude backend alone, since spawn.sh refuses one beside a glm or a local pin (scripts/spawn.sh:2153 and 2154), and neither on a codex pin, which runs on the model its own CODEX_HOME names (scripts/spawn.sh:2049).
const pinCarries = (name: string, data: string): { effort: boolean; model: boolean } => {
  const pin = text(join(data, "backends", name))
    .trim()
    .split(/\s+/)
    .join(" ")
  if (pin === "codex openai") return { effort: false, model: false }
  return { effort: true, model: ["", "claude", "claude-code claude"].includes(pin) }
}

// The model and the effort a session's resume record names, so a Restart brings it back the way its last start ran it: none where no record reads, a checker its effort alone, since spawn.sh runs one on models.checker and refuses any other --model, and a session on another backend what its pin refuses.
export const resumeFlags = (
  name: string,
  { checker = false, data = dataDir() }: { checker?: boolean; data?: string } = {},
): { effort?: string; model?: string } => {
  const pairs = recordPairs(name, data)
  if (!pairs) return {}
  const carries = pinCarries(name, data)
  const flags: { effort?: string; model?: string } = {}
  if (carries.effort && pairs["--effort"]) flags.effort = pairs["--effort"]
  if (carries.model && !checker && pairs["--model"]) flags.model = pairs["--model"]
  return flags
}

// Pure: spawn.sh's two steps, a close by the pane's label and a resume of the same session id in its folder, with --account only when one is named, --effort and --model as its resume record names them, and --pr with a checker's prs, since the close ends its row.
export const restartArgv = (
  root: string,
  session: {
    account?: string
    cwd: string
    effort?: string
    model?: string
    name: string
    prs?: string[]
    sessionId: string
  },
): string[][] => {
  const spawn = join(root, "scripts", "spawn.sh")
  return [
    [spawn, "close", session.name],
    [
      spawn,
      "resume",
      session.name,
      session.cwd,
      session.sessionId,
      ...(session.account ? ["--account", session.account] : []),
      ...(session.effort ? ["--effort", session.effort] : []),
      ...(session.model ? ["--model", session.model] : []),
      ...(session.prs?.length ? ["--pr", session.prs.join(",")] : []),
    ],
  ]
}

// The fixture's restart: every login entry naming the session leaves ops-unstick's state, so its card clears as a real restart's would.
export function fixtureRestart(name: string, path = unstickPath()): void {
  const state = JSON.parse(readFileSync(path, "utf8")) as {
    blocked?: { kind?: string; name?: string }[]
  }
  state.blocked = (state.blocked ?? []).filter((e) => !(e.kind === "login" && e.name === name))
  writeFileSync(`${path}.tmp`, JSON.stringify(state, null, 2))
  renameSync(`${path}.tmp`, path)
}

export async function restartSession(
  session: {
    account?: string
    cwd: string
    name: string
    prs?: string[]
    remote?: true
    sessionId: string
  },
  {
    checker = false,
    data = dataDir(),
    live = readsLive(),
    root = checkoutRoot(),
    run: runCommand = run,
  }: { checker?: boolean; data?: string; live?: boolean; root?: string | null; run?: Run } = {},
): Promise<Restarted> {
  // spawn.sh resume refuses an --ssh probe's record, so the close before it would end the probe with nothing to bring it back
  if (session.remote)
    return {
      detail: `${session.name} runs on another machine over ssh, which spawn.sh does not resume: start it again instead`,
      status: "refused",
    }
  if (!live) {
    fixtureRestart(session.name)
    return { status: "restarted" }
  }
  if (!root) return { detail: "this API has no checkout to restart it from", status: "refused" }
  // The close ends the record with its pane, so the model and the effort it names are read before it
  const flags = resumeFlags(session.name, { checker, data })
  for (const argv of restartArgv(root, { ...session, ...flags })) {
    const result = await runCommand(argv)
    if (result.code !== 0)
      return {
        detail: said(result.stderr) || said(result.stdout) || `exit ${result.code}`,
        status: "refused",
      }
  }
  return { status: "restarted" }
}
