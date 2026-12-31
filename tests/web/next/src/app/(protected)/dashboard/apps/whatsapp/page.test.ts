import { describe, expect, test } from "bun:test"
import { join } from "node:path"

import { Sandbox } from "../../../../../../../../../web/next/src/app/(protected)/dashboard/apps/whatsapp/components/sandbox"
import Page from "../../../../../../../../../web/next/src/app/(protected)/dashboard/apps/whatsapp/page"
import { AppPane } from "../../../../../../../../../web/next/src/components/apps/app-pane"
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
const lines = [
  { at: "2026-01-01T09:00:00.000Z", from: "playground", id: "a", kind: "text", text: "first" },
  { at: "2026-01-01T09:30:00.000Z", from: "owner", id: "b", kind: "text", text: "newest" },
  { at: "2026-01-01T09:31:00.000Z", from: "owner", id: "c", kind: "pin", of: "a", on: true },
]

function draw(view: unknown, key: readonly unknown[] | null, held: unknown[] = lines) {
  const client = makeQueryClient() as unknown as {
    setQueryData: (key: readonly unknown[], data: unknown) => void
  }
  if (key) client.setQueryData(key, { lines: held })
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
    expect(count(html, `${FRAME} [data-bar=pinned]`)).toBe(1)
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

// The phone sizes itself by a container named whatsapp and a column as tall as its place, so a place that draws the view without them shows a dot.
test.each([
  ["the app's own page", Page],
  ["the pane beside a page", () => createElement(AppPane, { id: "whatsapp" })],
] as const)("%s gives the phone the box it sizes itself by", (_, view) => {
  const html = draw(view, WHATSAPP_QUERY_KEY)
  const box = "[class~='@container/whatsapp']"
  expect(count(html, box)).toBe(1)
  expect(count(html, `${box}.flex.flex-col.h-full > * > ${FRAME}`)).toBe(1)
})

test("the app's own page gives the view its set height", () => {
  const html = draw(Page, WHATSAPP_QUERY_KEY)
  expect(count(html, "[data-slot=page-shell].h-full > [class~='@container/whatsapp']")).toBe(1)
})

test("an empty Live chat says how far back it goes and what to do", () => {
  const html = draw(Page, WHATSAPP_QUERY_KEY, [])
  expect(html).toContain("No messages in the last 24 hours")
  expect(html).toContain("Write to Playground on WhatsApp, and it shows here.")
})
