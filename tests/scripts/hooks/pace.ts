import { stepsTaken } from "../../../scripts/hooks/shell"

// The process's CPU time so far in ms, which a busy machine's waits leave out, where they stretch a clock's reading.
const cpu = (): number => {
  const { system, user } = process.cpuUsage()
  return (system + user) / 1000
}

// How many times more CPU time a hook takes over a command than over a same-length `echo` of one word and `tail`, each the fastest of `runs` taken in turn, so a bound holds however busy the machine is; `tail` gives the baseline what makes the hook read the whole line.
export async function overBaseline(
  check: (command: string) => Promise<unknown>,
  command: string,
  tail = "",
  runs = 5,
): Promise<number> {
  const baseline = `echo ${"a".repeat(Math.max(1, command.length - 5 - tail.length))}${tail}`
  let base = Infinity
  let took = Infinity
  for (let i = 0; i < runs; i++) {
    let started = cpu()
    await check(baseline)
    base = Math.min(base, cpu() - started)
    started = cpu()
    await check(command)
    took = Math.min(took, cpu() - started)
  }
  return took / base
}

// How many times more CPU time a hook takes over the `long` command than over the `short` one, each the fastest of `runs` taken in turn after a full collection, so neither pays the other's garbage: a reader linear in its input reads near their lengths' ratio and a quadratic one near its square, however busy the machine is, so the case needs no wall-clock limit.
export async function overLength(
  check: (command: string) => Promise<unknown>,
  short: string,
  long: string,
  runs = 3,
): Promise<number> {
  let small = Infinity
  let large = Infinity
  for (let i = 0; i < runs; i++) {
    Bun.gc(true)
    let started = cpu()
    await check(short)
    small = Math.min(small, cpu() - started)
    Bun.gc(true)
    started = cpu()
    await check(long)
    large = Math.min(large, cpu() - started)
  }
  console.log("PG-3407 overLength", short.length, long.length, small, large, large / small)
  return large / small
}

// What `run` returns and the steps shell.ts's tick() counted while it ran, a count no load stretches.
export async function stepsOf<T>(run: () => Promise<T>): Promise<[T, number]> {
  const before = stepsTaken()
  const result = await run()
  return [result, stepsTaken() - before]
}
