import { afterEach, describe, expect, test } from "bun:test"
import { tmpdir } from "node:os"
import { join } from "node:path"

import type { Row } from "../../../../../packages/scripts/src/orphan-reapers"
import {
  sessionAbove,
  sessionEnded,
  startOf,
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
const above = (...commands: string[]) => sessionAbove(chain(WAITER, ...commands), 101)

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

  test("is pid 1 in Claude Code's Linux sandbox or a container, whose pid view starts at its own first process", () => {
    const rows = [
      { command: WAITER, pid: 3, ppid: 2 },
      { command: "zsh -c x", pid: 2, ppid: 1 },
      { command: "apply-seccomp zsh -c x", pid: 1, ppid: 0 },
    ]
    expect(sessionAbove(rows, 2)).toBe(1)
  })

  test("is the parent where ps lists nothing", () => {
    expect(sessionAbove([], 101)).toBe(101)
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

  test("on macOS, by ps's own words for the start: the same second is the session, another is not", () => {
    const rows = () => [
      { command: "/bin/zsh -c source x", pid: process.ppid, ppid: 7 },
      { command: "claude --name builder", pid: 7, ppid: 6 },
      { command: "-zsh", pid: 6, ppid: 5 },
      { command: "/Applications/Some Terminal.app/Contents/MacOS/x", pid: 5, ppid: 1 },
      { command: "/sbin/launchd", pid: 1, ppid: 0 },
    ]
    let start = "Mon Nov 16 07:02:17 2026"
    const ended = sessionEnded(io({ rows, start: (pid: number) => (pid === 7 ? start : "") }))
    expect(ended()).toBe(false)
    start = "Mon Nov 16 07:02:18 2026"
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

  test("no when one read gives the other form, as where /proc fails once and ps answers", () => {
    let start = "10"
    const ended = sessionEnded(io({ start: () => start }))
    start = "Mon Nov 16 07:02:17 2026"
    expect(ended()).toBe(false)
    start = "10"
    expect(ended()).toBe(false)
    start = "11"
    expect(ended()).toBe(true)
  })

  test("no in a sandbox, whose pid 1 stands for the live session", () => {
    const rows = () => [
      { command: "zsh -c x", pid: process.ppid, ppid: 1 },
      { command: "apply-seccomp zsh -c x", pid: 1, ppid: 0 },
    ]
    expect(sessionEnded(io({ rows }))()).toBe(false)
  })
})

describe("when a process started (PG-4194)", () => {
  const proc = process.env.PLAYGROUND_PROC
  afterEach(() => {
    if (proc === undefined) delete process.env.PLAYGROUND_PROC
    else process.env.PLAYGROUND_PROC = proc
  })

  test("is ps's own words where there is no /proc, as on macOS, the same at each read, and nothing for one that has gone", () => {
    process.env.PLAYGROUND_PROC = join(tmpdir(), "no-proc-here")
    const start = startOf(process.pid)
    expect(start).toMatch(/^[A-Z][a-z]{2} [A-Z][a-z]{2} [ \d]\d \d\d:\d\d:\d\d \d{4}$/)
    expect(startOf(process.pid)).toBe(start)
    // above every system's pid limit, so no process ever holds it
    expect(startOf(4194305)).toBe("")
  })
})
