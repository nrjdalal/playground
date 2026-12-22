import { describe, expect, test } from "bun:test"

import { tunnelApiUrl } from "../../../../../web/next/src/lib/config"

describe("tunnelApiUrl", () => {
  test("the exact tunnel name gives the API under it", () => {
    expect(tunnelApiUrl("spark.playground.localhost", "spark.playground.localhost")).toBe(
      "https://api.spark.playground.localhost",
    )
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
      expect(tunnelApiUrl("spark.playground.localhost", hostname)).toBeUndefined()
  })

  test("no tunnel name, or no browser, keeps the default", () => {
    expect(tunnelApiUrl(undefined, "spark.playground.localhost")).toBeUndefined()
    expect(tunnelApiUrl("", "")).toBeUndefined()
    expect(tunnelApiUrl("spark.playground.localhost", undefined)).toBeUndefined()
  })
})
