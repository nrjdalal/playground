import { expect, test } from "bun:test"

import "../../../../packages/settings/src/pr-board"
import { settingFields } from "../../../../packages/settings/src/settings"

test("prBoard.manual takes owner/name and owner/name#number, and nothing else", () => {
  const { schema } = settingFields().find((f) => f.key === "prBoard.manual")!.field
  expect(schema.safeParse(["acme/app", "acme/app#12"]).success).toBe(true)
  for (const bad of [
    "acme",
    "acme/app#",
    "acme/app#x",
    "acme/app/1",
    "https://github.com/acme/app",
  ])
    expect(schema.safeParse([bad]).success).toBe(false)
})
