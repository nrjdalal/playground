import { describe, expect, test } from "bun:test"

import { hc } from "hono/client"

import { tunnelApiUrl, tunnelPageOrigin } from "../../../../../web/next/src/lib/config"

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

describe("tunnelPageOrigin", () => {
  test("names the page's http origin under the exact tunnel name alone", () => {
    expect(tunnelPageOrigin(NAME, `${NAME}:13000`)).toBe(`http://${NAME}:13000`)
    for (const host of [
      `evil-${NAME}:13000`,
      `${NAME}.example`,
      "playground.localhost",
      "",
      undefined,
    ])
      expect(tunnelPageOrigin(NAME, host)).toBeUndefined()
    expect(tunnelPageOrigin(undefined, `${NAME}:13000`)).toBeUndefined()
    expect(tunnelPageOrigin("", ":13000")).toBeUndefined()
  })
})
