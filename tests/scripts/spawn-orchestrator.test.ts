import { describe, expect, setDefaultTimeout, test } from "bun:test"
import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"

import {
  capacityLog,
  launchAfterRm,
  minutesAgo,
  placing,
  RAN_ID,
  root,
  scratch,
  script,
  spawn,
  trusting,
  weekAt,
} from "./spawn-fake"

// Every case runs spawn.sh, which starts fake processes and waits on them; one took 19.9s on the loaded runner box, so each gets twice that.
setDefaultTimeout(40_000)

const rosterOf = (agents: object[]) => JSON.stringify({ agents, updatedAt: "2026-11-03T00:00:00Z" })
// An orchestrator of a manager kind outside the six named ones, as roster.ts set writes its row.
const ASSISTANT = "x7mh4d-assistant"
const seated = rosterOf([
  {
    kind: "assistant",
    name: ASSISTANT,
    reportsTo: "dispatcher",
    role: "manager",
    status: "ended",
    task: "t",
  },
])

// The three gates a manager start takes, each failing alone, with the words its refusal prints.
const failing: [string, Record<string, string>, string][] = [
  [
    "load",
    { FAKE_LOAD5: "15.00" },
    "max(load1, load5) is 15.00 (load1 1.00, load5 15.00) and 0 started in the last 5 minutes",
  ],
  [
    "memory",
    { FAKE_PRESSURE: "4" },
    "pressure level is 4 (sysctl kern.memorystatus_vm_pressure_level), 1 or 2 passes",
  ],
  ["usage", { USAGE_JSON: "{ nope" }, "usage.json (does not read)"],
]

describe("spawn.sh manager starts any orchestrator the roster kinds", () => {
  test("a kind outside the six, with its reportsTo, passes --check", async () => {
    const r = await spawn(["manager", ASSISTANT, "b.md", "--check"], [], { ROSTER_JSON: seated })
    expect(r.code, r.err).toBe(0)
    expect(r.out).toContain(`ok: ${ASSISTANT} can start`)
    expect(placing(r)).toEqual([])
  })

  test("it starts as a lead in the leads worktree, reporting to the session its row names", async () => {
    const r = await spawn(["manager", ASSISTANT, "brief-assistant.md"], [], { ROSTER_JSON: seated })
    expect(r.code, r.err).toBe(0)
    const command = launchAfterRm(r)
    expect(command).toStartWith(`(env PLAYGROUND_ROLE=lead claude -n ${ASSISTANT} `)
    expect(command).toContain(
      `You are ${ASSISTANT}, a lead in the Playground factory; you report to dispatcher.`,
    )
    expect(r.roster).toContain("kind=assistant")
  })

  test("a resume reopens it as a lead", async () => {
    const r = await spawn(["resume", ASSISTANT, root], [], { ROSTER_JSON: seated }, undefined, {
      name: ASSISTANT,
      backend: "claude",
    })
    expect(r.code, r.err).toBe(0)
    expect(launchAfterRm(r)).toStartWith(`(env PLAYGROUND_ROLE=lead claude --resume ${RAN_ID} `)
  })

  // The Assistant ran under a worker's name, and a resume that read its kind from the name rewrote its row to kind=worker (#805).
  test("a resume of a worker-named orchestrator keeps the row's kind, not the name's", async () => {
    const name = "r4qmq4-worker"
    const roster = rosterOf([
      {
        kind: "assistant",
        name,
        reportsTo: "dispatcher",
        role: "manager",
        status: "ended",
        task: "t",
      },
    ])
    const r = await spawn(["resume", name, root], [], { ROSTER_JSON: roster }, undefined, {
      name,
      backend: "claude",
    })
    expect(r.code, r.err).toBe(0)
    expect(launchAfterRm(r)).toStartWith(`(env PLAYGROUND_ROLE=lead claude --resume ${RAN_ID} `)
    expect(r.roster).toContain("kind=assistant")
    expect(r.roster).not.toContain("kind=worker")
  })

  test("a column of it is refused, naming the manager start it takes", async () => {
    const r = await spawn(["column", ASSISTANT, "w1:p2", "b.md"], [], { ROSTER_JSON: seated })
    expect(r.code).toBe(1)
    expect(placing(r)).toEqual([])
    expect(r.err).toContain(
      `${ASSISTANT} opens in a workspace of its own: spawn.sh manager ${ASSISTANT} <brief>`,
    )
  })

  test("its long column form is refused the same way", async () => {
    const r = await spawn(["column", "lead", ASSISTANT, "dispatcher", "w1:p2", "b.md"], [], {
      ROSTER_JSON: seated,
    })
    expect(r.code).toBe(1)
    expect(r.err).toContain(
      `${ASSISTANT} opens in a workspace of its own: spawn.sh manager ${ASSISTANT} <brief>`,
    )
  })

  test("a name the roster gives no manager kind is refused, naming the roster.ts set that fixes it", async () => {
    const r = await spawn(["manager", "x7mh4d-worker", "b.md"], [], {
      ROSTER_JSON: rosterOf([
        {
          kind: "worker",
          name: "x7mh4d-worker",
          reportsTo: "dispatcher",
          role: "worker",
          task: "t",
        },
      ]),
    })
    expect(r.code).toBe(1)
    expect(placing(r)).toEqual([])
    expect(r.err).toContain(
      "roster.ts set <name> kind=<kind> reportsTo=<session> task=<what it does>",
    )
  })

  test("an orchestrator whose row names no reportsTo is refused, naming the roster.ts set that fixes it", async () => {
    const r = await spawn(["manager", ASSISTANT, "b.md"], [], {
      ROSTER_JSON: rosterOf([{ kind: "assistant", name: ASSISTANT, role: "manager", task: "t" }]),
    })
    expect(r.code).toBe(1)
    expect(placing(r)).toEqual([])
    expect(r.err).toContain(
      `${ASSISTANT} is an orchestrator of the assistant kind, and its roster row names no session it reports to: roster.ts set ${ASSISTANT} reportsTo=<session>`,
    )
  })
})

describe("a manager start takes the capacity gate, and the first dispatcher starts past it", () => {
  test.each(failing)("the %s gate refuses an orchestrator's start", async (gate, env, says) => {
    const r = await spawn(["manager", ASSISTANT, "b.md"], [], { ...env, ROSTER_JSON: seated })
    expect(r.code).not.toBe(0)
    expect(placing(r)).toEqual([])
    expect(r.err).toContain(`the ${gate} gate holds it: `)
    expect(r.err).toContain(says)
    expect(capacityLog(r)).toEqual([expect.objectContaining({ gate, verdict: "refused" })])
  })

  test.each(failing)("the %s gate refuses a builder's start", async (gate, env) => {
    const r = await spawn(["manager", "builder", "b.md"], [], env)
    expect(r.code).not.toBe(0)
    expect(placing(r)).toEqual([])
    expect(capacityLog(r)).toEqual([expect.objectContaining({ gate, verdict: "refused" })])
  })

  test.each(failing)(
    "the first dispatcher starts past the %s gate, its row skipped",
    async (gate, env, says) => {
      const r = await spawn(["manager", "dispatcher", "b.md"], [], env)
      expect(r.code, r.err).toBe(0)
      expect(launchAfterRm(r)).toContain("claude -n dispatcher")
      expect(r.out).toContain(
        `spawn.sh: the first dispatcher starts past the ${gate} gate, which would hold another start: `,
      )
      expect(r.out).toContain(says)
      expect(capacityLog(r)).toEqual([
        expect.objectContaining({
          detail: expect.stringContaining(says),
          gate,
          verdict: "skipped",
        }),
      ])
    },
  )

  // A skip lets the gates after it read, so the login pick still runs: this machine's login at 98% of its week, another at 30%.
  test("the first dispatcher past the load gate still starts on the login with room", async () => {
    const other = (home: string) =>
      writeFileSync(
        join(home, ".playground", "usage-nd941z.json"),
        JSON.stringify({
          ...JSON.parse(weekAt(30)),
          account: "quilla@example.net",
          writtenAt: minutesAgo(0),
        }),
      )
    const r = await spawn(
      ["manager", "dispatcher", "b.md"],
      [],
      { FAKE_LOAD5: "15.00", USAGE_JSON: weekAt(98) },
      script,
      undefined,
      other,
    )
    expect(r.code, r.err).toBe(0)
    expect(r.out).toContain("spawn.sh: the first dispatcher starts past the load gate")
    expect(r.out).not.toContain("Wait for it to fall")
    expect(r.out).toContain("starts on quilla@example.net")
    expect(capacityLog(r)).toEqual([
      expect.objectContaining({
        gate: "load",
        readings: expect.objectContaining({ account: "quilla@example.net" }),
        verdict: "skipped",
      }),
    ])
  })

  test("the first dispatcher past load, memory and usage starts on its own login, one row naming all three", async () => {
    const r = await spawn(["manager", "dispatcher", "b.md"], [], {
      FAKE_LOAD5: "15.00",
      FAKE_PRESSURE: "4",
      USAGE_JSON: "{ nope",
    })
    expect(r.code, r.err).toBe(0)
    expect(launchAfterRm(r)).toContain("claude -n dispatcher")
    for (const gate of ["load", "memory", "usage"])
      expect(r.out).toContain(`spawn.sh: the first dispatcher starts past the ${gate} gate`)
    expect(r.out).not.toContain("starts on ")
    expect(capacityLog(r)).toEqual([
      expect.objectContaining({ gate: "load, memory, usage", verdict: "skipped" }),
    ])
  })

  // playground dispatcher's own start, startDispatcher, run against the real spawn.sh, since a stand-in that refuses the account hides that spawn.sh lets the first dispatcher past the usage gate (#3266)
  const wrapper = join(scratch, "start-dispatcher.sh")
  const START = `import { startDispatcher } from ${JSON.stringify(join(root, "packages/scripts/src/playground/spawn.ts"))}
const data = process.env.HOME + "/.playground"
const template = ${JSON.stringify(join(root, "scripts/briefs/dispatcher.md"))}
console.log(JSON.stringify(await startDispatcher({ data, live: [], name: "dispatcher", spawn: ${JSON.stringify(script)}, template })))`
  writeFileSync(join(scratch, "start-dispatcher.ts"), START)
  writeFileSync(
    wrapper,
    `exec ${process.execPath} --no-env-file ${join(scratch, "start-dispatcher.ts")}\n`,
  )
  const RECORDED = "quilla@example.net"
  const parkedUntil = `${new Date(Date.now() + 86_400_000).toISOString().slice(0, 19)}Z`
  test.each([
    ["with room starts on it", 30, {}, null],
    ["whose week is spent takes the login a bare start picks", 100, {}, "its week reads 100%"],
    [
      "that is parked takes the login a bare start picks",
      30,
      { "usage.accounts": [{ email: RECORDED, parkedUntil }] },
      `is parked until ${parkedUntil}`,
    ],
  ])("the dispatcher's record names an account: one %s (#3266)", async (_, week, settings, why) => {
    const r = await spawn(
      ["manager", "dispatcher", "b.md"],
      [],
      {
        CLAUDE_JSON: trusting(undefined),
        SETTINGS_JSON: JSON.stringify(settings),
        USAGE_JSON: weekAt(20),
      },
      wrapper,
      undefined,
      (home) => {
        const data = join(home, ".playground")
        writeFileSync(
          join(data, "usage-quilla.json"),
          JSON.stringify({
            ...JSON.parse(weekAt(week)),
            account: RECORDED,
            writtenAt: minutesAgo(0),
          }),
        )
        mkdirSync(join(data, "resume"), { recursive: true })
        writeFileSync(
          join(data, "resume", "dispatcher.sh"),
          `exec ${script} resume dispatcher ${root} ${RAN_ID} --account ${RECORDED}\n`,
        )
      },
    )
    const { code, message } = JSON.parse(r.out)
    expect(code, message).toBe(0)
    const launch = launchAfterRm(r)
    expect(launch).toContain("claude -n dispatcher")
    if (why === null) {
      expect(message).toBe("Started dispatcher")
      expect(launch).toContain(`-a ${RECORDED} -w`)
    } else {
      expect(message).toStartWith(
        `Started dispatcher on this machine's own login, since the start's check held ${RECORDED}, its record's account: --account ${RECORDED}`,
      )
      expect(message).toContain(why)
      expect(launch).not.toContain(RECORDED)
    }
  })

  test("a stale usage.json's skip line drops its advice to run again", async () => {
    const r = await spawn(["manager", "dispatcher", "b.md"], [], {
      USAGE_JSON: JSON.stringify({ ...JSON.parse(weekAt(20)), writtenAt: minutesAgo(16) }),
    })
    expect(r.code, r.err).toBe(0)
    expect(r.out).toContain("usage.json was written 16 minutes ago")
    expect(r.out).not.toContain("wait for its next run")
  })

  test("--check on the first dispatcher past a gate writes a check row and says it can start", async () => {
    const r = await spawn(["manager", "dispatcher", "b.md", "--check"], [], { FAKE_LOAD5: "15.00" })
    expect(r.code, r.err).toBe(0)
    expect(r.out).toContain("ok: dispatcher can start")
    expect(capacityLog(r)).toEqual([expect.objectContaining({ gate: "load", verdict: "check" })])
  })

  test("a first dispatcher's skipped row counts as a start in the load gate's window", async () => {
    const skipped = JSON.stringify({
      at: new Date().toISOString().slice(0, 19) + "Z",
      gate: "memory",
      readings: { units: 2 },
      verdict: "skipped",
    })
    const r = await spawn(["runner", "runner-x", "b.md"], [], {
      CAPACITY_JSONL: `${skipped}\n`,
      FAKE_LOAD5: "11.00",
    })
    expect(r.err).toContain("and 1 started in the last 5 minutes")
  })
})
