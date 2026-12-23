import { describe, expect, test } from "bun:test"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { machineFor, peerEnvPath } from "../../../../../packages/scripts/src/local-model/live"
import { recordServer } from "../../../../../packages/scripts/src/local-model/model"
import {
  modelServers,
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
