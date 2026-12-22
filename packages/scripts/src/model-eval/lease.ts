import type { Ran } from "./gate"

// One argument in the shape a shell reads, so a reason holding an apostrophe stays one word.
const shq = (word: string): string => `'${word.replaceAll("'", `'\\''`)}'`

// A model-eval run's leases live in the table on its own box, which a peer reaches by ssh when MODEL_EVAL_LEASES_SSH names "<user@host>:<repo path>".
export const leaseArgv = (via: string | undefined, args: string[]): string[] => {
  if (!via) return ["bun", "--no-env-file", `${import.meta.dir}/../leases/cli.ts`, ...args]
  const [target = "", repo = ""] = [via.slice(0, via.indexOf(":")), via.slice(via.indexOf(":") + 1)]
  return [
    "ssh",
    target,
    `cd ${repo} && bun --no-env-file packages/scripts/src/leases/cli.ts ${args.map(shq).join(" ")}`,
  ]
}

export type LeaseDeps = {
  holder: string
  kept: string[]
  minutes: number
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

// Each resource the holder already holds, keyed by the end its own list line gives; a line whose time does not read maps to NaN, and a list that fails reads as null.
const heldOf = async (deps: LeaseDeps): Promise<Map<string, number> | null> => {
  const got = await deps.run(leaseArgv(deps.via, ["list"]))
  if (got.code !== 0) return null
  const held = new Map<string, number>()
  for (const line of got.out.split("\n")) {
    const [resource = "", holder = "", , , until = ""] = line.trim().split(" ")
    if (holder === deps.holder) held.set(resource, Date.parse(until))
  }
  return held
}

// Takes each resource in turn. A row a served container holds stands when its end is at or after this run's window, and its end time is then left alone; the rest are taken, and a renewed row stays out of what the caller gives back. The first clash gives back what was taken and returns the clash's words, else a null clash.
export const takeAll = async (deps: LeaseDeps, resources: string[]): Promise<Took> => {
  const held = await heldOf(deps)
  if (!held) return { clash: "the lease table would not list", taken: [] }
  const floor = Date.now() + deps.minutes * 60_000
  const taken: string[] = []
  for (const resource of resources) {
    const end = deps.kept.includes(resource) ? held.get(resource) : undefined
    if (end !== undefined && end >= floor) continue
    const got = await deps.run(
      leaseArgv(deps.via, [
        "take",
        resource,
        "--holder",
        deps.holder,
        "--reason",
        deps.reason,
        "--for",
        `${deps.minutes}m`,
      ]),
    )
    if (got.code !== 0) {
      await giveBack(deps, taken)
      return { clash: got.out.trim(), taken: [] }
    }
    if (end === undefined) taken.push(resource)
  }
  return { clash: null, taken }
}

// Gives back what this call took, one release each, so a run that ends leaves the container's own rows standing; with no resource named, every row of the holder goes, which is what a stop does.
export const giveBack = async (deps: LeaseDeps, resources?: string[]): Promise<void> => {
  if (!resources) {
    await deps.run(leaseArgv(deps.via, ["release", "--holder", deps.holder]))
    return
  }
  for (const resource of resources)
    await deps.run(leaseArgv(deps.via, ["release", "--holder", deps.holder, resource]))
}
