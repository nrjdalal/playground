import { describe, expect, test } from "bun:test"
import { join } from "node:path"

import {
  CODE_BLOCK,
  isolateChoice,
  isolateCodeBlock,
  QUESTIONNAIRE,
} from "../../../../packages/scripts/src/shadcn-customize"

const REPO = join(import.meta.dir, "../../../..")
const read = (file: string) => Bun.file(join(REPO, file)).text()

describe("shadcn-customize's isolated overlays", () => {
  test("gives a choice a layer of its own, so its z-10 input never paints over a sticky header, and leaves the patched file as it is", async () => {
    const ours = await read(QUESTIONNAIRE)
    const registry = ours.replace("relative isolate flex", "relative flex")
    expect(registry).not.toContain("isolate")
    expect(isolateChoice(registry)).toBe(ours)
    expect(isolateChoice(ours)).toBe(ours)
  })

  test("gives a code block a layer of its own, so its z-10 Copy button never paints over a sticky header, and leaves the patched file as it is", async () => {
    const ours = await read(CODE_BLOCK)
    const registry = ours.replace("relative isolate flex", "relative flex")
    expect(registry).not.toContain("isolate")
    expect(isolateCodeBlock(registry)).toBe(ours)
    expect(isolateCodeBlock(ours)).toBe(ours)
  })

  test("throws when a box changes shape", () => {
    expect(() => isolateChoice("export const x = 1")).toThrow("shape changed")
    expect(() => isolateCodeBlock("export const x = 1")).toThrow("shape changed")
  })
})
