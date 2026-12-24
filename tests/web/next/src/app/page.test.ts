import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { resolve } from "node:path"

const WEB = resolve(import.meta.dir, "../../../../../web/next")

// Draws the hosted home as next does for a visit with no session, in a process of its own so the stand-in reaches no other test.
const RUN = `
Bun.plugin({
  name: "headers",
  setup: (build) =>
    void build.module("next/headers", () => ({
      exports: { cookies: async () => new Map(), headers: async () => new Headers() },
      loader: "object",
    })),
})
const { renderToStaticMarkup } = await import("react-dom/server")
const { default: Home } = await import("./src/app/page.tsx")
const searchParams = Promise.resolve(JSON.parse(process.env.SEARCH))
console.log("SAID " + renderToStaticMarkup(await Home({ searchParams })))
process.exit(0)
`

describe("the hosted home, signed out", () => {
  let api: ReturnType<typeof Bun.serve>
  beforeAll(() => {
    api = Bun.serve({ fetch: () => Response.json(null), hostname: "127.0.0.1", port: 0 })
  })
  afterAll(() => api.stop(true))

  const home = async (search: Record<string, string>) => {
    const child = Bun.spawn([process.execPath, "--no-env-file", "-e", RUN], {
      cwd: WEB,
      env: {
        HOME: process.env.HOME ?? "",
        NEXT_PUBLIC_API_URL: api.url.origin,
        NEXT_PUBLIC_APP_URL: "https://made-up.playground.localhost",
        NEXT_PUBLIC_PLAYGROUND_HOSTED: "1",
        NODE_ENV: "local",
        PATH: process.env.PATH ?? "",
        SEARCH: JSON.stringify(search),
      },
      stderr: "pipe",
    })
    const [out, error] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ])
    const said = out.split("SAID ")[1]
    if (!said) throw new Error(error || out)
    return said
  }

  test("shows no sign-in reply on a plain visit", async () => {
    const html = await home({})
    expect(html).toContain("Sign in with GitHub to continue.")
    expect(html).not.toContain('role="alert"')
  })

  test("shows one small sign-in reply, in its own words, with a way to dismiss it", async () => {
    const html = await home({ error: "made-up-code", error_description: "made-up-reason" })
    expect(html).toContain('role="alert"')
    expect(html).toContain("Sign-in failed. Please try again.")
    expect(html).toMatch(
      /<a [^>]*aria-label="Dismiss"[^>]*href="\/"|<a [^>]*href="\/"[^>]*aria-label="Dismiss"/,
    )
    expect(html).not.toContain("made-up")
  })
})
