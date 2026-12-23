import { describe, expect, test } from "bun:test"

import type { Row } from "../../../../../packages/scripts/src/orphan-reapers"
import {
  sessionAbove,
  sessionEnded,
} from "../../../../../packages/scripts/src/playground/session-above"

const SELF = 100
// Each command is the parent of the one before it, the first self's own, their pids 100, 101 and on; the last one's parent is 0.
const chain = (...commands: string[]): Row[] =>
  commands.map((command, i) => ({
    command,
    pid: command.startsWith("/sbin/init") ? 1 : SELF + i,
    ppid:
      i === commands.length - 1 ? 0 : commands[i + 1]!.startsWith("/sbin/init") ? 1 : SELF + i + 1,
  }))
const WAITER = "bun --no-env-file /home/x/.bun/bin/playground alerts-wait builder"
const above = (...commands: string[]) =>
  sessionAbove(chain(WAITER, ...commands), SELF, commands[0]!.startsWith("/sbin/init") ? 1 : 101)

describe("the session a command runs under (PG-4194)", () => {
  test("is the first process above it that is not a shell, past every wrapper", () => {
    expect(above("claude --name builder", "bash", "herdr server", "/sbin/init")).toBe(101)
    expect(above("/usr/bin/zsh -c source x", "claude", "bash", "/sbin/init")).toBe(102)
    expect(above("zsh -c x", "/bin/sh -c y", "claude", "/sbin/init")).toBe(103)
  })

  test("is the terminal for a wait started by hand, whose login shell leads with a dash", () => {
    expect(above("-zsh", "login -pf x", "/Applications/Terminal.app/x", "/sbin/init")).toBe(102)
    expect(above("bash", "gnome-terminal-server", "/usr/lib/systemd/systemd --user")).toBe(102)
  })

  test("is none once a reaper has taken the wait or its wrapper", () => {
    expect(above("/sbin/init")).toBeUndefined()
    expect(above("zsh -c x", "/sbin/init")).toBeUndefined()
    expect(above("zsh -c x", "/usr/lib/systemd/systemd --user", "/sbin/init")).toBeUndefined()
  })

  test("is the parent where ps lists nothing", () => {
    expect(sessionAbove([], SELF, 101)).toBe(101)
  })
})

describe("whether that session has ended (PG-4194)", () => {
  const io = (over: Partial<Parameters<typeof sessionEnded>[0] & object> = {}) => ({
    alive: () => true,
    rows: () => [
      { command: "sh -c x", pid: process.ppid, ppid: 7 },
      { command: "claude", pid: 7, ppid: 1 },
    ],
    start: () => "10",
    ...over,
  })

  test("no while its pid runs with the start it had", () => {
    expect(sessionEnded(io())()).toBe(false)
  })

  test("yes once its pid is gone", () => {
    const asked: number[] = []
    const ended = sessionEnded(io({ alive: (pid: number) => asked.push(pid) < 2 }))
    expect(ended()).toBe(false)
    expect(ended()).toBe(true)
    expect(asked).toEqual([7, 7])
  })

  test("yes once another process runs under its pid", () => {
    let start = "10"
    const ended = sessionEnded(io({ start: () => start }))
    start = "99"
    expect(ended()).toBe(true)
  })

  test("no when its start cannot be read, then or now", () => {
    let start = "10"
    const ended = sessionEnded(io({ start: () => start }))
    start = ""
    expect(ended()).toBe(false)
    const unread = sessionEnded(io({ start: () => start }))
    start = "10"
    expect(unread()).toBe(false)
  })

  test("yes from the start for a wait already orphaned", () => {
    const rows = () => [{ command: "sh -c x", pid: process.ppid, ppid: 1 }]
    expect(sessionEnded(io({ rows }))()).toBe(true)
  })
})
