import { describe, expect, test } from "bun:test"
import { join } from "node:path"

import {
  DRAW_FAILED,
  progressReason,
  UiBlock,
  UiBoundary,
} from "../../../../../web/next/src/components/ui-block"

// React resolves from the web app's own packages, which this directory cannot see; the calls the test makes are typed here rather than through a path into node_modules.
type Node = unknown
const web = join(import.meta.dir, "../../../../../web/next")
const { createElement } = (await import(Bun.resolveSync("react", web))) as {
  createElement: (type: unknown, props?: unknown, ...children: Node[]) => Node
}
const { renderToStaticMarkup } = (await import(Bun.resolveSync("react-dom/server", web))) as {
  renderToStaticMarkup: (node: Node) => string
}

const html = (node: Node) =>
  renderToStaticMarkup(node).replaceAll("&quot;", '"').replaceAll("&amp;", "&")

const FALLBACK = createElement("pre", { "data-fallback": "" }, "the block as written")

const block = (spec: unknown) =>
  html(createElement(UiBlock, { fallback: FALLBACK, text: JSON.stringify(spec) }))

describe("UiBlock (PG-2722)", () => {
  test("a steps spec draws each step's label with its status in words", () => {
    const page = block({
      type: "steps",
      steps: [
        { label: "Schema", status: "done" },
        { label: "Render", status: "working" },
        { label: "Docs", status: "waiting" },
      ],
    })
    expect(page).not.toContain("data-fallback")
    expect(page).not.toContain("Shown as code")
    expect(page).toContain('data-language="ui"')
    for (const words of ["Schema", "Render", "Docs"]) expect(page).toContain(`>${words}<`)
    for (const state of ["Done", "Working", "Waiting"]) expect(page).toContain(state)
    expect(page.match(/<li/g)).toHaveLength(3)
  })

  test("a progress spec draws its bars through ProgressBlock, a row at 100 with no state reading done", () => {
    const page = block({
      type: "progress",
      items: [
        { eta: "9:10 pm", name: "Mac reads", on: "Reads every Mac", percent: 100 },
        { name: "Yard channel", on: "Posts land", percent: 40, state: "active" },
      ],
    })
    const bars = [...page.matchAll(/<[^>]*role="progressbar"[^>]*>/g)].map((m) => m[0])
    expect(bars).toHaveLength(2)
    expect(bars[0]).toContain('aria-label="Mac reads, done"')
    expect(bars[1]).toContain('aria-valuenow="40"')
    for (const words of ["Reads every Mac", "9:10 pm", "Posts land"])
      expect(page).toContain(`>${words}<`)
  })

  test("an unknown type shows the block as code with the reason under it", () => {
    const page = block({ type: "chart", points: [1, 2] })
    expect(page).toContain("data-fallback")
    expect(page).toContain(
      'Shown as code: the ui block holds an unknown type "chart", one of progress or steps',
    )
  })

  test("an unknown prop shows the block as code with the reason under it", () => {
    const page = block({ type: "steps", steps: [{ color: "red", label: "A", status: "done" }] })
    expect(page).toContain("data-fallback")
    expect(page).toContain('Shown as code: step 1 has an unknown prop "color"')
  })

  test("text that is no JSON shows the block as code with the reason under it", () => {
    const page = html(createElement(UiBlock, { fallback: FALLBACK, text: "not json" }))
    expect(page).toContain("data-fallback")
    expect(page).toContain("Shown as code: the ui block holds no JSON")
  })
})

describe("UiBoundary (PG-2722)", () => {
  test("a component that throws shows the block as code with the line under it", () => {
    const props = { children: createElement("span", null, "drawn"), fallback: FALLBACK }
    const boundary = new UiBoundary(props as never)
    boundary.state = UiBoundary.getDerivedStateFromError()
    const page = html(boundary.render())
    expect(page).toContain("data-fallback")
    expect(page).toContain(`Shown as code: ${DRAW_FAILED}`)
    expect(page).not.toContain("drawn")
  })

  test("a component that draws shows itself alone", () => {
    const props = { children: createElement("span", null, "drawn"), fallback: FALLBACK }
    const page = html(new UiBoundary(props as never).render())
    expect(page).toBe("<span>drawn</span>")
  })
})

describe("progressReason (PG-2722)", () => {
  test("names the line and why it does not read, one line for each fault", () => {
    expect(progressReason({ kind: "empty", line: 0, text: "" })).toBe(
      "the progress block holds no line",
    )
    expect(progressReason({ count: 3, kind: "fields", line: 2, text: "a | b | c" })).toBe(
      "line 2 holds 3 fields, not 4 or 5",
    )
    expect(progressReason({ kind: "percent", line: 1, text: "" })).toBe(
      "line 1 has a percent outside 0 to 100",
    )
    expect(progressReason({ kind: "state", line: 3, state: "late", text: "" })).toBe(
      'line 3 has the state "late", not active, done, held or waiting',
    )
  })
})
