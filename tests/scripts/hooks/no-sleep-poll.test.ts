import { describe, expect, test } from "bun:test"
import { join } from "node:path"

import { check } from "../../../scripts/hooks/no-sleep-poll"

const root = join(import.meta.dir, "..", "..", "..")

const bash = (command: string, background = false) =>
  check(
    JSON.stringify({
      cwd: root,
      hook_event_name: "PreToolUse",
      tool_input: { command, run_in_background: background },
      tool_name: "Bash",
    }),
  )

describe("a long sleep and then a status read in one call is refused, naming the waits", () => {
  test.each([
    "sleep 60; gh pr view 1",
    "sleep 30 && gh pr checks 1",
    "sleep 1m; gh run view 5 --log",
    "sleep 20 15; tail -20 /tmp/x.log",
    "sleep 90\ngh -R a/b pr view 1 --json state | jq .state",
    "sleep 120; cat /tmp/claude-1/tasks/abc.output",
    "timeout 100 sleep 60; tail -n 5 build.log",
    "bash -c 'sleep 60; gh pr view 1'",
    "for i in 1 2 3; do sleep 60; gh pr view 1; done",
    "until gh pr checks 1; do sleep 60; done",
    "while true; do tail -1 a.log; sleep 45; done",
    "gh pr checks 1 --watch",
    "gh pr checks --watch 1 | tail -3",
  ])("%s", async (command) => {
    const reason = await bash(command)
    expect(reason).toContain("no-sleep-poll hook refuses")
    for (const wait of ["playground ci-wait", "playground alerts-wait", "task notification"])
      expect(reason).toContain(wait)
  })
})

describe("every other wait and read runs", () => {
  test.each([
    "playground ci-wait 1",
    "playground alerts-wait",
    "gh pr view 1",
    "gh pr checks 1",
    "sleep 5; gh pr view 1",
    "sleep 29; tail a.log",
    "gh pr view 1; sleep 60",
    "sleep 60",
    "sleep 60; echo done",
    "sleep 60; cat package.json",
    "for f in a b; do tail -1 $f; done",
    "echo 'sleep 60; gh pr view 1'",
    "git commit -m 'sleep 60; gh pr view 1'",
    "gh run watch 5",
  ])("%s", async (command) => {
    expect(await bash(command)).toBeUndefined()
  })

  test.each(["sleep 300; gh pr checks 1", "gh pr checks 1 --watch"])(
    "in the background: %s",
    async (command) => {
      expect(await bash(command, true)).toBeUndefined()
    },
  )

  test("another tool and unreadable input", async () => {
    expect(await check(JSON.stringify({ tool_input: {}, tool_name: "Write" }))).toBeUndefined()
    expect(await check("sleep 60; gh pr view 1 {")).toBeUndefined()
  })
})
