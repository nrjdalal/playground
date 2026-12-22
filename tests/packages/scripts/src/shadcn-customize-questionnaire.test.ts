import { describe, expect, test } from "bun:test"
import { join } from "node:path"

import { isolateChoice, QUESTIONNAIRE } from "../../../../packages/scripts/src/shadcn-customize"

const REPO = join(import.meta.dir, "../../../..")
const ours = await Bun.file(join(REPO, QUESTIONNAIRE)).text()
const registry = ours.replace("relative isolate flex", "relative flex")

describe("shadcn-customize's isolated questionnaire choice", () => {
  test("gives the choice a layer of its own, so its z-10 input never paints over a sticky header, and leaves the patched file as it is", () => {
    expect(registry).not.toContain("isolate")
    expect(isolateChoice(registry)).toBe(ours)
    expect(isolateChoice(ours)).toBe(ours)
  })

  test("throws when the choice changes shape", () => {
    expect(() => isolateChoice("export const x = 1")).toThrow("shape changed")
  })
})
