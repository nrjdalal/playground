import { describe, expect, spyOn, test } from "bun:test"
import { join } from "node:path"

import { Phone } from "../../../../../../../../../../web/next/src/app/(protected)/dashboard/apps/whatsapp/components/phone"

// React resolves from the web app's own packages, which this directory cannot see; the calls the test makes are typed here rather than through a path into node_modules.
const web = join(import.meta.dir, "../../../../../../../../../../web/next")
const { createElement } = (await import(Bun.resolveSync("react", web))) as {
  createElement: (type: unknown, props?: unknown) => unknown
}
const { renderToStaticMarkup } = (await import(Bun.resolveSync("react-dom/server", web))) as {
  renderToStaticMarkup: (node: unknown) => string
}
const { MessageScroller } = (await import(
  Bun.resolveSync("@shadcn/react/message-scroller", web)
)) as { MessageScroller: { Viewport: (props: Viewport) => unknown } }

type Act = { deltaY?: number; key?: string; shiftKey?: boolean }
type Viewport = Record<
  "onKeyDown" | "onTouchEnd" | "onWheel",
  (act: Act & { currentTarget: unknown }) => void
>

// The stock scroller follows a new message again only once its viewport hears a scroll, so each act is judged by whether it fires one.
describe("an act on the chat's viewport", () => {
  const drawn = spyOn(MessageScroller, "Viewport")
  renderToStaticMarkup(
    createElement(Phone, { bubbles: [], footer: null, pinned: null, status: "Live, read-only" }),
  )
  const viewport = drawn.mock.calls[0]![0]
  drawn.mockRestore()

  function scrolls(on: keyof Viewport, act: Act, fromEnd = 0, above = 1000) {
    const fired: string[] = []
    viewport[on]({
      shiftKey: false,
      ...act,
      currentTarget: {
        clientHeight: 500,
        dispatchEvent: (event: Event) => fired.push(event.type),
        scrollHeight: 500 + above,
        scrollTop: above - fromEnd,
      },
    })
    return fired
  }

  test.each([
    ["a wheel down", "onWheel", { deltaY: 1 }],
    ["a wheel sideways", "onWheel", { deltaY: 0 }],
    ["ArrowDown", "onKeyDown", { key: "ArrowDown" }],
    ["End", "onKeyDown", { key: "End" }],
    ["PageDown", "onKeyDown", { key: "PageDown" }],
    ["PageDown with Shift", "onKeyDown", { key: "PageDown", shiftKey: true }],
    ["End with Shift", "onKeyDown", { key: "End", shiftKey: true }],
    ["Home with Shift", "onKeyDown", { key: "Home", shiftKey: true }],
    ["Space", "onKeyDown", { key: " " }],
    ["a touch that ends", "onTouchEnd", {}],
  ] as const)("%s goes on following at the end, and up to 8px from it", (_, on, act) => {
    expect(scrolls(on, act)).toEqual(["scroll"])
    expect(scrolls(on, act, 8)).toEqual(["scroll"])
    expect(scrolls(on, act, 9)).toEqual([])
  })

  test.each([
    ["a wheel up", "onWheel", { deltaY: -1 }],
    ["ArrowUp", "onKeyDown", { key: "ArrowUp" }],
    ["Home", "onKeyDown", { key: "Home" }],
    ["PageUp", "onKeyDown", { key: "PageUp" }],
    ["Space with Shift", "onKeyDown", { key: " ", shiftKey: true }],
  ] as const)("%s leaves the end, but not in a chat too short to scroll", (_, on, act) => {
    expect(scrolls(on, act)).toEqual([])
    expect(scrolls(on, act, 0, 0)).toEqual(["scroll"])
  })
})
