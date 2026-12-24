import { afterAll, beforeEach, describe, expect, test } from "bun:test"
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import {
  cachePath,
  FRESH_MS,
  listed,
  refusalOf,
} from "../../../../../packages/scripts/src/spawn/open-prs"

const repo = "acme/widget"
const pulls = (n: number) =>
  Array.from({ length: n }, (_, i) => ({ base: "canary", head: `PG-${i + 1}-x`, number: i + 1 }))
const none = new Set<number>()

describe("refusalOf, why new build work waits", () => {
  test("waits at the cap and over it, naming both numbers", () => {
    expect(refusalOf({ pulls: pulls(24), repo }, none, 25, "")).toBeNull()
    expect(refusalOf({ pulls: pulls(25), repo }, none, 25, "")).toBe(
      "25 open pull requests, the cap is 25. Merge or close some first.",
    )
    expect(refusalOf({ pulls: pulls(33), repo }, none, 25, "")).toBe(
      "33 open pull requests, the cap is 25. Merge or close some first.",
    )
  })

  test("leaves out the ship's pull request, and no other one from or into those branches", () => {
    const ship = { base: "main", head: "canary", number: 90 }
    expect(refusalOf({ pulls: [...pulls(24), ship], repo }, none, 25, "")).toBeNull()
    for (const other of [
      { ...ship, base: "canary" },
      { ...ship, head: "hotfix" },
    ])
      expect(refusalOf({ pulls: [...pulls(24), other], repo }, none, 25, "")).toContain("25 open")
  })

  test("leaves out each held one", () => {
    expect(refusalOf({ pulls: pulls(27), repo }, new Set([1, 2, 3]), 25, "")).toBeNull()
    expect(refusalOf({ pulls: pulls(27), repo }, new Set([1, 2]), 25, "")).toContain("25 open")
  })

  test("a full page reads as at least its count", () => {
    expect(refusalOf({ pulls: pulls(100), repo }, new Set([1]), 25, "")).toBe(
      "at least 99 open pull requests, the cap is 25. Merge or close some first.",
    )
  })

  test("a takeover passes by its pull request on this repo while it is open, or while a full page may leave it out", () => {
    const url = (n: number, slug = "Acme/Widget") => `https://github.com/${slug}/pull/${n}`
    expect(refusalOf({ pulls: pulls(26), repo }, none, 25, url(3))).toBeNull()
    expect(refusalOf({ pulls: pulls(26), repo }, none, 25, url(27))).not.toBeNull()
    expect(refusalOf({ pulls: pulls(26), repo }, none, 25, url(3, "acme/other"))).not.toBeNull()
    expect(refusalOf({ pulls: pulls(100), repo }, none, 25, url(400))).toBeNull()
  })
})

describe("listed, the open pull requests kept 5 minutes", () => {
  const scratch = mkdtempSync(join(tmpdir(), "open-prs-"))
  const path = process.env.PATH
  const calls = join(scratch, "gh.calls")
  const now = Date.parse("2026-12-23T12:00:00Z")
  let data = ""
  let run = 0
  const gh = (body: string) => {
    mkdirSync(join(scratch, "bin"), { recursive: true })
    writeFileSync(join(scratch, "bin", "gh"), `#!/bin/bash\necho "$*" >> "${calls}"\n${body}\n`)
    chmodSync(join(scratch, "bin", "gh"), 0o755)
  }
  const called = () => readFileSync(calls, "utf8").trim().split("\n").filter(Boolean)
  beforeEach(() => {
    data = join(scratch, `data-${++run}`)
    mkdirSync(data)
    writeFileSync(calls, "")
    process.env.PATH = `${join(scratch, "bin")}:${path}`
    gh(`echo '${JSON.stringify(pulls(2))}'`)
  })
  afterAll(() => {
    process.env.PATH = path
    rmSync(scratch, { force: true, recursive: true })
  })

  test("one call lists up to 100, and the next read inside 5 minutes makes none", async () => {
    expect((await listed(data, repo, now)).pulls).toEqual(pulls(2))
    expect(called()).toEqual([
      expect.stringContaining("repos/acme/widget/pulls?state=open&per_page=100"),
    ])
    expect((await listed(data, repo, now + FRESH_MS - 1)).pulls).toEqual(pulls(2))
    expect(called()).toHaveLength(1)
  })

  test("a list 5 minutes old, one from the future, another repo's or a broken file is read again", async () => {
    await listed(data, repo, now)
    await listed(data, repo, now + FRESH_MS)
    expect(called()).toHaveLength(2)
    await listed(data, repo, now)
    expect(called()).toHaveLength(3)
    await listed(data, "acme/other", now)
    expect(called()).toHaveLength(4)
    writeFileSync(cachePath(data), "{")
    await listed(data, repo, now)
    expect(called()).toHaveLength(5)
  })

  test("a takeover the kept list does not hold is read again, and one it holds or another repo's is not", async () => {
    const url = (n: number, slug = "Acme/Widget") => `https://github.com/${slug}/pull/${n}`
    await listed(data, repo, now)
    gh(`echo '${JSON.stringify(pulls(3))}'`)
    await listed(data, repo, now + 1, url(2))
    await listed(data, repo, now + 1, url(3, "acme/other"))
    expect(called()).toHaveLength(1)
    expect((await listed(data, repo, now + 1, url(3))).pulls).toEqual(pulls(3))
    expect(called()).toHaveLength(2)
    expect((await listed(data, repo, now + 2)).pulls).toEqual(pulls(3))
    expect(called()).toHaveLength(2)
  })

  test("a gh that fails throws its first line, and keeps nothing", async () => {
    gh(`echo "gh: run gh auth login" >&2; echo more >&2; exit 4`)
    await expect(listed(data, repo, now)).rejects.toThrow(/^gh: run gh auth login$/)
    expect(await Bun.file(cachePath(data)).exists()).toBe(false)
  })
})
