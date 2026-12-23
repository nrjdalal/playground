import { describe, expect, jest, test } from "bun:test"
import { join } from "node:path"

import { ApiRetry, countdown } from "../../../../../../web/next/src/components/common/api-retry"
import { RouteError } from "../../../../../../web/next/src/components/common/route-error"
import { ApiUnavailable } from "../../../../../../web/next/src/lib/auth/session"

const web = join(import.meta.dir, "../../../../../../web/next")
const { createElement } = (await import(Bun.resolveSync("react", web))) as {
  createElement: (type: unknown, props?: unknown, ...children: unknown[]) => unknown
}
const { renderToStaticMarkup } = (await import(Bun.resolveSync("react-dom/server", web))) as {
  renderToStaticMarkup: (node: unknown) => string
}
const { AppRouterContext } = (await import(
  Bun.resolveSync("next/dist/shared/lib/app-router-context.shared-runtime", web)
)) as { AppRouterContext: { Provider: unknown } }

describe("ApiRetry", () => {
  // The protected layout draws this in place of throwing ApiUnavailable, so next shows no error document, whose every dev sync reloads the page
  test("says the API cannot be reached and when it tries again, inside the app's own page", () => {
    const html = renderToStaticMarkup(
      createElement(
        AppRouterContext.Provider,
        { value: { refresh: () => {} } },
        createElement(ApiRetry),
      ),
    )
    expect(html).toContain("Can&#x27;t reach the API")
    expect(html).toContain("Retrying in 5s")
    expect(html).toContain('data-slot="empty"')
    expect(html).not.toContain("__next_error__")
  })

  test("counts down and asks for the page again after each 5 s, until it is taken away", () => {
    jest.useFakeTimers()
    try {
      const shown: number[] = []
      let asked = 0
      const stop = countdown(
        (left) => void shown.push(left),
        () => void asked++,
      )
      jest.advanceTimersByTime(4_999)
      expect(asked).toBe(0)
      expect(shown).toEqual([4, 3, 2, 1])
      jest.advanceTimersByTime(1)
      expect(asked).toBe(1)
      expect(shown.at(-1)).toBe(5)
      jest.advanceTimersByTime(5_000)
      expect(asked).toBe(2)
      stop()
      jest.advanceTimersByTime(10_000)
      expect(asked).toBe(2)
    } finally {
      jest.useRealTimers()
    }
  })
})

// A static render runs no effect, so the wiring is read from the source
test("the countdown runs on the page, and asks through the router or the error page's own retry", async () => {
  const source = (file: string) => Bun.file(join(web, "src/components/common", file)).text()
  const retry = await source("api-retry.tsx")
  expect(retry).toContain("useEffect(() => countdown(setLeft, retry), [retry])")
  expect(retry).toContain("retry={refresh}")
  expect(await source("route-error.tsx")).toMatch(/<RetryState[^>]* retry=\{retry\}/)
})

describe("RouteError", () => {
  const show = (error: Error & { digest?: string }) =>
    renderToStaticMarkup(createElement(RouteError, { error, retry: () => {} }))

  // A production build sends the browser an error's digest alone, never its name or message
  test("a page opened by a click with no word on the session shows the retry state, by its digest", () => {
    const { digest } = new ApiUnavailable()
    const html = show(Object.assign(new Error("masked"), { digest }))
    expect(html).toContain("Can&#x27;t reach the API")
    expect(html).toContain("Retrying in 5s")
    expect(html).not.toContain("Something went wrong")
  })

  // next's reset draws the failed result again, and its retry reads the page anew first; a static render takes no click, so the wiring is read from the source
  test("Try again reads the page anew", async () => {
    const source = await Bun.file(join(web, "src/components/common/route-error.tsx")).text()
    expect(source).toMatch(/onClick=\{\(\) => retry\(\)\}>\s*<RiRefreshLine \/>\s*Try again/)
    expect(source).not.toContain("reset")
  })

  test("any other error keeps its own words", () => {
    const html = show(Object.assign(new Error("bug"), { digest: "123" }))
    expect(html).toContain("Something went wrong")
    expect(html).not.toContain("reach the API")
  })
})
