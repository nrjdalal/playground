import { describe, expect, test } from "bun:test"
import { join } from "node:path"

const source = await Bun.file(
  join(import.meta.dir, "../../../../../../web/next/src/components/dashboard/preview-pane.tsx"),
).text()

// the Inbox's Preview tab, its shape as the owner asked for it in the preview
describe("the Preview pane", () => {
  test("the open address comes from startAddress, on every open, since a fold unmounts the pane", () => {
    expect(source).toContain(
      "const next = startAddress(localStorage.getItem(URL_KEY), stacks.data ?? [], config.api.url)",
    )
  })

  test("a page from Previews loads with no script and no referrer, and only a loadable address loads", () => {
    expect(source).toContain(
      '{...(page ? { referrerPolicy: "no-referrer" as const, sandbox: "" } : {})}',
    )
    expect(source).toContain("if (!canLoad(next)) return")
  })
  test("a Start that answers after a re-pick waits only for the worktree it started, never the one picked since", () => {
    expect(source).toContain("picking.current = stopped")
    expect(source).toContain("if (picking.current === path) setWaiting(true)")
  })
})
