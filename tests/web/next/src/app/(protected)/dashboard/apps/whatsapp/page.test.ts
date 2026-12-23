import { describe, expect, spyOn, test } from "bun:test"
import { join } from "node:path"

import { Sandbox } from "../../../../../../../../../web/next/src/app/(protected)/dashboard/apps/whatsapp/components/sandbox"
import Page from "../../../../../../../../../web/next/src/app/(protected)/dashboard/apps/whatsapp/page"
import { DashboardContext } from "../../../../../../../../../web/next/src/components/dashboard/dashboard"
import { makeQueryClient } from "../../../../../../../../../web/next/src/lib/query"
import { WHATSAPP_QUERY_KEY } from "../../../../../../../../../web/next/src/lib/whatsapp-chat"
import { SANDBOX_QUERY_KEY } from "../../../../../../../../../web/next/src/lib/whatsapp-sandbox"

// React resolves from the web app's own packages, which this directory cannot see; the calls the test makes are typed here rather than through a path into node_modules.
const web = join(import.meta.dir, "../../../../../../../../../web/next")
const { createElement } = (await import(Bun.resolveSync("react", web))) as {
  createElement: (type: unknown, props?: unknown, ...children: unknown[]) => unknown
}
const { renderToStaticMarkup } = (await import(Bun.resolveSync("react-dom/server", web))) as {
  renderToStaticMarkup: (node: unknown) => string
}
const { QueryClientProvider } = (await import(Bun.resolveSync("@tanstack/react-query", web))) as {
  QueryClientProvider: unknown
}
const { MessageScroller } = (await import(
  Bun.resolveSync("@shadcn/react/message-scroller", web)
)) as { MessageScroller: { Viewport: (props: Viewport) => unknown } }

type Act = { deltaY?: number; key?: string; shiftKey?: boolean }
type Viewport = Record<
  "onKeyDown" | "onTouchEnd" | "onWheel",
  (act: Act & { currentTarget: unknown }) => void
>

const lines = [
  { at: "2026-01-01T09:00:00.000Z", from: "playground", id: "a", kind: "text", text: "first" },
  { at: "2026-01-01T09:30:00.000Z", from: "owner", id: "b", kind: "text", text: "newest" },
]

function draw(view: unknown, key: readonly unknown[] | null) {
  const client = makeQueryClient() as unknown as {
    setQueryData: (key: readonly unknown[], data: unknown) => void
  }
  if (key) client.setQueryData(key, { lines })
  return renderToStaticMarkup(
    createElement(
      QueryClientProvider,
      { client },
      createElement(DashboardContext, { value: { allowed: true } }, createElement(view)),
    ),
  )
}

// How many elements of the page a selector matches.
function count(html: string, selector: string) {
  let found = 0
  new HTMLRewriter().on(selector, { element: () => void (found += 1) }).transform(html)
  return found
}

const FRAME = "[data-slot=phone-frame]"
const SCROLLS = "[class*=overflow-y-auto]"

describe.each([
  ["Live", Page, WHATSAPP_QUERY_KEY, 0],
  ["Sandbox", Sandbox, SANDBOX_QUERY_KEY, 1],
] as const)("the WhatsApp page's %s chat", (_, view, key, forms) => {
  const html = draw(view, key)

  test("sits in one phone, whose body, side edge and island a screen reader skips", () => {
    expect(count(html, FRAME)).toBe(1)
    expect(count(html, `${FRAME} [aria-hidden=true][data-part]`)).toBe(3)
  })

  test("is the one element that scrolls, with the bars around it outside", () => {
    expect(count(html, SCROLLS)).toBe(1)
    expect(count(html, `${FRAME} ${SCROLLS} [role=log]`)).toBe(1)
    expect(count(html, `${FRAME} [data-bar=name]`)).toBe(1)
    expect(count(html, `${FRAME} [data-bar=footer]`)).toBe(1)
    expect(count(html, `${FRAME} [data-bar=footer] form`)).toBe(forms)
    expect(count(html, `${SCROLLS} [data-bar]`)).toBe(0)
  })

  test("takes the keyboard's focus under its own name", () => {
    expect(count(html, `${SCROLLS}[tabindex="0"][aria-label="WhatsApp chat"]`)).toBe(1)
  })
})

describe("the phone while its chat is not there", () => {
  test.each([
    ["Live", Page],
    ["Sandbox", Sandbox],
  ] as const)("holds %s's spinner, so nothing moves when the chat comes", (_, view) => {
    expect(count(draw(view, null), `${FRAME} [aria-busy=true]`)).toBe(1)
  })
})

// The stock scroller follows a new message again only once its viewport hears a scroll, so each act is judged by whether it fires one.
describe("an act on the chat's viewport", () => {
  const drawn = spyOn(MessageScroller, "Viewport")
  draw(Page, WHATSAPP_QUERY_KEY)
  const viewport = drawn.mock.calls[0]![0]
  drawn.mockRestore()

  function scrolls(on: keyof Viewport, act: Act, fromEnd = 0) {
    const fired: string[] = []
    viewport[on]({
      shiftKey: false,
      ...act,
      currentTarget: {
        clientHeight: 500,
        dispatchEvent: (event: Event) => fired.push(event.type),
        scrollHeight: 1500,
        scrollTop: 1000 - fromEnd,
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
  ] as const)("%s at the end fires nothing", (_, on, act) => {
    expect(scrolls(on, act)).toEqual([])
  })
})
