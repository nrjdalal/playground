import { expect, test } from "bun:test"
import { join } from "node:path"

const source = await Bun.file(
  join(import.meta.dir, "../../../../../../web/next/src/components/common/confirm-dialog.tsx"),
).text()

// The dialog draws in a portal, which a static render skips, so the wiring is read from the source
test("the dialog keeps its last open words while it closes, since a caller clears what it named", () => {
  expect(source).toContain("if (open) shown.current = { action, description, title, variant }")
  expect(source).toContain("const words = shown.current")
  const drawn = source.slice(source.indexOf("return ("))
  for (const word of ["action", "description", "title", "variant"]) {
    expect(drawn).toContain(`{words.${word}}`)
    expect(drawn).not.toContain(`{${word}}`)
  }
})
