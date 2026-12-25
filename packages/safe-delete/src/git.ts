// The one place a guard starts git, which counts the starts of a whole hook call and holds each to the time the call has left.
import { AsyncLocalStorage } from "node:async_hooks"

// The most starts of git one call may make, about four times the most a real call made in 30 days.
export const MAX_STARTS = 1_060

// One call's starts, in memory a Worker's thread shares, the time they must end by (clock), and what notes a start past either on the guard that asked.
export type GitCount = { note: (cause: string) => void; starts: Int32Array; until: number }
const counting = new AsyncLocalStorage<GitCount>()

export const noStarts = (): Int32Array => new Int32Array(new SharedArrayBuffer(4))

// The milliseconds a Worker's thread reads as the main thread does, since each thread's performance.now() starts at its own zero.
export const clock = (): number => performance.timeOrigin + performance.now()

// Runs body with every start of git inside it on one count, held in its async context so overlapping calls in one process never share one.
export const withGitCount = <T>(count: GitCount, body: () => T): T => counting.run(count, body)

export const gitCount = (): GitCount | undefined => counting.getStore()

const TOO_MANY = `more than ${MAX_STARTS} starts of git`
// The one cause guards.ts answers as it does a guard past its deadline, so a slow machine never reads as a line no guard can read.
export const TOO_LONG = "git past the guards' time"

// The error is a RangeError, as the reader's own are; the note stands whatever the guard does with it.
function stop({ note }: GitCount, cause: string): never {
  note(cause)
  throw new RangeError(cause)
}

// Counts one start and gives the timeout it runs under, the caller's own or the time the call has left, the shorter.
function admit(own?: number): number | undefined {
  const count = counting.getStore()
  if (!count) return own
  if (Atomics.add(count.starts, 0, 1) >= MAX_STARTS) stop(count, TOO_MANY)
  const left = Math.ceil(count.until - clock())
  if (left <= 0) stop(count, TOO_LONG)
  return Math.min(own ?? left, left)
}

// Stops a guard whose start used up the call's time, since a read cut short there is no answer.
function inTime(): void {
  const count = counting.getStore()
  if (count && clock() >= count.until) stop(count, TOO_LONG)
}

type Options = {
  env?: Record<string, string | undefined>
  stderr?: "ignore" | "pipe"
  stdin?: "ignore"
  stdout?: "ignore" | "pipe"
  timeout?: number
}

export function git(args: string[], options: Options = {}) {
  const timeout = admit(options.timeout)
  const read = Bun.spawnSync(["git", ...args], { stdout: "pipe", ...options, timeout })
  inTime()
  return { exitCode: read.exitCode, stderr: `${read.stderr ?? ""}`, stdout: `${read.stdout ?? ""}` }
}

// git started without a wait, for a read of a remote that must not hold the other guards.
export function gitLater(args: string[], env?: Options["env"]) {
  const timeout = admit()
  const child = Bun.spawn(["git", ...args], { env, stderr: "pipe", stdout: "pipe", timeout })
  return { child, inTime }
}
