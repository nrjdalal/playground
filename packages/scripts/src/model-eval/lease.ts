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

// Takes each resource in turn; the first clash gives back what was taken and returns the clash's words, else null.
export const takeAll = async (deps: LeaseDeps, resources: string[]): Promise<string | null> => {
  for (const resource of resources) {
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
      await giveBack(deps)
      return got.out.trim()
    }
  }
  return null
}

export const giveBack = (deps: LeaseDeps) =>
  deps.run(leaseArgv(deps.via, ["release", "--holder", deps.holder]))
