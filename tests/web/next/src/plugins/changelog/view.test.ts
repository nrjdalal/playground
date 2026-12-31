import { describe, expect, test } from "bun:test"

import { SHELF_ROW, STICKY_HEADER } from "../../../../../../web/next/src/components/shelf"

describe("each changelog version an accordion row", () => {
  test("a stuck header sticks up over its pane's top padding, so no row shows above it in the aside", () => {
    expect(STICKY_HEADER.split(" ")).toContain("top-[calc(var(--pane-top,0px)*-1)]")
  })

  test("a row never runs past its column, so a long one truncates rather than clipping at 1280 and 1440", () => {
    expect(SHELF_ROW.split(" ")).toContain("min-w-0")
  })
})
