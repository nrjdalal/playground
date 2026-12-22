import type { Ran } from "./gate"

// model-eval holds an exclusive cpu, gpu and model lease on its box while it runs (PG-4095): the main machine's lease table is where they live, so a run on the peer reaches it by ssh when MODEL_EVAL_LEASES_SSH names "<user@host>:<repo path>", and otherwise takes them in the local table, which holds no other machine's lease.
export const leaseArgv = (via: string | undefined, args: string[]): string[] => {
  if (!via) return ["bun", "--no-env-file", `${import.meta.dir}/../leases/cli.ts`, ...args]
  const [target = "", repo = ""] = [via.slice(0, via.indexOf(":")), via.slice(via.indexOf(":") + 1)]
  return [
    "ssh",
    target,
    `cd ${repo} && bun --no-env-file packages/scripts/src/leases/cli.ts ${args.join(" ")}`,
  ]
}

export type LeaseDeps = {
  holder: string
  minutes: number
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

// The resources the holder already holds, read from the table's own list, so a second run skips the rows its holder has and leaves their end times standing instead of clashing with them.
const heldOf = async (deps: LeaseDeps): Promise<string[]> => {
  const got = await deps.run(leaseArgv(deps.via, ["list"]))
  if (got.code !== 0) return []
  return got.out
    .split("\n")
    .filter((line) => line.trim().split(" ")[1] === deps.holder)
    .map((line) => line.trim().split(" ")[0]!)
}

// Takes each resource its holder does not already hold, in turn; the first clash gives back what was taken and returns the clash's words, else a null clash.
export const takeAll = async (deps: LeaseDeps, resources: string[]): Promise<Took> => {
  const held = await heldOf(deps)
  const taken: string[] = []
  for (const resource of resources) {
    if (held.includes(resource)) continue
    const got = await deps.run(
      leaseArgv(deps.via, [
        "take",
        resource,
        "--holder",
        deps.holder,
        "--reason",
        "'a model-eval run'",
        "--for",
        `${deps.minutes}m`,
      ]),
    )
    if (got.code !== 0) {
      await giveBack(deps, taken)
      return { clash: got.out.trim(), taken: [] }
    }
    taken.push(resource)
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
