import { describe, expect, setDefaultTimeout, test } from "bun:test"

import { launchAfterRm, others, placing, root, spawn } from "./spawn-fake"

// Every case runs spawn.sh, which starts fake processes and waits on them; one took 19.9s on the loaded runner box, so each gets twice that.
setDefaultTimeout(40_000)

// The two manager kinds no sessions.names name holds, seated by their roster rows as roster.ts set writes them.
const ROSTER_JSON = JSON.stringify({
  agents: ["assistant", "orchestrator"].map((kind) => ({
    kind,
    name: `x7mh4d-${kind}`,
    reportsTo: "dispatcher",
    role: "manager",
    status: "ended",
    task: "t",
  })),
  updatedAt: "2026-11-03T00:00:00Z",
})

const MANAGERS: [string, string][] = [
  ["assistant", "x7mh4d-assistant"],
  ["builder", "builder"],
  ["dispatcher", "dispatcher"],
  ["ops", "ops"],
  ["optimizer", "optimizer"],
  ["orchestrator", "x7mh4d-orchestrator"],
  ["planner", "planner"],
]
const starts = MANAGERS.flatMap(([kind, name]) =>
  ["glm", "local"].map((backend) => [kind, backend, name] as const),
)

describe("a manager plans and routes, so it starts on Claude alone (the glm rule)", () => {
  test.each(starts)(
    "the %s kind on --backend %s is refused before herdr runs",
    async (kind, backend, name) => {
      const r = await spawn(["manager", name, "b.md", "--backend", backend], [], { ROSTER_JSON })
      expect(r.code).toBe(1)
      expect(r.err).toContain(
        `${name}, a manager of the ${kind} kind, plans and routes on Claude (the glm rule), so it takes no --backend ${backend}`,
      )
      expect(placing(r)).toEqual([])
      expect(r.roster).toBeUndefined()
    },
  )

  test.each(["glm", "local"])(
    "a builder's resume pinned on %s is refused before herdr runs",
    async (backend) => {
      const r = await spawn(["resume", "builder", root], [], { ROSTER_JSON }, undefined, {
        name: "builder",
        backend: `claude-code ${backend}`,
      })
      expect(r.code).toBe(1)
      expect(r.err).toContain(
        `builder, a manager of the builder kind, plans and routes on Claude (the glm rule), so it takes no --backend ${backend}`,
      )
      expect(placing(r)).toEqual([])
    },
  )

  // What each backend's launch line holds: its endpoint, and the manager settings that deny the Agent and Workflow tools.
  const SECOND = [
    ["glm", "https://api.z.ai/api/anthropic", "factory-settings-glm-manager-400k.json"],
    ["local", "http://127.0.0.1:8000", "factory-settings-local-manager-120k.json"],
  ] as const

  test.each(SECOND)(
    "the second dispatcher starts on --backend %s",
    async (backend, url, settings) => {
      const r = await spawn(["manager", "dispatcher-2", "b.md", "--backend", backend], others(3))
      expect(r.code, r.err).toBe(0)
      expect(launchAfterRm(r)).toContain(`ANTHROPIC_BASE_URL=${url} `)
      expect(launchAfterRm(r)).toContain(`/${settings} `)
    },
  )

  // The third dispatcher by its name, and by the slot its roster row names under an <id>-dispatcher.
  const row = (name: string, slot?: string) => ({
    ROSTER_JSON: JSON.stringify({
      agents: [
        { kind: "dispatcher", name, role: "manager", slot, status: "ended", task: "t", title: "" },
      ],
      updatedAt: "2026-12-29T00:00:00Z",
    }),
  })
  const THIRD: [string, Record<string, string>][] = [
    ["dispatcher-3", {}],
    ["v5k9zc-dispatcher", row("v5k9zc-dispatcher", "3")],
  ]

  test.each(THIRD)(
    "the third dispatcher, %s, starts on Claude with no --account, reports to the first and takes no slot 2",
    async (name, env) => {
      const r = await spawn(["manager", name, "b.md"], [], env)
      expect(r.code, r.err).toBe(0)
      const launch = launchAfterRm(r)
      expect(launch).toContain(`env PLAYGROUND_ROLE=dispatcher claude -n ${name} --model `)
      expect(launch).toContain("; dispatcher briefs you with a handoff.")
      expect(launch).not.toContain("CLAUDE_CODE_OAUTH_TOKEN")
      expect(launch).not.toContain("ANTHROPIC_BASE_URL")
      expect(r.roster).toContain("kind=dispatcher")
      expect(r.roster?.some((arg) => arg.startsWith("slot="))).toBe(false)
    },
  )

  test.each(THIRD)(
    "the third dispatcher, %s, resumes on Claude with no --account",
    async (name, env) => {
      const r = await spawn(["resume", name, root], [], env, undefined, { name, backend: "claude" })
      expect(r.code, r.err).toBe(0)
      expect(launchAfterRm(r)).toContain(`-n ${name} `)
      expect(launchAfterRm(r)).not.toContain("CLAUDE_CODE_OAUTH_TOKEN")
    },
  )

  test.each(
    THIRD.flatMap(([name, env]) =>
      ["glm", "local"].map((backend) => [name, backend, env] as const),
    ),
  )(
    "the third dispatcher, %s, on --backend %s is refused before herdr runs",
    async (name, backend, env) => {
      const r = await spawn(["manager", name, "b.md", "--backend", backend], [], env)
      expect(r.code).toBe(1)
      expect(r.err).toContain(
        `${name}, a manager of the dispatcher kind, plans and routes on Claude (the glm rule), so it takes no --backend ${backend}`,
      )
      expect(placing(r)).toEqual([])
    },
  )

  test("a dispatcher whose name ends in -3 after no dispatcher's name is the second, not the third", async () => {
    const env = row("relay-3")
    const r = await spawn(["manager", "relay-3", "b.md", "--backend", "local"], [], env)
    expect(r.code, r.err).toBe(0)
    expect(r.roster).toContain("slot=2")
  })

  test.each(["dispatcher-2", "dispatcher-3"])(
    "a column of %s is refused, since it opens in a workspace of its own",
    async (name) => {
      for (const words of [
        ["column", name, "w1:p2", "b.md"],
        ["column", "dispatcher", name, "builder", "w1:p2", "b.md"],
      ]) {
        const r = await spawn(words, [])
        expect(r.code).toBe(1)
        expect(r.err).toContain(`opens in a workspace of its own: spawn.sh manager ${name} <brief>`)
        expect(placing(r)).toEqual([])
      }
    },
  )

  test("an <id>-dispatcher starts on --backend local and records slot 2", async () => {
    const r = await spawn(["manager", "k7m2qd-dispatcher", "b.md", "--backend", "local"], [])
    expect(r.code, r.err).toBe(0)
    expect(launchAfterRm(r)).toContain("ANTHROPIC_BASE_URL=http://127.0.0.1:8000 ")
    expect(r.roster).toContain("slot=2")
  })

  test.each(SECOND)(
    "the second dispatcher's resume pinned on %s passes",
    async (backend, url, settings) => {
      const r = await spawn(["resume", "dispatcher-2", root], [], {}, undefined, {
        name: "dispatcher-2",
        backend: `claude-code ${backend}`,
      })
      expect(r.code, r.err).toBe(0)
      expect(launchAfterRm(r)).toContain(`ANTHROPIC_BASE_URL=${url} `)
      expect(launchAfterRm(r)).toContain(`/${settings} `)
    },
  )
})
