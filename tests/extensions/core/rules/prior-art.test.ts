import { describe, expect, test } from "bun:test"
import { join } from "node:path"

import { parseRule } from "../../../../scripts/hooks/rules"

const root = join(import.meta.dir, "../../../..")
const read = (path: string) => Bun.file(join(root, path)).text()
const rule = async () => parseRule("prior-art", await read("extensions/core/rules/prior-art.md"))

describe("the prior art rule holds a new dependency (PG-4844)", () => {
  test("its glance line names a dependency among the things new to us", async () => {
    expect((await rule()).glance).toContain(
      "anything new to us (a feature, a table, an API, a tool, a format, a dependency)",
    )
  })

  test("a new dependency comes after what is there, then two or three are compared in a table", async () => {
    const { text } = await rule()
    expect(text).toContain("one for tests alone counts too")
    expect(text).toContain(
      "first ask whether the runtime, a package the repo already has or a few lines of our own can do it",
    )
    expect(text).toContain(
      "Only then compare two or three in a small table, which stands in for the three parts: packages added, upkeep (last version, how often one comes, open issues), size in what we ship, license, and the patches or workarounds each needs",
    )
    expect(text).toContain("the fewest packages with no patch win")
    expect(text).toContain("a version bump or a package of our own needs none")
  })
})
