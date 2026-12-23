import { appendFileSync, mkdirSync, readFileSync } from "node:fs"
import { dirname, join } from "node:path"

import { dataDir } from "@packages/env/data-dir"

import { GH_TIMEOUT_MS } from "./gh-read"

// Who spends the gh account's points: one JSON line a reading of GitHub's own count (the gh-spend beat, hourly) and one a run of each fixed caller. `bun packages/scripts/src/gh-spend.ts [hour]` sums them.
export const spendLog = (data = dataDir()): string => join(data, "ops", "log", "gh-spend.jsonl")

const LIMITS = ["core", "graphql"] as const
type Limit = { limit: number; remaining: number; reset: number; used: number }
export type Reading = {
  at: string
  limits: Record<(typeof LIMITS)[number], Limit>
  login: string
  suspect?: true
}
// atLeast: a call in it hides its cost (gh pr view, a paginated read), so it counts as 1 point and the true sum may be higher.
export type Points = { atLeast?: true; core: number; graphql: number }
export type Spent = Points & { at: string; caller: string; login: string }

// GitHub's count as one line; it reads suspect when used and remaining cannot both be true, as an answer of 0 left with 0 used once did.
export const readingOf = (answer: string, at: string, login: string): Reading => {
  const { resources } = JSON.parse(answer) as { resources: Reading["limits"] }
  const pick = ({ limit, remaining, reset, used }: Limit): Limit => ({
    limit,
    remaining,
    reset,
    used,
  })
  const limits = { core: pick(resources.core), graphql: pick(resources.graphql) }
  const fits = LIMITS.every(
    (name) => limits[name].remaining === Math.max(0, limits[name].limit - limits[name].used),
  )
  return { at, limits, login, ...(!fits && { suspect: true as const }) }
}

// What one gh call spent, from its arguments and answer: a GraphQL query's own rateLimit { cost }, 1 for a REST call, and at least 1 where gh shows no cost.
export const pointsOf = (args: string[], out: string): Points => {
  if (args[0] !== "api") return { atLeast: true, core: 0, graphql: 1 }
  if (args[1] === "rate_limit") return { core: 0, graphql: 0 }
  if (args[1] !== "graphql")
    return { core: 1, graphql: 0, ...(args.includes("--paginate") && { atLeast: true as const }) }
  const costs = [...out.matchAll(/"rateLimit":\s*\{\s*"cost":\s*(\d+)/g)].map((m) => Number(m[1]))
  return costs.length > 0
    ? { core: 0, graphql: costs.reduce((sum, cost) => sum + cost, 0) }
    : { atLeast: true, core: 0, graphql: 1 }
}

const plus = (a: Points, b: Points): Points => ({
  core: a.core + b.core,
  graphql: a.graphql + b.graphql,
  ...((a.atLeast || b.atLeast) && { atLeast: true as const }),
})

// One run's points, added call by call; take answers them and starts the next run at 0.
export const tally = () => {
  let sum: Points = { core: 0, graphql: 0 }
  return {
    add: (args: string[], out: string) => {
      sum = plus(sum, pointsOf(args, out))
    },
    take: (): Points => {
      const taken = sum
      sum = { core: 0, graphql: 0 }
      return taken
    },
  }
}

// The account a gh call here spends, by its login name alone; a token in the environment outranks the login, and nothing of it is read.
export const ghLogin = (env: NodeJS.ProcessEnv = process.env): string => {
  if (env.GH_TOKEN || env.GITHUB_TOKEN) return "env token"
  const run = Bun.spawnSync(["gh", "config", "get", "user", "-h", "github.com"], {
    env,
    stderr: "ignore",
    timeout: GH_TIMEOUT_MS,
  })
  return run.stdout.toString().trim() || "unknown"
}

// Adds one caller's line, unless it spent nothing; a log that cannot be written never fails the caller.
export const logSpent = (caller: string, points: Points, login = ghLogin): void => {
  if (points.core + points.graphql === 0) return
  try {
    const path = spendLog()
    const line: Spent = { at: new Date().toISOString(), caller, login: login(), ...points }
    mkdirSync(dirname(path), { recursive: true })
    appendFileSync(path, `${JSON.stringify(line)}\n`)
  } catch {}
}

// One line of the log, or nothing for one a power cut left short.
export const lineOf = (line: string): Reading | Spent | undefined => {
  try {
    return JSON.parse(line)
  } catch {}
}

const WINDOW_MS = 3600_000
const clock = (ms: number): string => `${new Date(ms).toISOString().slice(11, 16)}Z`

// One reading against the callers' lines: GitHub counts used from its window's start, an hour before the reset, so the lines from that start to the reading are the ones it holds, and what they leave is the sessions'. The callers' lines from there to the reset stand apart, with no count to take them from.
export const summary = (log: string, hour?: string): string => {
  const lines = log.split("\n").flatMap((line) => lineOf(line) ?? [])
  const reading = lines.findLast(
    (line): line is Reading => "limits" in line && (!hour || line.at.startsWith(hour)),
  )
  if (!reading) return `no reading${hour ? ` in ${hour}` : ""}`
  if (reading.suspect)
    return `the reading at ${reading.at} is suspect: used and remaining cannot both be true\n${JSON.stringify(reading.limits)}`
  const at = Date.parse(reading.at)
  return LIMITS.map((name) => {
    const { limit, reset, used } = reading.limits[name]
    const from = reset * 1000 - WINDOW_MS
    const until = reset * 1000
    const before = new Map<string, Points>()
    const after = new Map<string, Points>()
    for (const line of lines) {
      const time = Date.parse(line.at)
      if ("limits" in line || line.login !== reading.login || time < from || time >= until) continue
      const callers = time > at ? after : before
      if (line[name] > 0)
        callers.set(line.caller, plus(callers.get(line.caller) ?? { core: 0, graphql: 0 }, line))
    }
    const rowsOf = (callers: Map<string, Points>) =>
      [...callers]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([caller, points]) => ({
          sum: `${points.atLeast ? "at least " : ""}${points[name]}`,
          caller,
        }))
    const known = [...before.values()].reduce((sum, points) => sum + points[name], 0)
    const loose = [...before.values()].some((points) => points.atLeast)
    const later = rowsOf(after).map(({ caller, sum }) => `${caller} ${sum}`)
    return [
      `${name}, ${clock(from)} to ${clock(at)}, ${reading.login}: ${used} of ${limit} points`,
      ...rowsOf(before).map(({ caller, sum }) => `  ${caller}: ${sum}`),
      `  sessions and other callers: ${loose ? "at most " : ""}${Math.max(0, used - known)}`,
      ...(later.length > 0 ? [`  after the reading, to ${clock(until)}: ${later.join(", ")}`] : []),
    ].join("\n")
  }).join("\n")
}

if (import.meta.main) {
  const hour = process.argv[2]
  if (hour && !/^\d{4}-\d{2}-\d{2}T\d{2}$/.test(hour)) {
    console.error("Usage: bun packages/scripts/src/gh-spend.ts [hour in UTC, as 2026-12-23T07]")
    process.exit(1)
  }
  console.log(summary(readFileSync(spendLog(), "utf8"), hour))
}
