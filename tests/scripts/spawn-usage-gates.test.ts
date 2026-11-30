import { describe, expect, setDefaultTimeout, test } from "bun:test"

import { capacityLog, minutesAgo, placing, root, spawn, usage, weekAt } from "./spawn-fake"

// Every case runs spawn.sh, which starts fake processes and waits on them; one took 19.9s on the loaded runner box, so each gets twice that.
setDefaultTimeout(40_000)

describe("the capacity gate refuses and spawns nothing", () => {
  const SPARE_SKIPPED =
    "skipped (--account spare@example.com: this machine holds no usage-spare.json for it under 60 minutes old, which the ops tick's other-logins beat writes)"
  const capResetsAt = new Date(Date.now() + 3_600_000)
  // Each row builds its file inside the test, so no stamp is older than the moment the case runs.
  const claudeUsageRefusals: [string, () => string, ...string[]][] = [
    [
      "usage.json unreadable",
      () => "{ nope",
      "the usage gate holds it: it cannot read",
      "usage.json (does not read)",
    ],
    [
      "usage.json stale",
      () => JSON.stringify(usage({ writtenAt: minutesAgo(16) })),
      "the usage gate holds it: usage.json was written 16 minutes ago (writtenAt), 15 is its limit",
      "The ops-usage job writes it every 5 minutes; wait for its next run and try again.",
    ],
    [
      "the 5-hour window at its limit",
      () =>
        JSON.stringify(
          usage({
            rate_limits: {
              five_hour: { used_percentage: 100, resets_at: capResetsAt.toISOString() },
              seven_day: {
                used_percentage: 20,
                resets_at: new Date(Date.now() + 5 * 86_400_000).toISOString(),
              },
            },
          }),
        ),
      "the usage gate holds it: the 5-hour window is at 100% (usage.json five_hour.used_percentage), 100 is its limit",
      `. It resets ${capResetsAt.toISOString().slice(11, 16)} UTC.`,
    ],
    [
      "the week at its limit",
      () => weekAt(100),
      "the usage gate holds it: the week is at 100% (usage.json seven_day.used_percentage), 100 is its limit. It resets ",
    ],
    [
      "no week share",
      () => JSON.stringify(usage({ rate_limits: { five_hour: usage().rate_limits.five_hour } })),
      "the usage gate holds it: usage.json holds no week share",
    ],
  ]
  for (const [name, raw, ...says] of claudeUsageRefusals) {
    test(`Claude usage: ${name} is refused`, async () => {
      const r = await spawn(["worker", "worker-brave-otter", "b.md"], [], { USAGE_JSON: raw() })
      expect(r.code).not.toBe(0)
      expect(placing(r)).toEqual([])
      for (const fragment of says) expect(r.err).toContain(fragment)
      // the row carries the words the refusal printed, so the log alone names why
      const detail = r.err.match(/the usage gate holds it: (.*)/)?.[1]
      expect(capacityLog(r)).toEqual([
        expect.objectContaining({ detail, gate: "usage", verdict: "refused" }),
      ])
    })
  }

  // A fresh install has no usage.json until its usage job first runs, which nothing in the app starts: a file never written passes every start, the dispatcher's and each worker's it starts, and its row says so; one that exists still has to read, be fresh and be under its limits.
  test.each([
    ["a worker", ["worker", "worker-brave-otter", "b.md"]],
    ["the dispatcher", ["manager", "dispatcher", "b.md"]],
  ])("Claude usage: %s starts while usage.json has never been written", async (_, args) => {
    const r = await spawn(args, [], { USAGE_JSON: "absent" })
    expect(r.err).not.toContain("the usage gate holds it")
    expect(r.code).toBe(0)
    expect(placing(r)).not.toEqual([])
    expect(capacityLog(r)).toEqual([
      expect.objectContaining({
        gate: null,
        readings: expect.objectContaining({ usage: "unread (usage.json not yet written)" }),
        verdict: "pass",
      }),
    ])
  })

  test("a session on --account with no usage.json and no usage-spare.json skips the usage check", async () => {
    const r = await spawn(
      ["worker", "worker-brave-otter", "b.md", "--account", "spare@example.com"],
      [],
      { USAGE_JSON: "absent" },
    )
    expect(r.code).toBe(0)
    expect(capacityLog(r)).toEqual([
      expect.objectContaining({
        readings: expect.objectContaining({
          usage: SPARE_SKIPPED,
        }),
        verdict: "pass",
      }),
    ])
  })

  // Every usage stop sits at the account's real limit: a start and a resume both run until the week or the 5-hour window reads 100%.
  // A reading still under its file's age limit can name a window that has already reset, which holds the account's whole window again.
  const pastReset = (window: "five_hour" | "seven_day") => {
    const ahead = { resets_at: new Date(Date.now() + 3_600_000).toISOString(), used_percentage: 20 }
    const past = { resets_at: new Date(Date.now() - 60_000).toISOString(), used_percentage: 100 }
    return JSON.stringify(
      usage({
        rate_limits: {
          five_hour: window === "five_hour" ? past : ahead,
          seven_day: window === "seven_day" ? past : ahead,
        },
      }),
    )
  }
  test.each([
    ["a 5-hour window at 95%", () => weekAt(20, 95)],
    ["a week at 99%", () => weekAt(99)],
    ["a week past its old daily pace", () => weekAt(29)],
    ["a 5-hour window read at 100% that reset a minute ago", () => pastReset("five_hour")],
    ["a week read at 100% that reset a minute ago", () => pastReset("seven_day")],
  ])("Claude usage: a start with %s goes ahead", async (_, raw) => {
    const r = await spawn(["worker", "worker-brave-otter", "b.md"], [], { USAGE_JSON: raw() })
    expect(r.err).not.toContain("the usage gate holds it")
    expect(r.code).toBe(0)
    expect(placing(r)).not.toEqual([])
    const [row] = capacityLog(r)
    expect(row).toEqual(expect.objectContaining({ gate: null, verdict: "pass" }))
    expect(row.readings.pace).toBeUndefined()
  })

  test("Claude usage: a 5-hour window at 99.9% starts and one at 100% is refused", async () => {
    const under = await spawn(["worker", "worker-brave-otter", "b.md"], [], {
      USAGE_JSON: weekAt(20, 99.9),
    })
    expect(under.code).toBe(0)
    const at = await spawn(["worker", "worker-brave-otter", "b.md"], [], {
      USAGE_JSON: weekAt(20, 100),
    })
    expect(at.code).not.toBe(0)
    expect(placing(at)).toEqual([])
    expect(at.err).toContain(
      "the usage gate holds it: the 5-hour window is at 100% (usage.json five_hour.used_percentage), 100 is its limit",
    )
  })

  const ID = "a7e37f18-1fa1-4cb2-a26e-4ff414fd4b27"
  const RESUMED = "t4n7vx-worker"
  const roster = (status: string) =>
    JSON.stringify({ agents: [{ name: RESUMED, role: "worker", status, task: "t" }] })
  const resume = (status: string, week: number) =>
    spawn(
      ["resume", RESUMED, root, ID],
      [],
      { ROSTER_JSON: roster(status), USAGE_JSON: weekAt(week) },
      undefined,
      { name: RESUMED, backend: "claude" },
    )

  test.each([
    ["a live row", "working"],
    ["an ended row", "ended"],
  ])("Claude usage: a resume of %s goes ahead at a week of 99 percent", async (_, status) => {
    const r = await resume(status, 99)
    expect(r.err).not.toContain("the usage gate holds it")
    expect(r.code).toBe(0)
    expect(capacityLog(r)).toEqual([
      expect.objectContaining({ readings: expect.objectContaining({ week: 99 }), verdict: "pass" }),
    ])
  })

  test("Claude usage: a resume of a live row at 100% is refused", async () => {
    const r = await resume("working", 100)
    expect(r.code).not.toBe(0)
    expect(r.err).toContain(
      "the usage gate holds it: the week is at 100% (usage.json seven_day.used_percentage), 100 is its limit",
    )
  })

  test("a session on --account skips usage.json, whose readings name another login", async () => {
    const r = await spawn(
      ["worker", "worker-brave-otter", "b.md", "--account", "spare@example.com"],
      [],
      { USAGE_JSON: JSON.stringify(usage({ writtenAt: minutesAgo(16) })) },
    )
    expect(r.code).toBe(0)
    expect(capacityLog(r)).toEqual([
      expect.objectContaining({
        verdict: "pass",
        readings: expect.objectContaining({
          usage: SPARE_SKIPPED,
        }),
      }),
    ])
  })

  // --account spare@example.com is judged on its own usage-spare.json, which the ops tick's other-logins beat writes every 30 minutes, by a bare start's limits while under 60 minutes old.
  const spareWeek = (week: number, written = minutesAgo(10)) =>
    JSON.stringify({
      ...JSON.parse(weekAt(week)),
      account: "spare@example.com",
      writtenAt: written,
    })
  const onSpare = (env: Record<string, string>) =>
    spawn(["worker", "worker-brave-otter", "b.md", "--account", "spare@example.com"], [], env)

  test("a session on --account with a fresh usage-spare.json at 100% is refused", async () => {
    const r = await onSpare({ SPARE_USAGE_JSON: spareWeek(100) })
    expect(r.code).not.toBe(0)
    expect(placing(r)).toEqual([])
    expect(r.err).toContain(
      "the usage gate holds it: --account spare@example.com: its week reads 100% (usage-spare.json seven_day.used_percentage) until",
    )
  })

  test("a session on --account with a fresh usage-spare.json at 99% starts, and its row reads that week", async () => {
    const r = await onSpare({ SPARE_USAGE_JSON: spareWeek(99) })
    expect(r.code).toBe(0)
    expect(placing(r)).not.toEqual([])
    expect(capacityLog(r)).toEqual([
      expect.objectContaining({ readings: expect.objectContaining({ week: 99 }), verdict: "pass" }),
    ])
  })

  test.each([
    ["60 minutes old", () => spareWeek(99, minutesAgo(60))],
    [
      "naming another account",
      () => JSON.stringify({ ...JSON.parse(spareWeek(99)), account: "spare@other.example" }),
    ],
    ["that does not read", () => "{ nope"],
  ])("a session on --account with a usage-spare.json %s skips the usage check", async (_, raw) => {
    const r = await onSpare({ SPARE_USAGE_JSON: raw() })
    expect(r.code).toBe(0)
    expect(capacityLog(r)).toEqual([
      expect.objectContaining({
        readings: expect.objectContaining({ usage: SPARE_SKIPPED }),
        verdict: "pass",
      }),
    ])
  })
})
