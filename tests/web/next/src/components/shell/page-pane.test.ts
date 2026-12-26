import { describe, expect, test } from "bun:test"

import { PAGE_PANE } from "../../../../../../web/next/src/components/shell/page-pane"

// The page box that both shells draw a channel in.
describe("the page box the dashboard and the members' /yard pages share", () => {
  test("scrolls on its own inside a column, so a channel's header and composer stay in view", () => {
    expect(PAGE_PANE.split(" ").sort()).toEqual(
      ["flex", "flex-col", "min-h-0", "overflow-y-auto"].sort(),
    )
  })
})
