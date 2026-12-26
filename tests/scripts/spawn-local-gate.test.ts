import { describe, expect, setDefaultTimeout, test } from "bun:test"
import { mkdirSync, writeFileSync } from "node:fs"

import { capacityLog, lw, placing, root, script, spawn } from "./spawn-fake"
import { HERE, ID, command, local, modelState, sized } from "./spawn-local-fake"

// Every case runs spawn.sh, which starts fake processes and waits on them; one took 19.9s on the loaded runner box, so each gets twice that.
setDefaultTimeout(40_000)

describe("the local gate: at most the sessions this machine's model server takes at once", () => {
  const row = (name: string, status = "working") => ({ name, role: "worker", status, task: "t" })
  const pinned =
    (names: string[], state: object | string | null = sized(6)) =>
    (home: string) => {
      if (state !== null) modelState(state)(home)
      mkdirSync(lw(home, "backends"), { recursive: true })
      for (const name of names) writeFileSync(lw(home, "backends", name), "claude-code local\n")
    }
  const six = [
    "b2c3d4-worker",
    "c3d4f5-worker",
    "d4f5g6-worker",
    "f5g6h7-worker",
    "g6h7j8-worker",
    "h7j8k9-worker",
  ]
  const roster = (rows: object[]) => ({
    FAKE_CPU_IDLE: "80",
    ROSTER_JSON: JSON.stringify({ agents: rows }),
  })
  const start = ["worker", "t4n7vx-worker", "b.md", "--backend", "local"]

  test("a seventh local session is refused before herdr runs, naming the six and the state file", async () => {
    const r = await local(start, roster(six.map((n) => row(n))), pinned(six))
    expect(r.code).toBe(1)
    expect(r.err).toContain(
      `6 live local sessions (${six.join(", ")}), and the local model here serves 6 at once (models/state.json)`,
    )
    expect(placing(r)).toEqual([])
  })

  test("a sixth starts, and rows pinned elsewhere or ended count for none", async () => {
    const rows = [
      ...six.slice(0, 5).map((n) => row(n)),
      row(six[5]!, "ended"),
      row("j8k9m2-worker"),
    ]
    const r = await local(start, roster(rows), (home) => {
      pinned(six)(home)
      writeFileSync(lw(home, "backends", "j8k9m2-worker"), "claude-code glm\n")
    })
    expect(r.code, r.err).toBe(0)
  })

  // #3603: a pin that is not UTF-8 reads as not local, as an unreadable one does, so the gate still runs
  test("a sixth starts beside a live row whose pin is not UTF-8, which counts for none", async () => {
    const rows = [...six.slice(0, 5).map((n) => row(n)), row(six[5]!)]
    const r = await local(start, roster(rows), (home) => {
      pinned(six.slice(0, 5))(home)
      writeFileSync(lw(home, "backends", six[5]!), Buffer.from([0xff, 0xfe, 0x0a]))
    })
    expect(r.code, r.err).toBe(0)
  })

  test("the cap is the maxSessions the model switch gives this machine's server", async () => {
    const two = six.slice(0, 2)
    const r = await local(start, roster(two.map((n) => row(n))), pinned(two, sized(2)))
    expect(r.code).toBe(1)
    expect(r.err).toContain("2 live local sessions")
    expect(r.err).toContain("serves 2 at once (models/state.json)")
  })

  test("a machine whose state names its server on 8001 caps at that server's maxSessions", async () => {
    const two = six.slice(0, 2)
    const r = await local(start, roster(two.map((n) => row(n))), pinned(two, sized(2, HERE, 8001)))
    expect(r.code).toBe(1)
    expect(r.err).toContain("serves 2 at once (models/state.json)")
  })

  test.each([
    ["no state file", null],
    ["no entry for this machine", sized(2, "another-machine")],
    ["no server on a port a local start takes", sized(2, HERE, 9000)],
  ])("with %s the cap falls back to K's 6", async (_, state) => {
    const five = six.slice(0, 5)
    const passes = await local(start, roster(five.map((n) => row(n))), pinned(five, state))
    expect(passes.code, passes.err).toBe(0)
    const refused = await local(start, roster(six.map((n) => row(n))), pinned(six, state))
    expect(refused.code).toBe(1)
    expect(refused.err).toContain(
      "serves 6 at once (K's limit, as models/state.json sizes no server on 8000 here)",
    )
  })

  // the keep beat's speed on this machine's server, written now unless an age in minutes is given
  const reading = (
    speed: { decodeTps: number | null; ttftMean: number | null; waiting: number },
    minutesOld = 0,
  ) => {
    const state = sized(6) as { machines: Record<string, { servers: Record<string, object> }> }
    const servers = state.machines[HERE]!.servers
    const [model] = Object.keys(servers)
    const at = new Date(Date.now() - minutesOld * 60_000).toISOString()
    servers[model!] = { ...servers[model!], speed: { at, ...speed } }
    return state
  }
  const two = six.slice(0, 2)
  const quick = { decodeTps: 30, ttftMean: 3, waiting: 0 }

  test.each([
    ["a speed that clears both floors with one more", quick, 0, two],
    ["a window with no samples", { decodeTps: null, ttftMean: null, waiting: 0 }, 0, two],
    [
      "a slow reading older than 15 minutes, which counts as no samples",
      { decodeTps: 1, ttftMean: 60, waiting: 0 },
      20,
      two,
    ],
    [
      "a slow reading with no live local session, whose share it is not",
      { ...quick, decodeTps: 1 },
      0,
      [],
    ],
  ])("PG-2559 %s starts", async (_, speed, minutesOld, live) => {
    const r = await local(
      start,
      roster(live.map((n) => row(n))),
      pinned(live, reading(speed, minutesOld)),
    )
    expect(r.code, r.err).toBe(0)
  })

  test.each([
    [
      "a speed under the floor with one more",
      { ...quick, decodeTps: 20 },
      "each of the 2 live local sessions decodes 20.0 tokens a second, so one more would leave about 13.3, under the speed floor of 15 (localModels.minTps)",
      two,
    ],
    [
      "a request waiting",
      { ...quick, waiting: 1 },
      "the local model here has 1 request waiting, so one more session would queue behind them",
      two,
    ],
    [
      "a first token too slow",
      { ...quick, ttftMean: 12 },
      "the local model here takes 12.0 s on average to a first token, at or over the first-token floor of 10 s (localModels.maxFirstTokenSeconds)",
      two,
    ],
    [
      "a request waiting with no live local session",
      { ...quick, waiting: 1 },
      "the local model here has 1 request waiting, so one more session would queue behind them",
      [],
    ],
    [
      "a first token too slow with no live local session",
      { ...quick, ttftMean: 12 },
      "the local model here takes 12.0 s on average to a first token, at or over the first-token floor of 10 s (localModels.maxFirstTokenSeconds)",
      [],
    ],
  ])(
    "PG-2559 %s is refused before herdr runs, naming the reading",
    async (_, speed, says, live) => {
      const r = await local(start, roster(live.map((n) => row(n))), pinned(live, reading(speed)))
      expect(r.code).toBe(1)
      expect(r.err).toContain(says)
      expect(placing(r)).toEqual([])
    },
  )

  test("a resume of a live local row at the cap brings it back", async () => {
    const r = await local(
      ["resume", six[0]!, root, ID],
      roster(six.map((n) => row(n))),
      pinned(six),
    )
    expect(r.code, r.err).toBe(0)
  })

  // #2716: a worker closed after its push gave its lane to another, and its resume for the review passed as already counted: seven sessions on a cap of six
  test("a resume of a row closed 2 minutes ago is refused at the cap, since another session may hold its lane", async () => {
    const name = "t4n7vx-worker"
    const r = await local(
      ["resume", name, root, ID],
      roster([...six.map((n) => row(n)), row(name, "ended")]),
      (home) => {
        pinned([...six, name])(home)
        mkdirSync(lw(home, "closes"), { recursive: true })
        const at = new Date(Date.now() - 120_000)
        writeFileSync(
          lw(home, "closes", name),
          `${Math.floor(at.getTime() / 1000)} ${at.toISOString().slice(0, 19)}Z working\n`,
        )
      },
    )
    expect(r.code).toBe(1)
    expect(r.err).toContain(`6 live local sessions (${six.join(", ")})`)
    expect(placing(r)).toEqual([])
  })

  test("a state file that does not read refuses a local start, naming the file", async () => {
    const r = await local(start, {}, modelState("{ not json"))
    expect(r.code).toBe(1)
    expect(r.err).toContain("state.json (does not read)")
    expect(placing(r)).toEqual([])
  })

  test("a Claude start reads no local model", async () => {
    const r = await spawn(
      ["worker", "t4n7vx-worker", "b.md"],
      [],
      {},
      script,
      undefined,
      modelState("{ not json"),
    )
    expect(r.code, r.err).toBe(0)
    expect(r.curl).toBeUndefined()
    expect(command(r)).not.toContain("CLAUDE_CODE_FILE_READ_MAX_OUTPUT_TOKENS")
  })
})

describe("a local start reads swap-ins as the median of 3 one-second samples", () => {
  const start = ["worker", "t4n7vx-worker", "b.md", "--backend", "local"]

  test.each([
    ["lands on one second at 8403/s, the seconds after it at 5/s", "8403 5 5"],
    ["reads one second at 8403/s between seconds at 5/s", "5 8403 5"],
  ])("PG-2659 a start that %s passes, reading 5/s", async (_, swapins) => {
    const r = await local(start, { FAKE_SWAPINS: swapins })
    expect(r.code, r.err).toBe(0)
    expect(capacityLog(r).at(-1).readings.swapins).toBe(5)
  })

  test("PG-2659 swap-ins over 100/s in two of the three seconds still refuse", async () => {
    const r = await local(start, { FAKE_SWAPINS: "150 8403 120" })
    expect(r.code).toBe(1)
    expect(r.err).toContain(
      "the memory gate holds it: swap-ins are 150/s (vm_stat), and a local session starts under 100/s",
    )
    expect(placing(r)).toEqual([])
  })
})
