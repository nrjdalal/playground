import { describe, expect, test } from "bun:test"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { previewCardRefusal } from "../../../../../../api/hono/src/lib/dashboard/preview-card"
import { publicDraftRefusal } from "../../../../../../api/hono/src/lib/dashboard/public-draft"

const CARD = {
  from: "dispatcher",
  preview: { options: [{ label: "Merge #12 as shown" }], text: "The new page.", type: "ask" },
  title: "Merge the new page?",
}
const DRAFT = { kind: "draft", preview: { noLink: "the owner posts it", text: "Shipping today." } }
const crashes = [
  ['throw new Error("the settings do not parse")', "error: the settings do not parse"],
  ['throw new TypeError("x is not a function")', "TypeError: x is not a function"],
  ['await Bun.file("/nope/x").text()', "ENOENT: no such file or directory, open '/nope/x'"],
  ['import "./gone"', "error: Cannot find module './gone' from "],
  ['console.error("a note"); throw new Error("error: twice")', "error: error: twice"],
] as const

describe("a check that crashes", () => {
  test.each(crashes)("%s refuses with its own cause, never bun's version", async (code, cause) => {
    const root = mkdtempSync(join(tmpdir(), "crash-"))
    await Bun.write(join(root, "scripts", "hooks", "public-draft.ts"), code)
    await Bun.write(join(root, "packages/scripts/src/pr-merge/card-ready.ts"), code)
    for (const said of [
      await publicDraftRefusal(DRAFT, { root }),
      await previewCardRefusal(CARD, { root }),
    ]) {
      expect(said).toContain(`check failed (exit 1: ${cause}`)
      expect(said).not.toContain("Bun v")
    }
  })
})
