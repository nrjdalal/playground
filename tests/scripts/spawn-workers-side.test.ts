import { describe, expect, setDefaultTimeout, test } from "bun:test"
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"

import { policyPass } from "../packages/scripts/src/ops-session-resume/policy-pass"
import { launchOf, minutesAgo, spawn, weekAt } from "./spawn-fake"

// Every case runs spawn.sh, which starts fake processes and waits on them; one took 19.9s on the loaded runner box, so each gets twice that.
setDefaultTimeout(40_000)

// A start with no --account takes the workers' side ops-session-resume last wrote to sides.json, while that file is under 10 minutes old and the account has room, so a new worker lands beside the other workers rather than beside the dispatcher.
describe("a start with no --account takes the workers' side", () => {
  const login = (account: string, week: number) =>
    JSON.stringify({ ...JSON.parse(weekAt(week)), account, writtenAt: minutesAgo(0) })
  const settings = (over: object = {}) =>
    JSON.stringify({
      "usage.accounts": [
        { email: "blue@example.com" },
        { email: "co@example.com" },
        { label: "zai", provider: "glm" },
      ],
      ...over,
    })
  const files =
    (sidesAge: number | null, coWeek = 20) =>
    (home: string): void => {
      const data = join(home, ".playground")
      writeFileSync(join(data, "usage-blue.json"), login("blue@example.com", 10))
      writeFileSync(join(data, "usage-co.json"), login("co@example.com", coWeek))
      if (sidesAge === null) return
      mkdirSync(join(data, "ops", "session-resume"), { recursive: true })
      writeFileSync(
        join(data, "ops", "session-resume", "sides.json"),
        `${JSON.stringify({ at: minutesAgo(sidesAge), dispatcher: "blue@example.com", workers: "co@example.com" })}\n`,
      )
    }
  const runner = ["runner", "runner-calm-heron", "b.md"]
  const worker = ["worker", "worker-brave-otter", "b.md"]
  const start = (args: string[], sidesAge: number | null, over: object = {}, coWeek?: number) =>
    spawn(
      args,
      [],
      { SETTINGS_JSON: settings(over), USAGE_JSON: weekAt(100) },
      undefined,
      undefined,
      files(sidesAge, coWeek),
    )

  test.each([
    ["a runner", runner],
    ["a worker", worker],
  ])("%s starts on the workers' side of a fresh sides.json", async (_, args) => {
    const r = await start(args, 2)
    expect(r.code, r.err).toBe(0)
    expect(r.out).toContain(
      "no --account, so it starts on co@example.com, the workers' side in ops/session-resume/sides.json, with room: its week is at 20% (usage-co.json)",
    )
    expect(launchOf(r)).toContain("-a co@example.com -w")
  })

  test.each([
    ["over 10 minutes old", 11, {}, 20],
    ["missing", null, {}, 20],
    ["naming a workers' side with no room", 2, {}, 100],
    ["naming a workers' side that is parked", 2, { parked: true }, 20],
    ["read by a kind usage.pinnedKinds names", 2, { "usage.pinnedKinds": ["runner"] }, 20],
  ])(
    "a runner's start with sides.json %s keeps the first listed login with room",
    async (_, age, over, coWeek) => {
      const until = new Date(Date.now() + 86_400_000).toISOString()
      const rows =
        "parked" in over
          ? {
              "usage.accounts": [
                { email: "blue@example.com" },
                { email: "co@example.com", parkedUntil: until },
              ],
            }
          : over
      const r = await start(runner, age, rows, coWeek)
      expect(r.code, r.err).toBe(0)
      expect(r.out).toContain(
        "no --account, so it starts on blue@example.com, the first login in usage.accounts with room: its week is at 10% (usage-blue.json)",
      )
    },
  )

  test.each([
    ["over 10 minutes old", 11],
    ["missing", null],
  ])("a worker with no --account and sides.json %s is refused as before", async (_, age) => {
    const r = await start(worker, age)
    expect(r.code).toBe(1)
    expect(r.err).toContain(
      "names its login with --account <email>, since a bare start's pick cannot follow which login takes which work: usage.accounts lists blue@example.com, co@example.com",
    )
  })

  test("an explicit --account wins over a fresh sides.json", async () => {
    const r = await start([...worker, "--account", "blue@example.com"], 2)
    expect(r.code, r.err).toBe(0)
    expect(launchOf(r)).toContain("-a blue@example.com -w")
  })

  // PG-3652: a pass under a start policy for blue, over a kept side on co, writes blue as the workers' side, so a bare start lands on blue
  test("a worker's bare start after a pass under a start policy for the first login starts on it", async () => {
    const { dir } = await policyPass(
      ["blue@example.com", "co@example.com"],
      "blue@example.com",
      "co@example.com",
    )
    const sides = readFileSync(join(dir, "ops", "session-resume", "sides.json"), "utf8")
    rmSync(dir, { force: true, recursive: true })
    const r = await spawn(
      worker,
      [],
      { SETTINGS_JSON: settings(), USAGE_JSON: weekAt(100) },
      undefined,
      undefined,
      (home) => {
        files(null)(home)
        const at = join(home, ".playground", "ops", "session-resume")
        mkdirSync(at, { recursive: true })
        writeFileSync(join(at, "sides.json"), sides)
      },
    )
    expect(r.code, r.err).toBe(0)
    expect(launchOf(r)).toContain("-a blue@example.com -w")
  })
})
