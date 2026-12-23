import { createHash } from "node:crypto"

import type { GateReading } from "./gate"
import type { Interval, Summary } from "./stats"
import type { Outcome } from "./tools"
import type { RunnerConfig } from "./versions"

// What served the model, read from its container: each a row prints.
export type Engine = {
  chatTemplate: string
  container: string
  draft: string
  hfHome: string | null
  image: string
  imageDigest: string
  parsers: string
  repo: string
  revision: string
  vllm: string
}

export type ToolsRow = {
  counts: Partial<Record<Outcome | "infra", number>>
  items: number
  passAll: number
  passAt1: Interval
  passes: number
}

export type Row = {
  at: string
  box: string
  bun: string
  config: string
  engine: Engine
  flags: string[]
  gateAfter: GateReading | null
  gateBefore: GateReading | null
  model: string
  nThrown: number
  nValid: number
  repoSha: string
  sets: Record<string, string>
  speed?: Record<string, Record<string, Summary>>
  tools?: ToolsRow
}

type Inspect = {
  Args: string[]
  Config: { Env: string[]; Image: string }
  Image: string
  Mounts: { Destination: string; Source: string }[]
  Name: string
}

// Pure: a flag's value in an argv, as --flag value or --flag=value; true for a bare flag; undefined when absent.
export const argOf = (args: string[], flag: string): string | true | undefined => {
  const at = args.findIndex((arg) => arg === flag || arg.startsWith(`${flag}=`))
  if (at < 0) return undefined
  if (args[at]!.includes("=")) return args[at]!.slice(flag.length + 1)
  const next = args[at + 1]
  return next === undefined || next.startsWith("--") ? true : next
}

// Pure: a JSON object's text with its keys sorted, so two spellings of one object compare equal; any other text as it is.
const canonicalJson = (text: string) => {
  try {
    const parsed: unknown = JSON.parse(text)
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
      ? JSON.stringify(
          Object.fromEntries(Object.entries(parsed).sort(([a], [b]) => a.localeCompare(b))),
        )
      : text
  } catch {
    return text
  }
}

// Pure: each server flag config v<N> pins that the container's args differ on, so every model is served the same.
export const serverDrift = (args: string[], server: RunnerConfig["server"]): string[] =>
  Object.entries(server).flatMap(([flag, want]) => {
    const got = argOf(args, flag)
    const same =
      want === true || got === true || got === undefined
        ? got === want
        : canonicalJson(got) === canonicalJson(want)
    return same ? [] : [`${flag} is ${got === undefined ? "not set" : got}, config wants ${want}`]
  })

// Pure: a path in the container as the host's path, through the mount that holds it.
const hostPath = (mounts: Inspect["Mounts"], path: string) => {
  const mount = mounts
    .filter((one) => path === one.Destination || path.startsWith(`${one.Destination}/`))
    .sort((a, b) => b.Destination.length - a.Destination.length)[0]
  return mount ? mount.Source + path.slice(mount.Destination.length) : null
}

// A full commit sha, the one form of a revision that never moves.
export const COMMIT = /^[0-9a-f]{40}$/

// The commit sha the HF cache's refs/<name> holds for a model's repo, or unknown when the ref is missing or holds anything else.
const readRef = async (
  readHost: (path: string) => Promise<string | null>,
  hfHome: string,
  repo: string,
  name: string,
) => {
  const text = (
    await readHost(`${hfHome}/hub/models--${repo.replace("/", "--")}/refs/${name}`)
  )?.trim()
  return text && COMMIT.test(text) ? text : "unknown"
}

// The engine record from `docker inspect`'s first entry, the image's repo digests, the server's /version, and a reader for the host's files.
export const engineOf = async (
  inspect: Inspect,
  digests: string[],
  vllm: string,
  readHost: (path: string) => Promise<string | null>,
): Promise<Engine> => {
  const args = inspect.Args
  // the image's entrypoint is vllm, so its args open on the serve subcommand, then the model
  const model = args[0] === "serve" ? args[1] : args[0]
  const repo = model && !model.startsWith("-") ? model : String(argOf(args, "--model") ?? "unknown")
  const env = Object.fromEntries(
    inspect.Config.Env.map((line) => [
      line.slice(0, line.indexOf("=")),
      line.slice(line.indexOf("=") + 1),
    ]),
  )
  const hfHome = env.HF_HOME ? hostPath(inspect.Mounts, env.HF_HOME) : null
  // serve runs the --revision it was started with, which never moves refs/main, so the flag wins; a branch or tag name is read through the cache's refs/<name>, so the row holds a commit sha or unknown
  const pinned = argOf(args, "--revision")
  const refName = typeof pinned === "string" ? pinned : "main"
  const revision =
    typeof pinned === "string" && COMMIT.test(pinned)
      ? pinned
      : hfHome
        ? await readRef(readHost, hfHome, repo, refName)
        : "unknown"
  const template = argOf(args, "--chat-template")
  const templatePath = typeof template === "string" ? hostPath(inspect.Mounts, template) : null
  const templateText = templatePath ? await readHost(templatePath) : null
  const spec = argOf(args, "--speculative-config")
  let draft = "none"
  if (typeof spec === "string") {
    try {
      const parsed = JSON.parse(spec) as { method?: string; num_speculative_tokens?: number }
      draft = `${parsed.method ?? "?"} x${parsed.num_speculative_tokens ?? "?"}`
    } catch {
      draft = spec
    }
  }
  return {
    chatTemplate:
      templateText !== null
        ? `sha256:${createHash("sha256").update(templateText).digest("hex").slice(0, 16)}`
        : typeof template === "string"
          ? `${template} (unread)`
          : "the model's own",
    container: inspect.Name.replace(/^\//, ""),
    draft,
    hfHome,
    image: inspect.Config.Image,
    imageDigest: digests[0] ?? inspect.Image,
    parsers: `tool ${argOf(args, "--tool-call-parser") ?? "none"}, reasoning ${argOf(args, "--reasoning-parser") ?? "none"}`,
    repo,
    revision,
    vllm,
  }
}

const HEAD = [
  "Model",
  "At",
  "Box",
  "Repo sha",
  "Config",
  "Sets",
  "Model repo",
  "Engine",
  "Gate before",
  "Gate after",
  "n_valid",
  "n_thrown",
  "Flags",
  "Speed",
  "Tools",
]

const fixed = (value: number, digits = 1) =>
  Number.isFinite(value) ? value.toFixed(digits) : "n/a"
const pct = (value: number) => `${fixed(value * 100)}%`
const gateCell = (reading: GateReading | null) =>
  reading
    ? `load5 ${reading.load5}, ${fixed(reading.memAvailableGiB)} GiB free, ${reading.running}/${reading.waiting} running/waiting, ${reading.ciUnits.length} ci, ${reading.gpuPids.length} GPU pids`
    : "n/a"

// Pure: the row as one Markdown table line, every Shape field in its cells.
export const renderRow = (row: Row): string => {
  const speed = Object.entries(row.speed ?? {})
    .map(
      ([cell, figures]) =>
        `${cell}: ${Object.entries(figures)
          .map(
            ([name, s]) =>
              `${name} ${fixed(s.median)} (${fixed(s.min)}..${fixed(s.max)}, ${pct(s.spread)})`,
          )
          .join(", ")}`,
    )
    .join("<br>")
  const tools = row.tools
    ? `pass@1 ${pct(row.tools.passAt1.mean)} [${pct(row.tools.passAt1.low)}, ${pct(row.tools.passAt1.high)}], pass^${row.tools.passes} ${pct(row.tools.passAll)}, ${row.tools.items} items; ${Object.entries(
        row.tools.counts,
      )
        .map(([outcome, count]) => `${outcome} ${count}`)
        .join(", ")}`
    : ""
  const e = row.engine
  const cells = [
    row.model,
    row.at,
    row.box,
    row.repoSha.slice(0, 12),
    row.config,
    Object.entries(row.sets)
      .map(([suite, pin]) => `${suite} ${pin}`)
      .join(", "),
    `${e.repo}@${e.revision.slice(0, 12)}`,
    `vLLM ${e.vllm}, ${e.imageDigest}, template ${e.chatTemplate}, ${e.parsers}, draft ${e.draft}, Bun ${row.bun}`,
    gateCell(row.gateBefore),
    gateCell(row.gateAfter),
    String(row.nValid),
    String(row.nThrown),
    row.flags.join(", ") || "none",
    speed,
    tools,
  ]
  return `| ${cells.map((cell) => cell.replaceAll("|", "\\|")).join(" | ")} |`
}

// Pure: results.md's text with the row added, its header first when the file is new.
export const withRow = (existing: string | null, row: Row): string =>
  `${existing?.trimEnd() || `# Model evals\n\n| ${HEAD.join(" | ")} |\n|${HEAD.map(() => " --- ").join("|")}|`}\n${renderRow(row)}\n`
