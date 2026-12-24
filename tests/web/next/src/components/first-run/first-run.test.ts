import { describe, expect, test } from "bun:test"
import { join } from "node:path"

import { NO_API } from "../../../../../../web/next/src/components/first-run/checks"
import {
  FirstRun,
  refusedAs,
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
  const refusal = (code: string, message: string) => ({ error: { code, message } })

  test("says where to finish it when the API's 403 says there is no owner yet", () => {
    const body = refusal("FORBIDDEN", "Finish first run with no tunnel set")
    expect(refusedAs(body, 403, true)).toStartWith(
      "Finish the setup on the computer that runs Playground, with the tunnel off.",
    )
    expect(refusedAs(body, 403, false)).toBe("Finish first run with no tunnel set")
  })

  test("a refusal that is not about setup keeps its own words, and shows", () => {
    const busy = refusedAs(refusal("TOO_MANY_REQUESTS", "Too Many Requests"), 429, true)
    expect(busy).toBe("Too Many Requests")
    expect(refusedAs(null, 500, true)).toBe("The API answered 500")
    expect(saysInstead(busy, true)).toBe(busy)
  })

  test("a link alone is read by its code, though it is a 403 too", () => {
    for (const far of [false, true])
      expect(refusedAs(refusal("SIGN_IN_LINK_ONLY", "x"), 403, far)).toBe(LINK_ONLY)
  })

  test("no answer and a link alone keep their own words, and this machine's address reads the checks", () => {
    for (const far of [false, true])
      for (const refusal of [NO_API, LINK_ONLY]) expect(saysInstead(refusal, far)).toBe(refusal)
    expect(saysInstead("Two owners", false)).toBeUndefined()
  })

  // A static render runs no effect, so the wiring is read from the source
  test("the pane shows them with no database and after a refused sign-in", async () => {
    const pane = await Bun.file(join(web, "src/components/first-run/first-run.tsx")).text()
    expect(pane).toContain(
      'if (gate === "setup") return setRefused(config.tunnel ? FINISH_THERE : undefined)',
    )
    expect(pane).toMatch(/const FINISH_THERE =\s+"Finish the setup on the computer/)
    expect(pane).toContain("return refusedAs(body, response.status, config.tunnel)")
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
