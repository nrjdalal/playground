import { describe, expect, test } from "bun:test"

import { type Handler, Hono } from "hono"

// The router's auth refuses Better Auth's default secret under NODE_ENV=production, which CI's build step sets; any secret serves requests that carry no session. Set before the app loads.
process.env.BETTER_AUTH_SECRET ||= "base-app-test-secret-not-for-use-anywhere"
const { baseApp } = await import("../../../../../api/hono/src/lib/base-app")
const { apiReference } = await import("../../../../../api/hono/src/lib/api-reference")
const { previewHeaders } = await import("../../../../../api/hono/src/lib/apps/previews")
const { servedIconHeaders } = await import("../../../../../api/hono/src/lib/dashboard/model-icons")
const { ApiError } = await import("../../../../../api/hono/src/lib/error")
const { serveChatFile } = await import("../../../../../api/hono/src/routers/apps")
const { servedHeaders } = await import("../../../../../api/hono/src/routers/dashboard")

describe("the request log every build mounts (PG-1023)", () => {
  // a reveal's value rides its response body alone, so the request log, which writes the method, the path and the status, holds none of it
  test("logs a reveal's method, path and status, and nothing of its response's value", async () => {
    const value = `made-up-secret-${crypto.randomUUID()}`
    const logged: string[] = []
    const console_ = {
      error: console.error,
      info: console.info,
      log: console.log,
      warn: console.warn,
    }
    for (const name of ["error", "info", "log", "warn"] as const)
      console[name] = (...args: unknown[]) => void logged.push(args.map(String).join(" "))
    let body = ""
    try {
      // the logger takes console.log as the app is built, so the app is built after the swap
      const app = baseApp().post("/api/v1/inbox/:id/reveal", (c) => c.json({ data: { value } }))
      const response = await app.request("http://127.0.0.1/api/v1/inbox/i1/reveal", {
        method: "POST",
      })
      body = await response.text()
    } finally {
      Object.assign(console, console_)
    }
    expect(body).toContain(value)
    expect(logged.join("\n")).toContain("POST /api/v1/inbox/i1/reveal")
    expect(logged.join("\n")).not.toContain(value)
  })
})

describe("response headers", () => {
  const ask = (app: Hono) => app.request("http://127.0.0.1/made-up")
  // a page's nonce is new on every answer
  const headersOf = async (app: Hono) =>
    [...(await ask(app)).headers].map(([name, value]) => [
      name,
      value.replace(/'nonce-[^']+'/, "'nonce'"),
    ])

  test.each<[string, number, Handler | undefined]>([
    ["a JSON answer", 200, (c) => c.json({ data: 1 })],
    ["a 404", 404, undefined],
    [
      "a refusal",
      403,
      () => {
        throw new ApiError(403, "FORBIDDEN", "made-up")
      },
    ],
    ["a redirect", 302, () => Response.redirect("http://127.0.0.1/elsewhere", 302)],
  ])("%s carries the shared ones", async (_, status, handler) => {
    const answer = await ask(handler ? baseApp().get("/made-up", handler) : baseApp())
    expect(answer.status).toBe(status)
    expect(answer.headers.get("x-content-type-options")).toBe("nosniff")
    expect(answer.headers.get("referrer-policy")).toBe("same-origin")
  })

  const bytes = new Uint8Array([1])
  const FRAMED = previewHeaders({ kind: "html", name: "a.html" }, ["https://made-up.example"])
  test.each<[string, Handler]>([
    ["the API reference", apiReference],
    ["an HTML preview", () => new Response(bytes, { headers: FRAMED })],
    [
      "a PDF preview",
      () => new Response(bytes, { headers: previewHeaders({ kind: "pdf", name: "a.pdf" }, []) }),
    ],
    [
      "a session's attachment",
      () =>
        new Response(bytes, {
          headers: servedHeaders({ id: "a.png", kind: "image" } as Parameters<
            typeof servedHeaders
          >[0]),
        }),
    ],
    ["a model's icon", () => new Response(bytes, { headers: servedIconHeaders("image/svg+xml") })],
    [
      "a chat's PDF",
      () =>
        serveChatFile({ bytes, type: "application/pdf" } as Parameters<typeof serveChatFile>[0]),
    ],
    [
      "an answer with a policy written by hand",
      () =>
        new Response(bytes, {
          headers: {
            "content-security-policy": "default-src 'none'; sandbox",
            "x-content-type-options": "nosniff",
          },
        }),
    ],
  ])("%s keeps its own, and takes none of those left off", async (_, serve) => {
    const own = await headersOf(new Hono().get("/made-up", serve))
    const sent = await headersOf(baseApp().get("/made-up", serve))
    expect(own.some(([name]) => name === "content-security-policy")).toBe(true)
    expect(sent).toEqual(expect.arrayContaining(own))
    const names = sent.map(([name]) => name)
    for (const name of [
      "content-security-policy-report-only",
      "cross-origin-opener-policy",
      "cross-origin-resource-policy",
      "origin-agent-cluster",
      "strict-transport-security",
      "x-frame-options",
    ])
      expect(names).not.toContain(name)
  })
})
