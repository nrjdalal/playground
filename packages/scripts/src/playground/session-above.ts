// The session a command runs under, so a background wait ends with the session that started it: a session runs its background task in a shell of its own, which can outlive it, so the command's own parent does not tell.
import { TICKS, ticksOf } from "../../../../api/hono/src/lib/sessions/proc-start"
import { PS_ROWS, reapersOf, type Row, rowsOf } from "../orphan-reapers"
import { alive } from "./probe"

const SHELL = /^(?:\S*\/)?-?(?:ba|da|fi|k|z)?sh(?:\s|$)/

// Pure: the first process from parent up that is not a shell, or undefined when that one is an orphan's reaper; a parent ps does not list stands for itself.
export const sessionAbove = (rows: Row[], self: number, parent: number): number | undefined => {
  const byPid = new Map(rows.map((row) => [row.pid, row]))
  let pid = parent
  for (let row = byPid.get(pid); row && SHELL.test(row.command); row = byPid.get(pid))
    pid = row.ppid
  return reapersOf(rows, self).has(pid) ? undefined : pid
}

// What ps prints, or nothing where it cannot run, as in Claude Code's sandbox on macOS.
const ps = (argv: string[]): string => {
  try {
    const env = { ...process.env, LC_ALL: "C", TZ: "UTC" }
    return Bun.spawnSync(argv, { env, stderr: "ignore" }).stdout.toString().trim()
  } catch {
    return ""
  }
}

// When pid's process started: its clock ticks since boot on Linux, and on macOS, which has no /proc, ps's own words for it (`Mon Nov 16 07:02:17 2026`); nothing once it has gone.
export const startOf = (pid: number): string =>
  ticksOf(pid) ?? ps(["ps", "-o", "lstart=", "-p", String(pid)])

const real = {
  alive,
  rows: () => rowsOf(ps(PS_ROWS)),
  start: startOf,
}

// Reads the session above this process once, and returns the check a wait makes each turn: whether it has ended, its pid gone or passed to a process with another start, or this process handed to a new parent; a start in the other form, as when one read of /proc fails and ps answers, counts as not read.
export const sessionEnded = (io = real): (() => boolean) => {
  const parent = process.ppid
  const session = sessionAbove(io.rows(), process.pid, parent)
  if (session === undefined) return () => true
  const began = io.start(session)
  return () => {
    if (process.ppid !== parent || !io.alive(session)) return true
    const start = began && io.start(session)
    return start !== "" && TICKS.test(start) === TICKS.test(began) && start !== began
  }
}
