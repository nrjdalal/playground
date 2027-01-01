import { describe, expect, setDefaultTimeout, test } from "bun:test"
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"

import { PORTS } from "../../packages/scripts/src/local-model/state"
import { lw, placing, root } from "./spawn-fake"
import { HERE, ID, command, local, modelState, pinOf, sized } from "./spawn-local-fake"

// Every case runs spawn.sh, which starts fake processes and waits on them; one took 19.9s on the loaded runner box, so each gets twice that.
setDefaultTimeout(40_000)

// #3894: --server <port> runs a local session on another model the factory reaches on loopback: this machine's own on 8000 by default, or the peer's through ops-model-tunnel, which forwards each of its PORTS to this machine's loopback at 10000 more.
describe("--server picks the local model a local session runs on", () => {
  const TUNNEL = PORTS[1] + 10000
  const at = (port: number) => `http://127.0.0.1:${port}`
  const start = ["worker", "t4n7vx-worker", "b.md", "--backend", "local"]
  const row = (name: string) => ({ name, role: "worker", status: "working", task: "t" })
  const roster = (names: string[]) => ({
    FAKE_CPU_IDLE: "80",
    ROSTER_JSON: JSON.stringify({ agents: names.map(row) }),
  })
  const pins = (each: Record<string, string>) => (home: string) => {
    modelState()(home)
    mkdirSync(lw(home, "backends"), { recursive: true })
    for (const [name, pin] of Object.entries(each))
      writeFileSync(lw(home, "backends", name), `${pin}\n`)
  }

  test("a start on the tunnel's port checks that port's model list, points Claude Code at it, and pins the port", async () => {
    const r = await local([...start, "--server", String(TUNNEL)])
    expect(r.code, r.err).toBe(0)
    expect(r.curl).toEqual([`-sS --max-time 5 ${at(TUNNEL)}/v1/models`])
    expect(command(r)).toContain(`ANTHROPIC_BASE_URL=${at(TUNNEL)} `)
    expect(command(r)).toContain(" --model local --effort high ")
    expect(pinOf(r, "t4n7vx-worker")).toBe(`claude-code local ${TUNNEL}\n`)
  })

  test("with no --server a start runs on this machine's model on 8000, pinned as before", async () => {
    const r = await local(start)
    expect(r.code, r.err).toBe(0)
    expect(r.curl).toEqual([`-sS --max-time 5 ${at(8000)}/v1/models`])
    expect(command(r)).toContain(`ANTHROPIC_BASE_URL=${at(8000)} `)
    expect(pinOf(r, "t4n7vx-worker")).toBe("claude-code local\n")
  })

  test("a machine whose state names its server on 8001 checks and launches on 8001, pinned as its own", async () => {
    const r = await local(start, {}, modelState(sized(6, HERE, 8001)))
    expect(r.code, r.err).toBe(0)
    expect(r.curl).toEqual([`-sS --max-time 5 ${at(8001)}/v1/models`])
    expect(command(r)).toContain(`ANTHROPIC_BASE_URL=${at(8001)} `)
    expect(pinOf(r, "t4n7vx-worker")).toBe("claude-code local\n")
  })

  test("a resume pinned on the tunnel's port runs there again and keeps its pin", async () => {
    const r = await local(["resume", "t4n7vx-worker", root, ID], {}, modelState(), {
      backend: `claude-code local ${TUNNEL}`,
      name: "t4n7vx-worker",
    })
    expect(r.code, r.err).toBe(0)
    expect(command(r)).toContain(`ANTHROPIC_BASE_URL=${at(TUNNEL)} `)
    expect(pinOf(r, "t4n7vx-worker")).toBe(`claude-code local ${TUNNEL}\n`)
  })

  test.each([
    [
      "a pin whose port is no number (#3938)",
      "claude-code local port",
      [],
      "the backend pin for t4n7vx-worker reads claude-code local port, whose port is no number",
    ],
    [
      "--server beside a standing pin (#3938)",
      `claude-code local ${TUNNEL}`,
      ["--server", String(PORTS[0] + 10000)],
      "the pin decides how t4n7vx-worker runs; --backend, --harness or --server would change it mid-life",
    ],
  ])("a resume refuses %s, and the pin stays", async (_, backend, words, why) => {
    const r = await local(["resume", "t4n7vx-worker", root, ID, ...words], {}, modelState(), {
      backend,
      name: "t4n7vx-worker",
    })
    expect(r.code).toBe(1)
    expect(r.err).toContain(why)
    expect(placing(r)).toEqual([])
    expect(pinOf(r, "t4n7vx-worker")).toBe(`${backend}\n`)
  })

  test("a tunnel whose server is down is refused before herdr runs, naming its address", async () => {
    const r = await local([...start, "--server", String(TUNNEL)], { FAKE_LOCAL_DOWN: "1" })
    expect(r.code).toBe(1)
    expect(r.err).toContain(`the local model at ${at(TUNNEL)} did not answer in 5 s`)
    expect(placing(r)).toEqual([])
  })

  test("a port that is no local model's is refused before any read, naming the ports a start takes", async () => {
    const r = await local([...start, "--server", String(TUNNEL + 1)])
    expect(r.code).toBe(1)
    expect(r.err).toContain(
      `--server ${TUNNEL + 1} is no local model's port: it takes 8000, this machine's own model, or ${PORTS.map((p) => p + 10000).join(" or ")}, the peer's through ops-model-tunnel`,
    )
    expect(r.curl).toBeUndefined()
    expect(placing(r)).toEqual([])
  })

  test("a port written with a leading zero is usage, so no pin can hide from its port's count (#3894)", async () => {
    const r = await local([...start, "--server", `0${TUNNEL}`])
    expect(r.code).toBe(2)
    expect(r.err).toContain("--server takes a port, once")
    expect(r.curl).toBeUndefined()
  })

  test("--server 8000 is this machine's own model, pinned as a start with no --server is (#3894)", async () => {
    const r = await local([...start, "--server", "8000"])
    expect(r.code, r.err).toBe(0)
    expect(r.curl).toEqual([`-sS --max-time 5 ${at(8000)}/v1/models`])
    expect(pinOf(r, "t4n7vx-worker")).toBe("claude-code local\n")
  })

  test("--server without --backend local is refused", async () => {
    const r = await local(["worker", "t4n7vx-worker", "b.md", "--server", String(TUNNEL)])
    expect(r.code).toBe(1)
    expect(r.err).toContain("--server picks a local model, so it takes --backend local")
    expect(placing(r)).toEqual([])
  })

  test("the tunnel's cap is 2 and counts only the sessions pinned on its port", async () => {
    const onTunnel = {
      "b2c3d4-worker": `claude-code local ${TUNNEL}`,
      "c3d4f5-worker": `claude-code local ${TUNNEL}`,
    }
    const refused = await local(
      [...start, "--server", String(TUNNEL)],
      roster(Object.keys(onTunnel)),
      pins(onTunnel),
    )
    expect(refused.code).toBe(1)
    expect(refused.err).toContain(
      `2 live local sessions (b2c3d4-worker, c3d4f5-worker), and the local model at ${at(TUNNEL)} serves 2 at once (the peer's limit, since it serves 4 requests at once beside its other checks)`,
    )
    const here = { "d4f5g6-worker": "claude-code local", "f5g6h7-worker": "claude-code local" }
    const passes = await local(
      [...start, "--server", String(TUNNEL)],
      roster(Object.keys(here)),
      pins(here),
    )
    expect(passes.code, passes.err).toBe(0)
    const home = await local(start, roster(Object.keys(onTunnel)), pins(onTunnel))
    expect(home.code, home.err).toBe(0)
  })
})

// PG-3921, PG-4095: while an eval night's exclusive model lease holds the peer, its model is stopped, so a start through the tunnel falls back to this machine's own; and every local start leaves a line in ops/local-starts.jsonl
describe("an eval night's model lease and the local-start log", () => {
  const TUNNEL = PORTS[1] + 10000
  const at = (port: number) => `http://127.0.0.1:${port}`
  const start = ["worker", "t4n7vx-worker", "b.md", "--backend", "local"]
  const hour = 3_600_000
  const until = new Date(Date.now() + hour).toISOString()
  const flag = (over: { machine?: string; until?: string } = {}) =>
    JSON.stringify([
      {
        from: new Date(Date.now() - hour).toISOString(),
        holder: "model-eval:a-model",
        mode: "exclusive",
        reason: "eval night: a model",
        resource: `model:${over.machine ?? "eval-peer"}:8000`,
        until: over.until ?? until,
      },
    ])
  const flagged = (text: string) => (home: string) => {
    modelState()(home)
    mkdirSync(lw(home, "ops"), { recursive: true })
    writeFileSync(lw(home, "ops", "leases.json"), text)
  }
  const starts = (home: string) =>
    readFileSync(lw(home, "ops", "local-starts.jsonl"), "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line))

  test("a tunnel start inside the window falls back to 8000, pinned there, with one line naming the holder and until", async () => {
    const r = await local([...start, "--server", String(TUNNEL)], {}, flagged(flag()))
    expect(r.code, r.err).toBe(0)
    expect(r.curl).toEqual([`-sS --max-time 5 ${at(8000)}/v1/models`])
    expect(command(r)).toContain(`ANTHROPIC_BASE_URL=${at(8000)} `)
    expect(pinOf(r, "t4n7vx-worker")).toBe("claude-code local\n")
    expect(r.err.match(/holds eval-peer's model until/g)?.length).toBe(1)
    expect(r.err).toContain(
      `model-eval:a-model holds eval-peer's model until ${until}, so the tunnel's port ${TUNNEL} falls back to this machine's own model\n`,
    )
  })

  test("a past until, a lease of this machine, or a table that does not read keeps the tunnel", async () => {
    for (const text of [
      flag({ until: new Date(Date.now() - 60_000).toISOString() }),
      flag({ machine: HERE }),
      "{not json",
    ]) {
      const r = await local([...start, "--server", String(TUNNEL)], {}, flagged(text))
      expect(r.code, r.err).toBe(0)
      expect(command(r)).toContain(`ANTHROPIC_BASE_URL=${at(TUNNEL)} `)
      expect(r.err).not.toContain("falls back")
    }
  })

  test("a file that does not read warns once", async () => {
    const r = await local([...start, "--server", String(TUNNEL)], {}, flagged("{not json"))
    expect(
      r.err.match(/leases: .*leases\.json does not read, so it counts as no lease/g)?.length,
    ).toBe(1)
  })

  test("a resume pinned on the tunnel falls back to 8000 inside the window and keeps its pin for after the night", async () => {
    const r = await local(["resume", "t4n7vx-worker", root, ID], {}, flagged(flag()), {
      backend: `claude-code local ${TUNNEL}`,
      name: "t4n7vx-worker",
    })
    expect(r.code, r.err).toBe(0)
    expect(r.curl).toEqual([`-sS --max-time 5 ${at(8000)}/v1/models`])
    expect(command(r)).toContain(`ANTHROPIC_BASE_URL=${at(8000)} `)
    expect(pinOf(r, "t4n7vx-worker")).toBe(`claude-code local ${TUNNEL}\n`)
    expect(r.err.match(/holds eval-peer's model until/g)?.length).toBe(1)
  })

  test("a healed resume, no pin and --server on the tunnel, falls back to 8000 inside the window and pins the tunnel for after the night", async () => {
    const r = await local(
      ["resume", "t4n7vx-worker", root, ID, "--backend", "local", "--server", String(TUNNEL)],
      {},
      flagged(flag()),
    )
    expect(r.code, r.err).toBe(0)
    expect(command(r)).toContain(`ANTHROPIC_BASE_URL=${at(8000)} `)
    expect(pinOf(r, "t4n7vx-worker")).toBe(`claude-code local ${TUNNEL}\n`)
  })

  test("8000's cap counts the live sessions pinned on the tunnel while the window holds the peer, and only then", async () => {
    const onTunnel = ["b2c3d4-worker", "c3d4f5-worker"]
    const env = {
      FAKE_CPU_IDLE: "80",
      ROSTER_JSON: JSON.stringify({
        agents: onTunnel.map((name) => ({ name, role: "worker", status: "working", task: "t" })),
      }),
    }
    const setup = (text: string) => (home: string) => {
      modelState(sized(2))(home)
      mkdirSync(lw(home, "ops"), { recursive: true })
      writeFileSync(lw(home, "ops", "leases.json"), text)
      mkdirSync(lw(home, "backends"), { recursive: true })
      for (const name of onTunnel)
        writeFileSync(lw(home, "backends", name), `claude-code local ${TUNNEL}\n`)
    }
    const night = await local(start, env, setup(flag()))
    expect(night.code).toBe(1)
    expect(night.err).toContain(
      "2 live local sessions (b2c3d4-worker, c3d4f5-worker), and the local model here serves 2 at once",
    )
    const day = await local(
      start,
      env,
      setup(flag({ until: new Date(Date.now() - 60_000).toISOString() })),
    )
    expect(day.code, day.err).toBe(0)
  })

  // PG-4095: a session through the tunnel holds a shared model lease on the peer's server for its life, which an eval night's exclusive one refuses
  test("a tunnel start takes a shared model lease named by the session, and a start on 8000 takes none", async () => {
    const r = await local([...start, "--server", String(TUNNEL)])
    expect(r.code, r.err).toBe(0)
    const rows = JSON.parse(readFileSync(lw(r.home, "ops", "leases.json"), "utf8"))
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ holder: "t4n7vx-worker", mode: "shared" })
    expect(rows[0].resource).toMatch(new RegExp(`^model:.+:${TUNNEL - 10000}$`))
    const here = await local(start)
    expect(here.code, here.err).toBe(0)
    expect(() => readFileSync(lw(here.home, "ops", "leases.json"), "utf8")).toThrow()
  })

  test("a local start appends one line with its time, name and port; a Claude start appends none", async () => {
    const r = await local([...start, "--server", String(TUNNEL)])
    expect(r.code, r.err).toBe(0)
    const lines = starts(r.home)
    expect(lines).toHaveLength(1)
    expect(lines[0]).toEqual({
      at: expect.stringMatching(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/),
      name: "t4n7vx-worker",
      port: TUNNEL,
    })
    const claude = await local(["worker", "t4n7vx-worker", "b.md"])
    expect(claude.code, claude.err).toBe(0)
    expect(() => starts(claude.home)).toThrow()
  })
})
