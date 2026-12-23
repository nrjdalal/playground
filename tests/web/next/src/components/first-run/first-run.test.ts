import { describe, expect, test } from "bun:test"
import { join } from "node:path"

import { NO_API } from "../../../../../../web/next/src/components/first-run/checks"
import {
  FirstRun,
  saysInstead,
} from "../../../../../../web/next/src/components/first-run/first-run"
import { LINK_ONLY } from "../../../../../../web/next/src/components/first-run/sign-in-link"

// React and react-query resolve from the web app's own packages, which this directory cannot see.
type ReactNode = unknown
type CreateElement = (type: unknown, props?: unknown, ...children: ReactNode[]) => ReactNode
const web = join(import.meta.dir, "../../../../../../web/next")
const { createElement } = (await import(Bun.resolveSync("react", web))) as {
  createElement: CreateElement
}
const { renderToStaticMarkup } = (await import(Bun.resolveSync("react-dom/server", web))) as {
  renderToStaticMarkup: (node: ReactNode) => string
}
const { QueryClient, QueryClientProvider } = (await import(
  Bun.resolveSync("@tanstack/react-query", web)
)) as { QueryClient: new () => unknown; QueryClientProvider: unknown }

const render = (gate: "normal" | "setup") =>
  renderToStaticMarkup(
    createElement(
      QueryClientProvider,
      { client: new QueryClient() },
      createElement(FirstRun, { gate }),
    ),
  )

describe("first run on the tunnel's address, where the API refuses it", () => {
  test("says where to finish it, with no database and with no owner yet", () => {
    for (const refusal of [undefined, "Finish first run with no tunnel set"])
      expect(saysInstead(refusal, true)).toStartWith(
        "Finish the setup on the computer that runs Playground, with the tunnel off.",
      )
  })

  test("no answer and a link alone keep their own words, and this machine's address reads the checks", () => {
    for (const far of [false, true])
      for (const refusal of [NO_API, LINK_ONLY]) expect(saysInstead(refusal, far)).toBe(refusal)
    expect(saysInstead(undefined, false)).toBeUndefined()
    expect(saysInstead("Two owners", false)).toBeUndefined()
  })

  // A static render runs no effect, so the wiring is read from the source
  test("the pane asks for those words in both states", async () => {
    const pane = await Bun.file(join(web, "src/components/first-run/first-run.tsx")).text()
    expect(pane).toContain(
      'if (gate === "setup") return setRefused(saysInstead(undefined, config.tunnel))',
    )
    expect(pane).toContain("setRefused(saysInstead(refusal, config.tunnel))")
  })
})

// A signed-out first visit draws the frame while the sign-in and the checks read are in flight; it shows a visible loader, never a blank page that reads as a broken stack.
describe("the first-run frame is a visible loader, not a blank page", () => {
  test("gate normal shows the spinner before any effect runs", () => {
    expect(render("normal")).toContain('data-slot="spinner"')
  })

  test("gate setup shows it too, while the checks are unread", () => {
    expect(render("setup")).toContain('data-slot="spinner"')
  })
})
