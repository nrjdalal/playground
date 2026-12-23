import {
  afterEach,
  beforeEach,
  describe,
  expect,
  type Mock,
  setSystemTime,
  spyOn,
  test,
} from "bun:test"
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import {
  keepBeat,
  machineFor,
  peerEnvPath,
  readModelMetrics,
} from "../../../../../packages/scripts/src/local-model/live"
import { recordServer } from "../../../../../packages/scripts/src/local-model/model"
import {
  modelServers,
  statePath,
  thisMachine,
  writeMachineState,
} from "../../../../../packages/scripts/src/local-model/state"
import * as job from "../../../../../packages/scripts/src/ops-job/job"

describe("the .env that names the peers (PG-2543)", () => {
  test("is the Dashboard's checkout's, where PLAYGROUND_PEERS lives, though the running checkout has none", () => {
    const main = mkdtempSync(join(tmpdir(), "main-"))
    const dashboard = mkdtempSync(join(tmpdir(), "dashboard-"))
    expect(peerEnvPath(main, () => dashboard)).toBe(join(dashboard, ".env"))
  })

  test("falls back to the running checkout's own when no Dashboard checkout is cut, or live.branch does not read", () => {
    const main = mkdtempSync(join(tmpdir(), "main-"))
    expect(peerEnvPath(main, () => null)).toBe(join(main, ".env"))
    expect(
      peerEnvPath(main, () => {
        throw new Error("policy.json does not parse")
      }),
    ).toBe(join(main, ".env"))
  })
})

describe("the machine model use goes to with no --machine (PG-4297)", () => {
  const keeps = (hereModel = "", peerModel = "") => ({ hereModel, peerModel })
  test("a name kept or recorded here is this machine's, and the peer keeps its own", async () => {
    const data = mkdtempSync(join(tmpdir(), "local-model-live-"))
    await recordServer("qwen36", 8001, 2, { data, machine: thisMachine(), now: () => new Date() })
    expect(await machineFor(data, "qwen36", keeps())).toBe(thisMachine())
    expect(await machineFor(data, "qwen36", keeps("", "qwen36"))).toBe("")
    expect(await machineFor(data, "k-model", keeps("k-model"))).toBe(thisMachine())
    expect(await machineFor(data, "k-model", keeps())).toBe("")
    // a restart that worked fills the recorded row's container in, and the name stays this machine's
    const row = (await modelServers(data, thisMachine())).qwen36!
    await writeMachineState(data, thisMachine(), {
      servers: { qwen36: { ...row, container: "local-vllm-qwen36" } },
    })
    expect(await machineFor(data, "qwen36", keeps())).toBe(thisMachine())
    expect(await machineFor(data, "qwen36", keeps("qwen36", "qwen36"))).toBe(thisMachine())
    // a swap or the idle stop drops the row with the container, and the name is the peer's again
    await writeMachineState(data, thisMachine(), { servers: {} })
    expect(await machineFor(data, "qwen36", keeps())).toBe("")
  })
})

describe("this machine's /metrics, read with no url", () => {
  const kept = process.env.PLAYGROUND_DATA_DIR
  afterEach(() => {
    if (kept === undefined) delete process.env.PLAYGROUND_DATA_DIR
    else process.env.PLAYGROUND_DATA_DIR = kept
  })

  // fetch is a stub, so no row reaches a real server
  test.each([
    ["the state names 8001", { k: { port: 8001 } }, ["http://127.0.0.1:8001/metrics"], "up"],
    ["there is no state file", null, ["http://127.0.0.1:8000/metrics"], "up"],
    ["the state does not read", "{", [], null],
  ])("when %s", async (_, servers, urls, text) => {
    const data = mkdtempSync(join(tmpdir(), "live-metrics-"))
    process.env.PLAYGROUND_DATA_DIR = data
    if (servers) {
      mkdirSync(join(data, "models"))
      writeFileSync(
        statePath(data),
        typeof servers === "string"
          ? servers
          : JSON.stringify({ machines: { [thisMachine()]: { servers } } }),
      )
    }
    const asked: string[] = []
    const fetched = spyOn(globalThis, "fetch").mockImplementation((async (
      url: RequestInfo | URL,
    ) => {
      asked.push(String(url))
      return new Response("up")
    }) as typeof fetch)
    try {
      expect(await readModelMetrics()).toBe(text)
      expect(asked).toEqual(urls)
    } finally {
      fetched.mockRestore()
    }
  })
})

// the beat's commands are answered by a stub, so no row reaches a real container or server; hereModel is unset, as on a machine whose engine was started by hand
describe("PG-3784 the keep beat reports this machine's engine when it is down", () => {
  const start = Date.parse("2026-11-23T02:15:00.000Z")
  let asked: string[] = []
  let box = { containers: [] as string[] | null, health: "" }
  let data = ""
  let ran: Mock<typeof job.run>
  beforeEach(() => {
    asked = []
    data = mkdtempSync(join(tmpdir(), "keep-beat-"))
    ran = spyOn(job, "run").mockImplementation(async (argv) => {
      const command = argv.at(-1)!
      asked.push(command)
      if (command.startsWith("docker ps -a --filter name=local-vllm "))
        return box.containers
          ? { code: 0, out: `${box.containers.join("\n")}\n` }
          : { code: 1, out: "Cannot connect to the Docker daemon" }
      if (command.startsWith("docker inspect "))
        return {
          code: 0,
          out: box
            .containers!.filter((each) => command.split(" ").includes(each))
            .map((each) => `/${each} exited with code 255\n`)
            .join(""),
        }
      if (command.endsWith("/health")) return { code: 0, out: box.health }
      throw new Error(`unexpected command: ${command}`)
    })
  })
  afterEach(() => {
    ran.mockRestore()
    setSystemTime()
  })

  // null containers is a docker that does not answer
  const machine = (containers: string[] | null, health: string) => {
    box = { containers, health }
  }
  const beat = (minutes: number) => {
    setSystemTime(new Date(start + minutes * 60_000))
    return Array.fromAsync(keepBeat(data))
  }
  const down = (container: string, port = 8000) =>
    `the local model on ${thisMachine()} does not answer at http://127.0.0.1:${port}: ${container} exited with code 255`
  const back = `the local model on ${thisMachine()} answers again at http://127.0.0.1:8000`

  test.each(["local-vllm", "local-vllm-k-model"])(
    "%s: one line on the second beat, again 6 hours after it, and one when it is back",
    async (container) => {
      machine(["trial-vllm", container], "000")
      expect(await beat(0)).toEqual([])
      expect(await beat(5)).toEqual([down(container)])
      expect(await beat(10)).toEqual([])
      expect(await beat(364)).toEqual([])
      expect(await beat(365)).toEqual([down(container)])
      machine([container], "200")
      expect(await beat(370)).toEqual([back])
      expect(await beat(375)).toEqual([])
      machine([container], "000")
      expect(await beat(380)).toEqual([])
      expect(await beat(385)).toEqual([down(container)])
    },
  )

  test("one missed beat says nothing, and neither does the answer after it", async () => {
    machine(["local-vllm"], "000")
    expect(await beat(0)).toEqual([])
    machine(["local-vllm"], "200")
    expect(await beat(5)).toEqual([])
    machine(["local-vllm"], "000")
    expect(await beat(10)).toEqual([])
  })

  test("a machine with no such container stays quiet and is asked nothing", async () => {
    machine(["trial-vllm", "my-local-vllm"], "000")
    for (const minutes of [0, 5, 10]) expect(await beat(minutes)).toEqual([])
    expect(asked.some((command) => command.endsWith("/health"))).toBe(false)
    expect(await Bun.file(statePath(data)).exists()).toBe(false)
  })

  test("a down engine whose container is then removed goes quiet, with no line that it is back", async () => {
    machine(["local-vllm"], "000")
    await beat(0)
    expect(await beat(5)).toEqual([down("local-vllm")])
    machine([], "000")
    expect(await beat(10)).toEqual([])
    expect(await beat(365)).toEqual([])
  })

  test("a docker that does not answer for a beat changes nothing ops was told", async () => {
    machine(["local-vllm"], "000")
    await beat(0)
    expect(await beat(5)).toEqual([down("local-vllm")])
    machine(null, "000")
    expect(await beat(10)).toEqual([])
    machine(["local-vllm"], "000")
    for (const minutes of [15, 20]) expect(await beat(minutes)).toEqual([])
    machine(null, "000")
    expect(await beat(25)).toEqual([])
    machine(["local-vllm"], "200")
    expect(await beat(30)).toEqual([back])
  })

  test("the address is the one this machine's state names, and a server still loading is not down", async () => {
    mkdirSync(join(data, "models"))
    setSystemTime(new Date(start))
    const server = {
      busyAt: "",
      container: "",
      maxSessions: 6,
      port: 8001,
      share: 0,
      startedAt: new Date().toISOString(),
    }
    writeFileSync(
      statePath(data),
      JSON.stringify({ machines: { [thisMachine()]: { servers: { k: server } } } }),
    )
    machine(["local-vllm"], "000")
    for (const minutes of [0, 5, 10, 15]) expect(await beat(minutes)).toEqual([])
    expect(await beat(20)).toEqual([down("local-vllm", 8001)])
  })

  test("a line is out before the peer's part fails", async () => {
    mkdirSync(join(data, "extensions"))
    writeFileSync(
      join(data, "extensions", "policy.json"),
      JSON.stringify({
        values: { "localModels.machine": "no-such-peer", "localModels.peerModel": "m" },
      }),
    )
    machine(["local-vllm"], "000")
    const lines: string[] = []
    const run = async (minutes: number) => {
      setSystemTime(new Date(start + minutes * 60_000))
      for await (const line of keepBeat(data)) lines.push(line)
    }
    await expect(run(0)).rejects.toThrow()
    await expect(run(5)).rejects.toThrow()
    expect(lines).toEqual([down("local-vllm")])
  })
})
