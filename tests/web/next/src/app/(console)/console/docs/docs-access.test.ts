import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { join, resolve } from "node:path"

const WEB = resolve(import.meta.dir, "../../../../../../../../web/next")
const DOCS = join(WEB, "src/app/(console)/console/docs")

// Calls the file's default export as next does, in a process of its own so the stand-ins reach no other test, and says what it answered.
const RUN = `
const stand = (path, exports) =>
  Bun.plugin({ name: path, setup: (build) => void build.module(path, () => ({ exports, loader: "object" })) })
stand("next/headers", { headers: async () => new Headers({ cookie: "made-up" }) })
stand("@/lib/content", { contentSource: () => ({ getPageOr404: () => ({}), tree: () => ({ children: [], name: "" }) }) })
stand("@/lib/fumadocs", { baseOptions: () => ({}), renderPageContent: () => "the doc" })
const { default: draw } = await import(process.env.FILE)
const said = await (async () => draw({ children: "the doc", params: Promise.resolve({}) }))().then(
  (drawn) => (JSON.stringify(drawn)?.includes("the doc") ? "the doc" : "no doc"),
  (error) => error.digest ?? error.message,
)
console.log("SAID " + said)
process.exit(0)
`

describe("the Console's docs", () => {
  let answer: unknown = null
  let api: ReturnType<typeof Bun.serve>
  beforeAll(() => {
    api = Bun.serve({ fetch: () => Response.json(answer), hostname: "127.0.0.1", port: 0 })
  })
  afterAll(() => api.stop(true))

  const draw = async (file: string, role: string | null) => {
    answer = role && { session: { id: "s-1" }, user: { id: "u-1", role } }
    const child = Bun.spawn([process.execPath, "--no-env-file", "-e", RUN], {
      cwd: WEB,
      env: {
        FILE: join(DOCS, file),
        HOME: process.env.HOME ?? "",
        NEXT_PUBLIC_API_URL: api.url.origin,
        NEXT_PUBLIC_APP_URL: "https://made-up.playground.localhost",
        NODE_ENV: "local",
        PATH: process.env.PATH ?? "",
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

  // Next draws a layout and its page side by side, so the Console layout's check is not theirs
  test.each(["[[...slug]]/page.tsx", "layout.tsx"])(
    "%s checks access itself: Not found signed out and below member, drawn from member up",
    async (file) => {
      expect(await draw(file, null)).toBe("NEXT_HTTP_ERROR_FALLBACK;404")
      expect(await draw(file, "user")).toBe("NEXT_HTTP_ERROR_FALLBACK;404")
      expect(await draw(file, "member")).toBe("the doc")
    },
  )
})
