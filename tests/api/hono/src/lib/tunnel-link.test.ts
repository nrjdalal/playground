import { afterAll, describe, expect, test } from "bun:test"
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import {
  LINK_FILE,
  LINK_TTL_MS,
  linkUrl,
  mintLink,
  openArgv,
  takeLink,
} from "../../../../../api/hono/src/lib/tunnel-link"

const dir = mkdtempSync(join(tmpdir(), "tunnel-link-"))
afterAll(() => rmSync(dir, { force: true, recursive: true }))

describe("the one-time sign-in link", () => {
  test("signs in once, then is refused", () => {
    const token = mintLink(dir)
    expect(takeLink(dir, token)).toBe(true)
    expect(takeLink(dir, token)).toBe(false)
  })

  test("is refused once expired, and stays refused", () => {
    const token = mintLink(dir, 1000)
    expect(takeLink(dir, token, 1000 + LINK_TTL_MS)).toBe(false)
    expect(takeLink(dir, token, 1001)).toBe(false)
  })

  test("keeps only its hash, owner-only, and a wrong token leaves it live", () => {
    const token = mintLink(dir)
    expect(readFileSync(join(dir, LINK_FILE), "utf8")).not.toContain(token)
    expect(statSync(join(dir, LINK_FILE)).mode & 0o777).toBe(0o600)
    expect(takeLink(dir, "x".repeat(43))).toBe(false)
    expect(takeLink(dir, token)).toBe(true)
  })

  test("a new link replaces the unused one", () => {
    const first = mintLink(dir)
    const second = mintLink(dir)
    expect(takeLink(dir, first)).toBe(false)
    expect(takeLink(dir, second)).toBe(true)
  })

  const url = linkUrl("https://spark.playground.localhost", "a".repeat(43))

  test("carries its token in the fragment, which no server is sent", () => {
    expect(new URL(url).search).toBe("")
    expect(new URL(url).hash).toBe(`#token=${"a".repeat(43)}`)
  })

  test("opens over ssh on the tunnel's far end, the URL quoted, else on this machine", () => {
    expect(openArgv(url, "mac", "linux")).toEqual([
      "ssh",
      "-o",
      "BatchMode=yes",
      "-o",
      "ConnectTimeout=10",
      "--",
      "mac",
      `open '${url}'`,
    ])
    expect(openArgv(url, null, "linux")).toEqual(["xdg-open", url])
    expect(openArgv(url, null, "darwin")).toEqual(["open", url])
  })

  test("opens nothing that is not a sign-in link", () => {
    for (const bad of [`${url}'; reboot; '`, "https://evil.example/", url.replace("#", "?")]) {
      expect(() => openArgv(bad, "mac", "linux")).toThrow("not a sign-in link")
    }
  })
})
