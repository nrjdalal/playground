import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { join, resolve } from "node:path"

const WEB = resolve(import.meta.dir, "../../../../../../web/next")
const session = { session: { id: "s-1" }, user: { id: "u-1" } }

// Run by Bun, as the live web is, since Bun's fetch sends the Host it is given and Node's sends its own.
const READ = `
Bun.plugin({
  name: "next-headers",
  setup: (build) => void build.module("next/headers", () => ({
    exports: { headers: async () => new Headers(JSON.parse(process.env.BROWSER_HEADERS)) },
    loader: "object",
  })),
})
const { auth } = await import("./src/lib/auth/index.ts")
console.log(JSON.stringify(await auth.api.getSession({ disableCookieCache: true })))
`

describe("the web server's session read", () => {
  let proxy: ReturnType<typeof Bun.serve>
  let seen: Record<string, string> = {}

  // Stands in for portless: it picks the app by the Host a request names, and answers 404 for a name it does not hold.
  beforeAll(() => {
    proxy = Bun.serve({
      fetch: (request) => {
        seen = Object.fromEntries(request.headers)
        return request.headers.get("host") === proxy.url.host
          ? Response.json(session)
          : Response.json({ error: "not_found" }, { status: 404 })
      },
      hostname: "127.0.0.1",
      port: 0,
    })
  })
  afterAll(() => proxy.stop(true))

  const read = async (browser: Record<string, string>) => {
    const child = Bun.spawn([process.execPath, "--no-env-file", "-e", READ], {
      cwd: WEB,
      env: {
        BROWSER_HEADERS: JSON.stringify(browser),
        HOME: process.env.HOME ?? "",
        NEXT_PUBLIC_API_URL: proxy.url.origin,
        NEXT_PUBLIC_APP_URL: "https://made-up.playground.localhost",
        NEXT_PUBLIC_PLAYGROUND_TUNNEL_HOST: "far.playground.localhost",
        NODE_ENV: "local",
        PATH: process.env.PATH ?? "",
      },
      stderr: "pipe",
    })
    const [out, error] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ])
    if ((await child.exited) !== 0) throw new Error(error)
    return JSON.parse(out)
  }

  test.each(["far.playground.localhost:13000", "made-up.playground.localhost"])(
    "a page opened at %s reaches the API by the API's own name, with the browser's cookie",
    async (host) => {
      const cookie = "tunnel.session_token=made-up"
      expect(await read({ cookie, host })).toEqual(session)
      expect(seen).toMatchObject({ cookie, host: proxy.url.host })
    },
  )

  test("only a page on the tunnel's address names its origin, so the API reads the tunnel's cookie alone", async () => {
    await read({ host: "far.playground.localhost:13000" })
    expect(seen.origin).toBe("http://far.playground.localhost:13000")
    await read({ host: "made-up.playground.localhost" })
    expect(seen.origin).toBeUndefined()
  })

  // The root layout reads one header and sends none on.
  test("no server code but lib/auth and the root layout takes a page's headers", async () => {
    const files = [...new Bun.Glob("src/**/*.{ts,tsx}").scanSync(WEB)].toSorted()
    const sources = await Promise.all(files.map((file) => Bun.file(join(WEB, file)).text()))
    const takes = /import \{[^}]*\bheaders\b[^}]*\} from "next\/headers"/
    expect(files.filter((_, i) => takes.test(sources[i]!))).toEqual([
      "src/app/layout.tsx",
      "src/lib/auth/index.ts",
    ])
  })
})
