import { describe, expect, test } from "bun:test"
import { join } from "node:path"

import { hc } from "hono/client"

import { tunnelApiUrl } from "../../../../../web/next/src/lib/config"

const NAME = "spark.playground.localhost"

describe("tunnelApiUrl", () => {
  test("the exact tunnel name gives the API under it, on the tunnel's API port", () => {
    expect(tunnelApiUrl(NAME, "14000", NAME)).toBe("http://api.spark.playground.localhost:14000")
    expect(tunnelApiUrl(NAME, "14001", NAME)).toBe("http://api.spark.playground.localhost:14001")
  })

  test("the WebSocket follows it as ws://", () => {
    const opened: string[] = []
    const client = hc(tunnelApiUrl(NAME, "14000", NAME)!, {
      webSocket: (url) => (opened.push(String(url)), {} as WebSocket),
    }) as unknown as { api: { v1: { ws: { $ws: () => WebSocket } } } }
    client.api.v1.ws.$ws()
    expect(opened).toEqual(["ws://api.spark.playground.localhost:14000/api/v1/ws"])
  })

  test("a lookalike, a suffix, a prefix or another host keeps the default", () => {
    for (const hostname of [
      "spark.playground.localhost.example",
      "evil-spark.playground.localhost",
      "api.spark.playground.localhost",
      "SPARK.playground.localhost",
      "playground.localhost",
      "",
    ])
      expect(tunnelApiUrl(NAME, "14000", hostname)).toBeUndefined()
  })

  test("no tunnel name, or no browser, keeps the default", () => {
    expect(tunnelApiUrl(undefined, undefined, NAME)).toBeUndefined()
    expect(tunnelApiUrl("", "", "")).toBeUndefined()
    expect(tunnelApiUrl(NAME, "14000", undefined)).toBeUndefined()
  })
})

// config reads the browser's address once as it loads, so each address loads it in a process of its own
test("config.tunnel is true in a browser on the tunnel's address alone, never on the server", () => {
  const web = join(import.meta.dir, "../../../../../web/next")
  const at = (hostname: string | null): unknown => {
    const script = `
      ${hostname === null ? "" : `globalThis.window = { location: { hostname: "${hostname}" } }`}
      const { config } = await import("./src/lib/config.ts")
      process.stdout.write(JSON.stringify([config.tunnel, config.api.url]))
    `
    const run = Bun.spawnSync([process.execPath, "--no-env-file", "-e", script], {
      cwd: web,
      env: {
        HOME: process.env.HOME ?? "",
        INTERNAL_API_URL: "http://127.0.0.1:4000",
        NEXT_PUBLIC_API_URL: "http://127.0.0.1:4000",
        NEXT_PUBLIC_APP_URL: "http://127.0.0.1:3000",
        NEXT_PUBLIC_PLAYGROUND_TUNNEL_API_PORT: "14000",
        NEXT_PUBLIC_PLAYGROUND_TUNNEL_HOST: NAME,
        NODE_ENV: "local",
        PATH: process.env.PATH ?? "",
      },
    })
    expect(run.stderr.toString()).toBe("")
    return JSON.parse(run.stdout.toString())
  }
  expect(at(NAME)).toEqual([true, `http://api.${NAME}:14000`])
  expect(at("playground.localhost")).toEqual([false, "http://127.0.0.1:4000"])
  expect(at(null)).toEqual([false, "http://127.0.0.1:4000"])
})
