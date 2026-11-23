import { afterAll, describe, expect, test } from "bun:test"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { FREEZE_LAPSE_MS } from "../../../../../packages/scripts/src/pr-merge/held"
import type { Run, RunResult } from "../../../../../packages/scripts/src/pr-merge/merge"
import {
  freeze,
  type Marker,
  markShipNowSeen,
  readShipNowSeen,
  shipHold,
  unfreeze,
} from "../../../../../packages/scripts/src/pr-merge/ship-marker"
import "./scratch-config"

const REPO = "acme/factory"
const NOW = Date.parse("2026-11-23T12:00:00.000Z")
const HERE = "this-box"
const THERE = "that-box"
const VARIABLE = `repos/${REPO}/actions/variables/SHIP_MARKER`

const scratch = mkdtempSync(join(tmpdir(), "ship-marker-"))
afterAll(() => rmSync(scratch, { force: true, recursive: true }))
const heldFile = () => join(mkdtempSync(join(scratch, "held-")), "held-prs.json")

const ok = (stdout: string): RunResult => ({ code: 0, stderr: "", stdout })
const NONE: RunResult = { code: 1, stderr: "gh: Not Found (HTTP 404)", stdout: "" }
const marker = (machine: string, since = NOW - 60_000, version = "v0.0.170"): Marker => ({
  machine,
  since: new Date(since).toISOString(),
  version,
})

// A gh that answers the marker's read with `read` and each write with `write`, recording every call.
const world = (read: Marker | RunResult | null, write: RunResult = ok("")) => {
  const calls: string[][] = []
  const run: Run = async (args) => {
    calls.push(args)
    if (args[0] === "api" && args[1] === "-X") return write
    if (args.join(" ") === `api ${VARIABLE} --jq .value`)
      return read === null ? NONE : "code" in read ? read : ok(`${JSON.stringify(read)}\n`)
    return { code: 1, stderr: `unexpected gh ${args.join(" ")}`, stdout: "" }
  }
  const writes = () => calls.filter((args) => args[1] === "-X")
  return { calls, run, writes }
}

const starLine = (path: string): unknown => {
  try {
    return JSON.parse(readFileSync(path, "utf8")).held["*"]
  } catch {
    return undefined
  }
}

describe("ship:freeze <version> and the ship marker (#2765)", () => {
  test("an install factory.shipper does not name refuses, naming the shipping install, and writes nothing", async () => {
    const w = world(null)
    const path = heldFile()
    const outcome = await freeze(w.run, REPO, "v0.0.170", {
      machine: HERE,
      now: NOW,
      path,
      shipper: THERE,
    })
    expect(outcome).toEqual({ refusal: expect.stringContaining(`${THERE} ships`) })
    expect(w.calls).toEqual([])
    expect(starLine(path)).toBeUndefined()
  })

  test("the named install sets the marker naming this machine and the version, then the local freeze", async () => {
    const w = world(null)
    const path = heldFile()
    const outcome = await freeze(w.run, REPO, "v0.0.170", {
      machine: HERE,
      now: NOW,
      path,
      shipper: HERE,
    })
    expect(outcome).toEqual({
      kept: false,
      line: "v0.0.170 ships: canary is frozen until its tag lands",
    })
    const value = JSON.stringify(marker(HERE, NOW))
    expect(w.writes()).toEqual([
      [
        "api",
        "-X",
        "POST",
        `repos/${REPO}/actions/variables`,
        "-f",
        "name=SHIP_MARKER",
        "-f",
        `value=${value}`,
      ],
    ])
    expect(starLine(path)).toBe("v0.0.170 ships: canary is frozen until its tag lands")
  })

  test("an empty factory.shipper lets any install freeze, setting the marker as the named one does", async () => {
    const w = world(null)
    const outcome = await freeze(w.run, REPO, "v0.0.170", {
      machine: HERE,
      now: NOW,
      path: heldFile(),
      shipper: "",
    })
    expect(outcome).toMatchObject({ kept: false })
    expect(w.writes()).toHaveLength(1)
  })

  test("another machine's marker refuses, naming that machine and its version, and writes nothing", async () => {
    const w = world(marker(THERE, NOW - 60_000, "v0.0.169"))
    const path = heldFile()
    const outcome = await freeze(w.run, REPO, "v0.0.170", {
      machine: HERE,
      now: NOW,
      path,
      shipper: "",
    })
    expect(outcome).toEqual({ refusal: expect.stringContaining(`${THERE} is shipping v0.0.169`) })
    expect(w.writes()).toEqual([])
    expect(starLine(path)).toBeUndefined()
  })

  test("this machine's own marker, or another's past its lapse, is written over, restarting it", async () => {
    for (const standing of [marker(HERE), marker(THERE, NOW - FREEZE_LAPSE_MS)]) {
      const w = world(standing)
      expect(
        await freeze(w.run, REPO, "v0.0.170", {
          machine: HERE,
          now: NOW,
          path: heldFile(),
          shipper: "",
        }),
      ).toMatchObject({ kept: false })
      expect(w.writes().map((args) => args.slice(0, 4))).toEqual([["api", "-X", "PATCH", VARIABLE]])
    }
  })

  test("a write GitHub refuses (403 or 404) refuses the freeze, naming the admin right, and writes no local line", async () => {
    for (const refused of [
      { code: 1, stderr: "gh: Resource not accessible by integration (HTTP 403)", stdout: "" },
      NONE,
    ]) {
      const w = world(null, refused)
      const path = heldFile()
      const outcome = await freeze(w.run, REPO, "v0.0.170", {
        machine: HERE,
        now: NOW,
        path,
        shipper: "",
      })
      expect(outcome).toEqual({ refusal: expect.stringContaining("admin") })
      expect(starLine(path)).toBeUndefined()
    }
  })

  test("a marker read that fails for any reason but a 404 refuses the freeze, naming why", async () => {
    const w = world({ code: 1, stderr: "gh: Server Error (HTTP 502)", stdout: "" })
    const outcome = await freeze(w.run, REPO, "v0.0.170", {
      machine: HERE,
      now: NOW,
      path: heldFile(),
      shipper: "",
    })
    expect(outcome).toEqual({ refusal: expect.stringContaining("HTTP 502") })
    expect(w.writes()).toEqual([])
  })
})

describe("ship:freeze --end and the ship marker (#2765)", () => {
  test("clears this machine's marker and the local freeze", async () => {
    const w = world(marker(HERE))
    const path = heldFile()
    writeFileSync(
      path,
      JSON.stringify({ held: { "*": "v0.0.170 ships: canary is frozen until its tag lands" } }),
    )
    expect(await unfreeze(w.run, REPO, { machine: HERE, path })).toEqual({
      freeze: "removed",
      marker: "cleared",
    })
    expect(w.writes()).toEqual([["api", "-X", "DELETE", VARIABLE]])
    expect(starLine(path)).toBeUndefined()
  })

  test("leaves another machine's marker, and says there was none to clear when none is set", async () => {
    const there = world(marker(THERE))
    expect(await unfreeze(there.run, REPO, { machine: HERE, path: heldFile() })).toEqual({
      freeze: "none",
      marker: "kept",
    })
    expect(there.writes()).toEqual([])
    const none = world(null)
    expect(await unfreeze(none.run, REPO, { machine: HERE, path: heldFile() })).toEqual({
      freeze: "none",
      marker: "none",
    })
  })
})

describe("shipHold: what the marker holds at pr:merge (#2765)", () => {
  test("another machine's standing marker holds every merge, naming the shipping machine", async () => {
    expect(await shipHold(world(marker(THERE)).run, REPO, NOW)).toContain(
      `${THERE} is shipping v0.0.170`,
    )
    expect(await shipHold(world(marker(HERE)).run, REPO, NOW)).toContain(`${HERE} is shipping`)
  })

  test("no marker, or one past its lapse, holds nothing", async () => {
    expect(await shipHold(world(null).run, REPO, NOW)).toBeNull()
    expect(await shipHold(world(marker(THERE, NOW - FREEZE_LAPSE_MS)).run, REPO, NOW)).toBeNull()
  })

  test("a read that fails for any reason but a 404, or a marker that does not read, holds every merge, naming why", async () => {
    const forbidden = {
      code: 1,
      stderr: "gh: Resource not accessible by integration (HTTP 403)",
      stdout: "",
    }
    expect(await shipHold(world(forbidden).run, REPO, NOW)).toContain("HTTP 403")
    expect(await shipHold(world(ok("not json\n")).run, REPO, NOW)).toContain("does not read")
  })
})

describe("the ship-now seen file (#2765)", () => {
  test("keeps each number once, written whole, and reads a missing file as none seen", async () => {
    const path = join(mkdtempSync(join(scratch, "seen-")), "ship-now-seen.json")
    expect(await readShipNowSeen(path)).toEqual([])
    await markShipNowSeen(path, [12, 7])
    await markShipNowSeen(path, [7, 30])
    expect(await readShipNowSeen(path)).toEqual([7, 12, 30])
  })
})
