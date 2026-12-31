import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { join, resolve } from "node:path"

const WEB = resolve(import.meta.dir, "../../../../../../web/next")

// Calls one server file's export as next does, in a process of its own so the stand-ins reach no other test, and says what it answered.
const RUN = `
const stand = (path, exports) =>
  Bun.plugin({ name: path, setup: (build) => void build.module(path, () => ({ exports, loader: "object" })) })
stand("next/headers", { cookies: async () => new Map(), headers: async () => new Headers({ cookie: "made-up" }) })
stand("@/lib/content", { contentSource: () => ({ enabled: true, source: {} }) })
stand("@/lib/docs", { isDocsPath: () => false, resolveDocsNav: () => [] })
stand("@/lib/fumadocs", { baseOptions: () => ({}), renderPageContent: () => "the doc" })
stand("fumadocs-core/search/server", { createFromSource: () => ({ GET: () => new Response("rows") }) })
const { ApiRetry } = await import("./src/components/common/api-retry.tsx")
const file = await import(process.env.FILE)
const call = async () =>
  process.env.NAME === "GET"
    ? file.GET(new Request("http://localhost/"))
    : file[process.env.NAME]({ children: "the page" })
const said = await call().then(
  (answer) => (answer instanceof Response ? answer.status : answer?.type === ApiRetry ? "retry" : "opened"),
  (error) => "threw " + (error.digest ?? error.message),
)
console.log("SAID " + said)
process.exit(0)
`

describe("each server read of the session, when the API's answer is no word on it", () => {
  let api: ReturnType<typeof Bun.serve>
  beforeAll(() => {
    api = Bun.serve({
      fetch: () => Response.json({ error: "forbidden" }, { status: 403 }),
      hostname: "127.0.0.1",
      port: 0,
    })
  })
  afterAll(() => api.stop(true))

  const run = async (file: string, name: string, hosted: boolean) => {
    const child = Bun.spawn([process.execPath, "--no-env-file", "-e", RUN], {
      cwd: WEB,
      env: {
        FILE: join(WEB, "src/app", file),
        HOME: process.env.HOME ?? "",
        NAME: name,
        NEXT_PUBLIC_API_URL: api.url.origin,
        NEXT_PUBLIC_APP_URL: "https://made-up.playground.localhost",
        NODE_ENV: "local",
        PATH: process.env.PATH ?? "",
        ...(hosted ? { NEXT_PUBLIC_PLAYGROUND_HOSTED: "1" } : {}),
      },
      stderr: "pipe",
    })
    const [out, error] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ])
    const said = out.match(/^SAID (.*)$/m)?.[1]
    if (!said) throw new Error(error || out)
    return said
  }

  test.each([
    ["page.tsx", true],
    ["(protected)/layout.tsx", false],
    ["(yard)/yard/(app)/layout.tsx", true],
    ["(yard)/yard/invite/page.tsx", true],
    ["(console)/console/layout.tsx", false],
  ])("%s, hosted %p, draws the retry state in place of its page", async (file, hosted) => {
    expect(await run(file, "default", hosted)).toBe("retry")
  })

  test("the hosted build's /dashboard answers the app's 404 before its layout asks for a session", async () => {
    expect(await run("(protected)/layout.tsx", "default", true)).toBe(
      "threw NEXT_HTTP_ERROR_FALLBACK;404",
    )
  })

  // A click runs no layout again, so the error page draws the retry state from this digest
  test.each([
    ["(console)/console/(access)/allowlist/page.tsx", "default"],
    ["(console)/console/(access)/layout.tsx", "default"],
    ["(console)/console/(access)/users/page.tsx", "default"],
    ["(console)/console/activity/page.tsx", "default"],
    ["(console)/console/docs/[[...slug]]/page.tsx", "default"],
    ["(console)/console/docs/layout.tsx", "default"],
    ["(console)/console/page.tsx", "default"],
    ["(console)/console/waitlist/page.tsx", "default"],
    ["(yard)/yard/(app)/role.ts", "yardRole"],
  ])("%s throws ApiUnavailable, never Not found and never no rung", async (file, name) => {
    expect(await run(file, name, true)).toBe("threw API_UNAVAILABLE")
  })

  test("the Console's search answers 503", async () => {
    expect(await run("api/console/search/route.ts", "GET", false)).toBe("503")
  })

  test("these are all of them", async () => {
    const reads = /getSession\(|getConsoleSession|assertConsoleAccess|yardRole\(/
    const app = join(WEB, "src/app")
    const files = [...new Bun.Glob("**/*.{ts,tsx}").scanSync(app)].toSorted()
    const sources = await Promise.all(files.map((file) => Bun.file(join(app, file)).text()))
    expect(files.filter((_, i) => reads.test(sources[i]!))).toEqual([
      "(console)/console/(access)/allowlist/page.tsx",
      "(console)/console/(access)/layout.tsx",
      "(console)/console/(access)/users/page.tsx",
      "(console)/console/activity/page.tsx",
      "(console)/console/docs/[[...slug]]/page.tsx",
      "(console)/console/docs/layout.tsx",
      "(console)/console/layout.tsx",
      "(console)/console/page.tsx",
      "(console)/console/waitlist/page.tsx",
      "(protected)/layout.tsx",
      "(yard)/yard/(app)/account/page.tsx",
      "(yard)/yard/(app)/c/[id]/page.tsx",
      "(yard)/yard/(app)/invites/[id]/page.tsx",
      "(yard)/yard/(app)/layout.tsx",
      "(yard)/yard/(app)/role.ts",
      "(yard)/yard/invite/page.tsx",
      "api/console/search/route.ts",
      "page.tsx",
    ])
  })
})
