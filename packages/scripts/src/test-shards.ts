// test-shards.ts legs | files <shard>: CI's split of the suite into shards by tests/timings.json, each about BUDGET_MS of file time, so the suite's wall time stays near one shard's as it grows. With CLOCK_AHEAD_DAYS set, files splits the clock-ahead pass, which leaves out clock-exempt.ts's files and so needs fewer shards; legs lists every shard of the clocks this GitHub event runs (clocksFor), one matrix entry each.
import { clockExempt } from "./clock-exempt"

// recorded file time per shard, by CI's own merged times: 42 shards of two runs took 0.23 to 0.58 s of test step per second recorded (measured), so 420 s runs at most about 4 minutes, and each job's 33 s of set-up is paid by 12 shards rather than 21
export const BUDGET_MS = 420_000
const TIMINGS = "tests/timings.json"
// bun test's own file patterns
const PATTERN = "tests/**/*{.test,_test,.spec,_spec}.{ts,tsx,js,jsx,mts,cts,mjs,cjs}"

// the clock-ahead pass's own workflow and set-up: a pull request that changes one runs the pass
export const CLOCK_SETUP = [
  ".github/workflows/auto-check-build.yml",
  ".github/workflows/clock-ahead.yml",
  "packages/scripts/src/clock-exempt.ts",
  "packages/scripts/src/sandbox.ts",
  "packages/scripts/src/test-sandbox.ts",
  "packages/scripts/src/test-shards.ts",
  "tests/clock-ahead.ts",
]

// Pure: the clocks a GitHub event runs: a pull request runs the real one, and the clock-ahead pass too when it goes into main (a ship) or changes the pass's set-up; the daily run is the pass alone, and no event, a run by hand, is both.
export const clocksFor = (event: string | undefined, base: string, changed: string[]) => ({
  ahead:
    event !== "pull_request" ||
    base === "main" ||
    changed.some((path) => CLOCK_SETUP.includes(path)),
  real: !event || event === "pull_request",
})

// Pure: files longest first, each to the lightest shard (the first on a tie), as many shards as the total over budget needs; a file with no timing weighs the known files' mean, so new files spread, and it goes after them.
export function shards(
  timings: Record<string, number>,
  files: string[],
  budget: number,
): string[][] {
  const known = files.filter((file) => file in timings)
  const mean = known.length
    ? known.reduce((sum, file) => sum + timings[file]!, 0) / known.length
    : 0
  const weight = (file: string) => timings[file] ?? mean
  const order = [
    ...known.sort((a, b) => timings[b]! - timings[a]! || a.localeCompare(b)),
    ...files.filter((file) => !(file in timings)).sort(),
  ]
  const total = order.reduce((sum, file) => sum + weight(file), 0)
  const count = Math.max(1, Math.ceil(total / budget))
  const split: string[][] = Array.from({ length: count }, () => [])
  const load = Array.from({ length: count }, () => 0)
  for (const file of order) {
    const lightest = load.indexOf(Math.min(...load))
    split[lightest]!.push(file)
    load[lightest]! += weight(file)
  }
  return split
}

if (import.meta.main) {
  const [verb, shard] = process.argv.slice(2)
  const file = Bun.file(TIMINGS)
  const timings: Record<string, number> = (await file.exists())
    ? ((await file.json()).files ?? {})
    : {}
  const files = [...new Bun.Glob(PATTERN).scanSync(".")].sort()
  const real = shards(timings, files, BUDGET_MS)
  const ahead = shards(
    timings,
    files.filter((file) => !clockExempt(file)),
    BUDGET_MS,
  )
  const split = process.env.CLOCK_AHEAD_DAYS ? ahead : real
  const legs = (n: number, clock: string) =>
    Array.from({ length: n }, (_, i) => ({ clock, shard: i + 1 }))
  if (verb === "legs") {
    const event = process.env.GITHUB_EVENT_NAME
    // a pull request's checkout is its merge into the base, so the first parent is the base
    const changed =
      event === "pull_request"
        ? (await Bun.$`git diff --name-only --no-renames HEAD^1 HEAD`.text()).split("\n")
        : []
    const clocks = clocksFor(event, process.env.GITHUB_BASE_REF ?? "", changed)
    console.log(
      JSON.stringify({
        include: [
          ...legs(clocks.real ? real.length : 0, ""),
          ...legs(clocks.ahead ? ahead.length : 0, "30"),
        ],
      }),
    )
  } else if (verb === "files" && Number(shard) >= 1 && Number(shard) <= split.length)
    console.log(split[Number(shard) - 1]!.map((file) => `./${file}`).join("\n"))
  else {
    console.error(`usage: test-shards.ts legs | files <1-${split.length}>`)
    process.exit(2)
  }
}
