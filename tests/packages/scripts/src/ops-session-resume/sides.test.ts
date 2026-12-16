import { afterAll, describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { readSides, sidesPath } from "../../../../../packages/scripts/src/ops-session-resume/sides"

const ops = mkdtempSync(join(tmpdir(), "ops-sides-"))
afterAll(() => rmSync(ops, { force: true, recursive: true }))

const NOW = new Date("2026-12-10T04:00:00Z")
const write = (at: string) => {
  mkdirSync(join(ops, "session-resume"), { recursive: true })
  writeFileSync(
    sidesPath(ops),
    JSON.stringify({ at, dispatcher: "first@example.com", workers: "second@example.com" }),
  )
}

describe("readSides", () => {
  test("a pass's sides under 10 minutes old are read", async () => {
    write("2026-12-10T03:55:00Z")
    expect((await readSides(ops, NOW))?.workers).toBe("second@example.com")
  })

  test("sides 10 minutes old or more, or none, read as none, so a resume line keeps its record's account", async () => {
    write("2026-12-10T03:50:00Z")
    expect(await readSides(ops, NOW)).toBeNull()
    rmSync(sidesPath(ops))
    expect(await readSides(ops, NOW)).toBeNull()
  })
})
