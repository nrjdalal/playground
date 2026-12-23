// The session a command runs under, so a background wait ends with the session that started it: a session runs its background task in a shell of its own, which can outlive it, so the command's own parent does not tell.
import { ticksOf } from "../../../../api/hono/src/lib/sessions/proc-start"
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

const real = {
  alive,
  rows: () => rowsOf(ps(PS_ROWS)),
  start: (pid: number) => ticksOf(pid) ?? ps(["ps", "-o", "lstart=", "-p", String(pid)]),
}

// Reads the session above this process once, and returns the check a wait makes each turn: whether it has ended, its pid gone or passed to a process with another start, or this process handed to a new parent.
export const sessionEnded = (io = real): (() => boolean) => {
  const parent = process.ppid
  const session = sessionAbove(io.rows(), process.pid, parent)
  if (session === undefined) return () => true
  const began = io.start(session)
  return () => {
    if (process.ppid !== parent || !io.alive(session)) return true
    const start = began && io.start(session)
    return start !== "" && start !== began
  }
}
