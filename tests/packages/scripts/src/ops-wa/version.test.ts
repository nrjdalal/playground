import { describe, expect, test } from "bun:test"

import { BUNDLED, KEEP_MS, waVersion } from "../../../../../packages/scripts/src/ops-wa/version"

type WAVersion = [number, number, number]
const LIVE: WAVersion = [2, 3000, 1056633114]
const START = Date.parse("2026-12-01T04:00:00Z")

type Answer = { error?: unknown; isLatest: boolean; version: WAVersion }

// waVersion over a fake fetch and a fake clock, counting the fetches and keeping each log line
const harness = (answer: () => Promise<Answer>) => {
  const logs: string[] = []
  const signals: unknown[] = []
  let clock = START
  const version = waVersion({
    fetchLive: (options) => {
      signals.push(options?.signal)
      return answer()
    },
    log: (line) => logs.push(line),
    now: () => clock,
  })
  return { logs, signals, tick: (ms: number) => (clock += ms), version }
}

describe("waVersion", () => {
  test("connects with the live revision web.whatsapp.com answers, asked with a timeout", async () => {
    const h = harness(async () => ({ isLatest: true, version: LIVE }))
    expect(await h.version()).toEqual(LIVE)
    expect(h.signals[0]).toBeInstanceOf(AbortSignal)
    expect(h.logs).toEqual([])
  })

  test("keeps a live revision for KEEP_MS, then asks again", async () => {
    let fetches = 0
    const h = harness(async () => ({
      isLatest: true,
      version: [2, 3000, 1_056_000_000 + ++fetches],
    }))
    const first = await h.version()
    h.tick(KEEP_MS - 1)
    expect(await h.version()).toEqual(first)
    expect(fetches).toBe(1)
    h.tick(1)
    expect(await h.version()).toEqual([2, 3000, 1_056_000_002])
    expect(fetches).toBe(2)
  })

  test("a fetch that throws falls back to the bundled version with one log line, and never throws", async () => {
    const h = harness(() => Promise.reject(new Error("getaddrinfo ENOTFOUND")))
    expect(await h.version()).toEqual(BUNDLED)
    expect(h.logs).toHaveLength(1)
    expect(h.logs[0]).toContain("ENOTFOUND")
    expect(h.logs[0]).toContain(BUNDLED.join("."))
    expect(h.logs[0]).toContain("may have refused")
  })

  test("an answer with no live revision falls back to the bundled version", async () => {
    const h = harness(async () => ({
      error: { message: "Could not find client revision in the fetched content" },
      isLatest: false,
      version: BUNDLED,
    }))
    expect(await h.version()).toEqual(BUNDLED)
    expect(h.logs).toHaveLength(1)
    expect(h.logs[0]).toContain("Could not find client revision")
  })

  test("a malformed revision falls back to the bundled version", async () => {
    const h = harness(async () => ({ isLatest: true, version: [2, 3000, Number.NaN] }))
    expect(await h.version()).toEqual(BUNDLED)
    expect(h.logs).toHaveLength(1)
  })

  test("a fallback is not kept, so the next connect asks again", async () => {
    let fetches = 0
    const h = harness(async () =>
      ++fetches === 1 ? Promise.reject(new Error("timeout")) : { isLatest: true, version: LIVE },
    )
    expect(await h.version()).toEqual(BUNDLED)
    expect(await h.version()).toEqual(LIVE)
    expect(fetches).toBe(2)
  })
})
