import { describe, expect, test } from "bun:test"

import {
  checkGate,
  type GateReading,
  readSample,
  type Sample,
  throwOutReason,
  waitForGate,
} from "../../../../../packages/scripts/src/model-eval/gate"

const GATE = { load5Max: 1, memSlackPct: 5, recheckMinutes: 15, waitMinutes: 120 }
const RULE = { loadBench: 0.5, loadOver: 2, loadSeconds: 10, throttleMask: "0xE8" }

const idle: GateReading = {
  at: "2026-12-18T18:30:00.000Z",
  ciUnits: [],
  gpuPids: [4242],
  load5: 0.3,
  memAvailableGiB: 60,
  running: 0,
  serverPids: [4200, 4242],
  waiting: 0,
}

describe("checkGate", () => {
  test("an idle box passes", () => {
    expect(checkGate(idle, GATE, 61)).toEqual([])
  })

  test("each busy reading is named", () => {
    const reasons = checkGate(
      {
        ...idle,
        ciUnits: ["ci-3901.service"],
        gpuPids: [4242, 777],
        load5: 1.4,
        running: 1,
        waiting: 2,
      },
      GATE,
      null,
    )
    expect(reasons).toHaveLength(5)
    expect(reasons.join("\n")).toContain("load5 1.4")
    expect(reasons.join("\n")).toContain("ci-3901.service")
    expect(reasons.join("\n")).toContain("777")
  })

  test("free memory more than 5% off the last clean run fails, and no last run passes", () => {
    expect(checkGate({ ...idle, memAvailableGiB: 56 }, GATE, 60)).toHaveLength(1)
    expect(checkGate({ ...idle, memAvailableGiB: 57.5 }, GATE, 60)).toEqual([])
    expect(checkGate({ ...idle, memAvailableGiB: 10 }, GATE, null)).toEqual([])
  })
})

describe("waitForGate", () => {
  const clock = () => {
    let at = Date.parse(idle.at)
    const slept: number[] = []
    return {
      deps: {
        now: () => new Date(at),
        say: () => {},
        sleep: async (ms: number) => {
          slept.push(ms)
          at += ms
        },
      },
      slept,
    }
  }

  test("a pass on the first read waits for nothing", async () => {
    const { deps, slept } = clock()
    const result = await waitForGate(async () => idle, GATE, null, deps)
    expect(result.ok).toBe(true)
    expect(slept).toEqual([])
  })

  test("a fail waits 15 minutes and rechecks, then passes", async () => {
    const { deps, slept } = clock()
    const reads = [{ ...idle, load5: 3 }, { ...idle, load5: 2 }, idle]
    const result = await waitForGate(async () => reads.shift()!, GATE, null, deps)
    expect(result.ok).toBe(true)
    expect(slept).toEqual([15 * 60_000, 15 * 60_000])
  })

  test("a box busy for 2 hours stops with the last reasons", async () => {
    const { deps, slept } = clock()
    const result = await waitForGate(async () => ({ ...idle, load5: 3 }), GATE, null, deps)
    expect(result.ok).toBe(false)
    expect(result.reasons.join("")).toContain("load5 3")
    expect(slept.reduce((a, b) => a + b, 0)).toBe(120 * 60_000)
  })
})

describe("throwOutReason", () => {
  const quiet = (seconds: number, over: Partial<Sample> = {}): Sample[] =>
    Array.from({ length: seconds }, (_, n) => ({
      at: n * 1000,
      gpuClockMHz: 2500,
      gpuTempC: 60,
      load1: 0.6,
      memAvailableGiB: 60,
      running: 1,
      throttle: 0,
      waiting: 0,
      ...over,
    }))
  const clean = { concurrency: 4, failed: 0, postGate: [], samples: quiet(30) }

  test("a clean run stays", () => {
    expect(throwOutReason(clean, RULE)).toBeNull()
  })

  test("a failed request throws the run out", () => {
    expect(throwOutReason({ ...clean, failed: 1 }, RULE)).toContain("failed")
  })

  test("more running than the run's own concurrency is a foreign request", () => {
    const samples = [...quiet(10), ...quiet(1, { running: 5 }), ...quiet(10)]
    expect(throwOutReason({ ...clean, samples }, RULE)).toContain("foreign")
  })

  test("load over L_bench + 2 for 10 s throws out, and for 9 s does not", () => {
    const spike = (seconds: number) => [...quiet(5), ...quiet(seconds, { load1: 2.6 }), ...quiet(5)]
    expect(throwOutReason({ ...clean, samples: spike(10) }, RULE)).toContain("load")
    expect(throwOutReason({ ...clean, samples: spike(9) }, RULE)).toBeNull()
  })

  test("a throttle bit in the mask throws out; a bit outside it does not", () => {
    const thermal = [...quiet(10), ...quiet(1, { throttle: 0x40 })]
    expect(throwOutReason({ ...clean, samples: thermal }, RULE)).toContain("throttle")
    const powerCap = [...quiet(10), ...quiet(1, { throttle: 0x4 })]
    expect(throwOutReason({ ...clean, samples: powerCap }, RULE)).toBeNull()
  })

  test("a failed post-run gate throws out", () => {
    expect(throwOutReason({ ...clean, postGate: ["load5 1.4 is over 1"] }, RULE)).toContain(
      "post-run gate",
    )
  })

  test("with L_bench unset, the load rule is skipped", () => {
    const samples = quiet(20, { load1: 9 })
    expect(throwOutReason({ ...clean, samples }, { ...RULE, loadBench: null })).toBeNull()
  })
})

describe("readSample", () => {
  test("a throttle field that reads [N/A] counts as every bit set, so the run is thrown out", async () => {
    const sample = await readSample({
      metrics: async () => "vllm:num_requests_running 0\nvllm:num_requests_waiting 0\n",
      read: async (path) =>
        path === "/proc/loadavg" ? "0.2 0.3 0.3 1/100 1" : "MemAvailable: 60000000 kB\n",
      run: async () => ({ code: 0, out: "2500, 60, [N/A]\n" }),
    })
    expect(sample.throttle).toBe(0xffff)
  })
})
