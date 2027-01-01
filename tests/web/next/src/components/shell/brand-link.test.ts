import { describe, expect, test } from "bun:test"
import { join } from "node:path"

const read = (path: string) =>
  Bun.file(join(import.meta.dir, "../../../../../../web/next/src", path)).text()

// a click on the Playground logo switches to Vibeground, the Preview tab
describe("the sidebar's brand", () => {
  test("the aside turns to the Inbox, again after a move resets its tab, and the Inbox shows the Preview tab, now or once it mounts", async () => {
    const aside = await read("components/dashboard/dashboard-aside.tsx")
    expect(aside).toContain("window.addEventListener(OPEN_PREVIEW, open)")
    expect(aside).toMatch(/if \(!takeMove\(at\)\) return\s+setTab\("inbox"\)/)
    expect(aside).toMatch(/const at = `\$\{pathname\}\$\{search \? `\?\$\{search\}` : ""\}`/)
    expect(aside).toMatch(/setSide\("inbox"\)\s+\}, \[at\]\)/)
    const inbox = await read("components/dashboard/inbox.tsx")
    expect(inbox).toContain('if (takePreview()) setTab("preview")')
  })
})
