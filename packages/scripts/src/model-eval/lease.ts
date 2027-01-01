import type { Ran } from "./gate"

// One argument in the shape a shell reads, so a reason holding an apostrophe stays one word.
const shq = (word: string): string => `'${word.replaceAll("'", `'\\''`)}'`

// model-eval's leases live in the main machine's table, which a run on the peer reaches by ssh when MODEL_EVAL_LEASES_SSH names "<user@host>:<repo path>", with bun by its path, since ssh's PATH holds none; without it they go in the local table, which holds no other machine's lease.
export const leaseArgv = (via: string | undefined, args: string[]): string[] => {
  if (!via) return ["bun", "--no-env-file", `${import.meta.dir}/../leases/cli.ts`, ...args]
  const [target = "", repo = ""] = [via.slice(0, via.indexOf(":")), via.slice(via.indexOf(":") + 1)]
  return [
    "ssh",
    target,
    `cd ${repo} && ~/.bun/bin/bun --no-env-file packages/scripts/src/leases/cli.ts ${args.map(shq).join(" ")}`,
  ]
}

// The reason a started container's own rows carry, so a later take can tell them from an eval's own leftover under the same holder.
export const servedReason = "a served model-eval container"

export type LeaseDeps = {
  holder: string
  kept: string[]
  minutes: number
  // the moment of the take, passed in as the table's own clock is, so a test reads one clock
  now: () => number
  reason: string
  run: (argv: string[]) => Promise<Ran>
  via?: string
}

// The resources an eval of the server on <port> of <machine> holds: the box's cpu, so no run or start goes to it, its gpu and that server's sessions; a night job's own leases leave the cpu out.
export const resourcesOf = (machine: string, port: string): string[] => [
  `cpu:${machine}`,
  `gpu:${machine}`,
  `model:${machine}:${port}`,
]

// The resources the container a serve starts on <port> of <machine> holds: the box's gpu and that server's sessions, and never the cpu, which is an eval run's own.
export const servedOf = (machine: string, port: string): string[] => [
  `gpu:${machine}`,
  `model:${machine}:${port}`,
]

// What a takeAll left the holder with: the resources it took this time, and the clash's words when it took none of the rest.
export type Took = { clash: string | null; taken: string[] }

// Each resource the holder already holds, keyed by the end and the reason its own list line gives; a line whose time does not read maps its end to NaN, and a list that fails reads as null.
const heldOf = async (
  deps: LeaseDeps,
): Promise<Map<string, { end: number; reason: string }> | null> => {
  const got = await deps.run(leaseArgv(deps.via, ["list"]))
  if (got.code !== 0) return null
  const held = new Map<string, { end: number; reason: string }>()
  for (const line of got.out.split("\n")) {
    const [resource = "", holder = "", , , until = "", ...reason] = line.trim().split(" ")
    if (holder === deps.holder)
      held.set(resource, { end: Date.parse(until), reason: reason.join(" ") })
  }
  return held
}

// Takes each resource in turn. A row the container itself holds stands when its end is at or after this run's window, and its end time and its reason are then left alone; the rest are taken under this caller's reason, and a renewed row of the container stays out of what the caller gives back. Each is entered in what was taken before its call goes, so a take the table wrote and then lost gives its own row back too. The first clash gives back what was taken and returns the clash's words, or the resource's own when the call says nothing, else a null clash.
export const takeAll = async (deps: LeaseDeps, resources: string[]): Promise<Took> => {
  const held = await heldOf(deps)
  if (!held) return { clash: "the lease table would not list", taken: [] }
  const floor = deps.now() + deps.minutes * 60_000
  const taken: string[] = []
  for (const resource of resources) {
    const row = deps.kept.includes(resource) ? held.get(resource) : undefined
    const container = row?.reason === servedReason
    if (row && container && row.end >= floor) continue
    if (!container) taken.push(resource)
    const got = await deps.run(
      leaseArgv(deps.via, [
        "take",
        resource,
        "--holder",
        deps.holder,
        "--reason",
        container ? servedReason : deps.reason,
        "--for",
        `${deps.minutes}m`,
      ]),
    )
    if (got.code !== 0) {
      await giveBack(deps, taken)
      return { clash: got.out.trim() || `${resource} could not be taken`, taken: [] }
    }
  }
  return { clash: null, taken }
}

// A run's rows as it takes them, and the give back a stop calls: one that lands while a take is still running waits for it, since a take under way names no row yet.
export const holding = (deps: LeaseDeps) => {
  const taken: string[] = []
  let taking: Promise<Took> | null = null
  return {
    giveBack: async (): Promise<string | null> => {
      await taking
      return giveBack(deps, taken)
    },
    take: async (resources: string[]): Promise<Took> => {
      taking = takeAll(deps, resources)
      const got = await taking
      taken.push(...got.taken)
      taking = null
      return got
    },
  }
}

// Gives back what this call took, one release each, so a run that ends leaves the container's own rows standing; with no resource named, every row of the holder goes, which is what a stop does. Returns the first release that failed's words, or null when every one went.
export const giveBack = async (deps: LeaseDeps, resources?: string[]): Promise<string | null> => {
  const rows: string[][] = resources ? resources.map((resource) => [resource]) : [[]]
  let failed: string | null = null
  for (const args of rows) {
    const got = await deps.run(leaseArgv(deps.via, ["release", "--holder", deps.holder, ...args]))
    if (got.code === 0) continue
    failed ??= got.out.trim() || `${args[0] ?? "the holder's rows"} could not be released`
  }
  return failed
}
