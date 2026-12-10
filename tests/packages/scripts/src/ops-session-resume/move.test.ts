import { afterAll, describe, expect, test } from "bun:test"
import { existsSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import {
  movePlan,
  PRIORITY_MOVE,
  resumeCommand,
  roomOf,
  runMoves,
} from "../../../../../packages/scripts/src/ops-session-resume/move"

const dirs: string[] = []
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { force: true, recursive: true })
})

const NOW = new Date("2026-12-10T04:00:00Z")
const at = (minutes: number): string => new Date(NOW.getTime() + minutes * 60_000).toISOString()
const FIRST = "first@example.com"
const SECOND = "second@example.com"
const room = (email: string, has: boolean, fullUntil?: string) => ({
  email,
  room: has,
  ...(fullUntil ? { fullUntil } : {}),
})

describe("movePlan", () => {
  test("a session its limit holds 3 hours, with the next account at 40%, moves to that account", () => {
    const plan = movePlan(
      [{ account: FIRST, composer: false, limitResetsAt: at(180), name: "b7k2mq-worker" }],
      [room(FIRST, false), room(SECOND, true)],
      NOW,
    )
    expect(plan.moves).toEqual([{ from: FIRST, name: "b7k2mq-worker", to: SECOND }])
    expect(plan.asks).toEqual([])
    expect(plan.waits).toEqual([])
  })

  test("with the next account full, nothing moves and one wait names the held sessions", () => {
    const plan = movePlan(
      [
        { account: FIRST, composer: false, limitResetsAt: at(180), name: "b7k2mq-worker" },
        { account: FIRST, composer: false, name: "builder" },
      ],
      [room(FIRST, false), room(SECOND, false, at(600))],
      NOW,
    )
    expect(plan.moves).toEqual([])
    expect(plan.waits).toEqual([
      { account: FIRST, names: ["b7k2mq-worker", "builder"], until: at(180) },
    ])
  })

  test("a limit that lifts in under 10 minutes moves nothing", () => {
    const plan = movePlan(
      [{ account: FIRST, composer: false, limitResetsAt: at(9), name: "b7k2mq-worker" }],
      [room(FIRST, true), room(SECOND, true)],
      NOW,
    )
    expect(plan).toEqual({ asks: [], moves: [], waits: [] })
  })

  test("an account its reading holds at 100% moves every session on it, a manager and a worker alike, and asks for a composer session", () => {
    const plan = movePlan(
      [
        { account: FIRST, composer: false, limitResetsAt: at(180), name: "b7k2mq-worker" },
        { account: FIRST, composer: false, name: "builder" },
        { account: FIRST, composer: true, name: "dispatcher" },
        { account: SECOND, composer: false, name: "c8m3nr-reviewer" },
      ],
      [room(FIRST, false, at(240)), room(SECOND, true)],
      NOW,
    )
    expect(plan.moves).toEqual([
      { from: FIRST, name: "b7k2mq-worker", to: SECOND },
      { from: FIRST, name: "builder", to: SECOND },
    ])
    expect(plan.asks).toEqual([{ from: FIRST, name: "dispatcher", to: SECOND }])
  })

  test("a held composer session gets an ask and no move", () => {
    const plan = movePlan(
      [{ account: FIRST, composer: true, limitResetsAt: at(180), name: "dispatcher" }],
      [room(FIRST, false), room(SECOND, true)],
      NOW,
    )
    expect(plan.moves).toEqual([])
    expect(plan.asks).toEqual([{ from: FIRST, name: "dispatcher", to: SECOND }])
  })

  test("a session on the limit screen, whose reset is unknown, moves, and with no room its wait names no reset", () => {
    const sessions = [{ account: FIRST, composer: false, name: "b7k2mq-worker", onScreen: true }]
    expect(movePlan(sessions, [room(FIRST, false), room(SECOND, true)], NOW).moves).toEqual([
      { from: FIRST, name: "b7k2mq-worker", to: SECOND },
    ])
    expect(movePlan(sessions, [room(FIRST, false), room(SECOND, false)], NOW).waits).toEqual([
      { account: FIRST, names: ["b7k2mq-worker"], until: null },
    ])
  })

  test("a session on an account with room, none held, moves nowhere", () => {
    const plan = movePlan(
      [{ account: FIRST, composer: false, name: "b7k2mq-worker" }],
      [room(FIRST, true), room(SECOND, true)],
      NOW,
    )
    expect(plan).toEqual({ asks: [], moves: [], waits: [] })
  })

  test("the target is the first account in order with room, past a full one", () => {
    const THIRD = "third@example.com"
    const plan = movePlan(
      [{ account: SECOND, composer: false, limitResetsAt: at(60), name: "b7k2mq-worker" }],
      [room(FIRST, true), room(SECOND, false), room(THIRD, true)],
      NOW,
    )
    expect(plan.moves).toEqual([{ from: SECOND, name: "b7k2mq-worker", to: FIRST }])
  })
})

describe("roomOf", () => {
  const reading = (account: string, minutesAgo: number, week: number, five?: number) => ({
    account,
    rate_limits: {
      ...(five === undefined
        ? {}
        : { five_hour: { resets_at: NOW.getTime() / 1000 + 7200, used_percentage: five } }),
      seven_day: { resets_at: NOW.getTime() / 1000 + 86_400, used_percentage: week },
    },
    writtenAt: at(-minutesAgo),
  })

  test("an account read in the last hour under 100% has room, by its newest reading", () => {
    expect(
      roomOf([{ email: FIRST }], [reading(FIRST, 90, 100), reading(FIRST, 5, 40)], NOW),
    ).toEqual([{ email: FIRST, room: true }])
  })

  test("a window at 100% holds it until that window's reset", () => {
    expect(roomOf([{ email: FIRST }], [reading(FIRST, 5, 40, 100)], NOW)).toEqual([
      { email: FIRST, fullUntil: at(120), room: false },
    ])
  })

  test("a reading an hour old or more, none, or a park gives no room", () => {
    expect(
      roomOf(
        [{ email: FIRST }, { email: SECOND }, { email: "third@example.com", parkedUntil: at(60) }],
        [reading(FIRST, 60, 10), reading("third@example.com", 5, 10)],
        NOW,
      ).map((r) => r.room),
    ).toEqual([false, false, false])
  })
})

const RECORD = `#!/bin/bash
# spawn.sh writes this at every herdr start and resume; spawn.sh restore reads its exec line and the server it ran on.
# server: playground
exec /repo/scripts/spawn.sh resume b7k2mq-worker /repo/.claude/worktrees/x 462c91b0-ecbf-4de5-a224-d1a878d6ce18 --account ${FIRST} --model claude-opus-5-5 --pr https://github.com/o/r/pull/1
`

describe("resumeCommand", () => {
  test("swaps the account and adds --priority, keeping the model and the PR", () => {
    expect(resumeCommand(RECORD, SECOND)).toBe(
      `/repo/scripts/spawn.sh resume b7k2mq-worker /repo/.claude/worktrees/x 462c91b0-ecbf-4de5-a224-d1a878d6ce18 --model claude-opus-5-5 --pr https://github.com/o/r/pull/1 --account '${SECOND}' --priority`,
    )
  })

  test("adds the account to a record that names none", () => {
    expect(resumeCommand(RECORD.replace(` --account ${FIRST}`, ""), SECOND)).toContain(
      `--account '${SECOND}' --priority`,
    )
  })

  test("a record with no exec line gives none", () => {
    expect(resumeCommand("#!/bin/bash\n", SECOND)).toBeNull()
  })
})

describe("runMoves", () => {
  const data = () => {
    const dir = mkdtempSync(join(tmpdir(), "ops-move-"))
    dirs.push(dir)
    return dir
  }

  test("closes, then resumes on the other account, with the job's priority file standing only while it resumes", async () => {
    const dir = data()
    const calls: string[] = []
    const lines = await runMoves([{ from: FIRST, name: "b7k2mq-worker", to: SECOND }], {
      data: dir,
      dryRun: false,
      record: async () => RECORD,
      repo: "/repo",
      run: async (argv) => {
        calls.push(`${argv.join(" ")} priority=${existsSync(join(dir, PRIORITY_MOVE))}`)
        return { code: 0, out: "" }
      },
    })
    expect(calls[0]).toBe("/repo/scripts/spawn.sh close b7k2mq-worker priority=false")
    expect(calls[1]).toContain(`--account '${SECOND}' --priority priority=true`)
    expect(existsSync(join(dir, PRIORITY_MOVE))).toBe(false)
    expect(lines).toEqual([`moved b7k2mq-worker to ${SECOND}`])
  })

  test("a failed resume names the session and its command, and still lifts the priority file", async () => {
    const dir = data()
    const lines = await runMoves([{ from: FIRST, name: "b7k2mq-worker", to: SECOND }], {
      data: dir,
      dryRun: false,
      record: async () => RECORD,
      repo: "/repo",
      run: async (argv) =>
        argv[1] === "close" ? { code: 0, out: "" } : { code: 1, out: "spawn.sh: refused: memory" },
    })
    expect(existsSync(join(dir, PRIORITY_MOVE))).toBe(false)
    expect(lines[0]).toStartWith(
      `move of b7k2mq-worker to ${SECOND} failed: spawn.sh: refused: memory`,
    )
  })

  test("a close that fails leaves the session as it was and runs no resume", async () => {
    const calls: string[][] = []
    const lines = await runMoves([{ from: FIRST, name: "b7k2mq-worker", to: SECOND }], {
      data: data(),
      dryRun: false,
      record: async () => RECORD,
      repo: "/repo",
      run: async (argv) => {
        calls.push(argv)
        return { code: 1, out: "spawn.sh: refused: no pane" }
      },
    })
    expect(calls).toHaveLength(1)
    expect(lines[0]).toStartWith("move of b7k2mq-worker")
  })

  test("a dry run prints the close and resume lines and runs nothing", async () => {
    const dir = data()
    const lines = await runMoves(
      [
        { from: FIRST, name: "builder", to: SECOND },
        { from: FIRST, name: "b7k2mq-worker", to: SECOND },
      ],
      {
        data: dir,
        dryRun: true,
        record: async (name) => RECORD.replaceAll("b7k2mq-worker", name),
        repo: "/repo",
        run: async () => {
          throw new Error("a dry run runs nothing")
        },
      },
    )
    expect(lines).toEqual([
      "close: /repo/scripts/spawn.sh close builder",
      expect.stringMatching(
        /^resume: \/repo\/scripts\/spawn\.sh resume builder .*--account 'second@example\.com' --priority$/,
      ),
      "close: /repo/scripts/spawn.sh close b7k2mq-worker",
      expect.stringMatching(
        /^resume: .* resume b7k2mq-worker .*--account 'second@example\.com' --priority$/,
      ),
    ])
    expect(existsSync(join(dir, PRIORITY_MOVE))).toBe(false)
  })
})
