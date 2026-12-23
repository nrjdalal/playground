import { afterEach, describe, expect, spyOn, test } from "bun:test"
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import {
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
