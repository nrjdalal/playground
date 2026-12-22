import { expect, test } from "bun:test"

import { check } from "../../../scripts/hooks/no-snapshot-cron"

const SNAPSHOT = "/Users/x/.playground/orgs/home/8194e21d92f3deb6/skills/pr-board"
const call = (tool: string, prompt: unknown) =>
  JSON.stringify({ tool_input: { cron: "*/10 * * * *", prompt }, tool_name: tool })

test("refuses a CronCreate prompt that names a skill snapshot, naming ext which for its skill", () => {
  const reason = check(call("CronCreate", `bun --no-env-file ${SNAPSHOT}/scripts/fetch.ts`))
  expect(reason).toContain("no-snapshot-cron hook refuses")
  expect(reason).toContain("$(playground ext which pr-board)/scripts/fetch.ts")
})

test("refuses a ScheduleWakeup prompt, the form a self-paced /loop takes, and a snapshot of another set", () => {
  expect(check(call("ScheduleWakeup", `run ${SNAPSHOT}/scripts/render.ts`))).toContain(
    "$(playground ext which pr-board)/scripts/render.ts",
  )
  expect(
    check(call("CronCreate", "~/.playground/orgs/acme/0123456789abcdef/skills/ticket/SKILL.md")),
  ).toContain("$(playground ext which ticket)/SKILL.md")
})

test("refuses a snapshot folder named with no skill in it, naming the ext which form", () => {
  expect(check(call("CronCreate", "cd ~/.playground/orgs/home/8194e21d92f3deb6 && ls"))).toContain(
    "$(playground ext which <skill>)",
  )
})

test("passes a prompt that reaches the skill through ext which", () => {
  expect(
    check(
      call("CronCreate", 'bun --no-env-file "$(playground ext which pr-board)/scripts/fetch.ts"'),
    ),
  ).toBeUndefined()
})

test("passes a path that only looks close: a short hash, a non-hex one, or orgs elsewhere with no hash", () => {
  for (const prompt of [
    "~/.playground/orgs/home/8194e21d/skills/x",
    "~/.playground/orgs/home/8194e21d92f3deXY/skills/x",
    "see github.com/orgs/acme/projects",
  ])
    expect(check(call("CronCreate", prompt))).toBeUndefined()
})

test("passes every other tool and an input it cannot read", () => {
  expect(check(call("Bash", `${SNAPSHOT}/scripts/fetch.ts`))).toBeUndefined()
  expect(check(call("CronCreate", 42))).toBeUndefined()
  expect(check("not json")).toBeUndefined()
})
