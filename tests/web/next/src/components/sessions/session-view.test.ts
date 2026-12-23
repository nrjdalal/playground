import { describe, expect, test } from "bun:test"
import { join } from "node:path"

import { OlderLog, Session } from "../../../../../../web/next/src/components/sessions/session-view"

const web = join(import.meta.dir, "../../../../../../web/next")
const { createElement } = (await import(Bun.resolveSync("react", web))) as {
  createElement: (type: unknown, props?: unknown, ...children: unknown[]) => unknown
}
const { renderToStaticMarkup } = (await import(Bun.resolveSync("react-dom/server", web))) as {
  renderToStaticMarkup: (element: unknown) => string
}
const { QueryClient, QueryClientProvider } = (await import(
  Bun.resolveSync("@tanstack/react-query", web)
)) as {
  QueryClient: new (options: object) => {
    getQueryCache: () => {
      build: (
        client: unknown,
        options: { queryKey: readonly unknown[] },
      ) => { setState: (state: object) => void }
    }
    setQueryData: (key: readonly unknown[], data: unknown) => void
  }
  QueryClientProvider: unknown
}

// verify's DATA_READY shoots a page once no region outside the sidebar reads aria-busy="true"
describe("a session's page, for a shot that waits on aria-busy", () => {
  const session = {
    children: [],
    costUsd: 0,
    id: "s1",
    kind: "worker",
    prUrls: [],
    start: { kind: "fresh" },
  }
  // the page as it reads: the session, then its log, each its data, the error its read ended on, or nothing while it loads
  const page = (...reads: unknown[]) => {
    // a failed read is read again on mount; the render is the one the page holds once that fails too
    const client = new QueryClient({ defaultOptions: { queries: { retryOnMount: false } } })
    const keys = [
      ["session", "s1"],
      ["session-entries", "s1", false],
    ]
    for (const [i, data] of reads.entries())
      if (data instanceof Error)
        client
          .getQueryCache()
          .build(client, { queryKey: keys[i]! })
          .setState({ data: undefined, error: data, status: "error" })
      else client.setQueryData(keys[i]!, data)
    return renderToStaticMarkup(
      createElement(QueryClientProvider, { client }, createElement(Session, { id: "s1" })),
    )
  }
  const SPINNER = 'data-slot="spinner"'
  const BUSY = 'aria-busy="true"'

  test("is busy while the session loads, then while its log does", () => {
    const loading = page()
    expect(loading).toContain(SPINNER)
    expect(loading).toContain(BUSY)
    const log = page(session)
    expect(log).toContain(">Log</h2>")
    expect(log).toContain(SPINNER)
    expect(log).toContain(BUSY)
  })

  test("is not busy once its log or either error shows", () => {
    const empty = { pageParams: [null], pages: [{ before: null, entries: [] }] }
    for (const [html, words] of [
      [page(session, empty), "No lines"],
      [page(session, new Error("no")), "The log did not load"],
      [page(new Error("no")), "This session did not load"],
    ] as const) {
      expect(html).toContain(words)
      expect(html).not.toContain(SPINNER)
      expect(html).not.toContain(BUSY)
    }
  })
})

// the Sessions log's Load older takes the stream's line, one look across the two views of a session's history.
describe("the Sessions log's Load older", () => {
  const line = (more: boolean, loading = false) =>
    renderToStaticMarkup(createElement(OlderLog, { loading, more, onLoad: () => {} }))
  const marker = (html: string) => /<div [^>]*data-slot="marker"[^>]*>/.exec(html)?.[0] ?? ""

  const button = (html: string) => html.split("<button")[1]?.split(">")[0] ?? ""

  test("is a Checkpoint holding Load older, with its icon, while older entries remain", () => {
    const html = line(true)
    expect(marker(html)).toContain('data-variant="default"')
    expect(html).toContain('data-slot="marker-icon"')
    expect(html.slice(html.indexOf('data-slot="marker-content"'))).toContain("Load older</button>")
  })

  // round 1 review: a swap to a span, or a plain disabled button, left keyboard focus on the body
  test("stays one button focusable while disabled, as a page loads and once it reads The start of the session", () => {
    for (const html of [line(true, true), line(false)]) {
      expect(html.split("<button").length).toBe(2)
      expect(button(html)).toContain('aria-disabled="true"')
      expect(button(html)).not.toMatch(/ disabled[ =]/)
    }
    expect(line(false)).toContain("The start of the session</button>")
    expect(marker(line(false))).toBe(marker(line(true)))
  })
})
