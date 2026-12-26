import { expect, test } from "bun:test"
import { join } from "node:path"

import { useOwnerZone } from "../../../../../web/next/src/hooks/use-owner-zone"
import { makeQueryClient } from "../../../../../web/next/src/lib/query"

const web = join(import.meta.dir, "../../../../../web/next")
const { createElement } = (await import(Bun.resolveSync("react", web))) as {
  createElement: (type: unknown, props?: unknown, ...children: unknown[]) => unknown
}
const { renderToStaticMarkup } = (await import(Bun.resolveSync("react-dom/server", web))) as {
  renderToStaticMarkup: (node: unknown) => string
}
const { QueryClientProvider } = (await import(Bun.resolveSync("@tanstack/react-query", web))) as {
  QueryClientProvider: unknown
}

const Zone = () => String(useOwnerZone())

test.each([
  ["the zone it read", { data: "Asia/Tokyo", status: "success" as const }, "Asia/Tokyo"],
  [
    "the zone it held once a read fails",
    { data: "Asia/Tokyo", error: new Error("the API is away"), status: "error" as const },
    "Asia/Tokyo",
  ],
  [
    "UTC once a read fails with none held",
    { error: new Error("the API is away"), status: "error" as const },
    "UTC",
  ],
  ["nothing until it is read", {}, "undefined"],
])("the owner's zone is %s", (_, state, zone) => {
  const client = makeQueryClient()
  client.setDefaultOptions({ queries: { retryOnMount: false } })
  client
    .getQueryCache()
    .build(client, { queryKey: ["setting", "clock.ownerZone"] })
    .setState(state)
  expect(
    renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(Zone))),
  ).toBe(zone)
})
