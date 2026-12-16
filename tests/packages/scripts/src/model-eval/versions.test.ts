import { afterAll, describe, expect, test } from "bun:test"
import { createHash } from "node:crypto"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import {
  loadConfig,
  loadSet,
  parsePins,
  resolveVersion,
} from "../../../../../packages/scripts/src/model-eval/versions"

const sha = (text: string) => createHash("sha256").update(text).digest("hex")
const root = mkdtempSync(join(tmpdir(), "model-eval-versions-"))
afterAll(() => rmSync(root, { force: true, recursive: true }))

const config = (box: string) => JSON.stringify({ box })
mkdirSync(join(root, "config/runner"), { recursive: true })
writeFileSync(join(root, "config/runner/v1.json"), config("v1-box"))
writeFileSync(join(root, "config/runner/v2.json"), config("v2-box"))
writeFileSync(join(root, "config/runner/v10.json"), config("v10-box"))

const set = (version: string, files: Record<string, string>, pinned = files) => {
  const dir = join(root, "sets/tools", version)
  mkdirSync(dir, { recursive: true })
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text)
  const manifest = JSON.stringify({
    files: Object.fromEntries(Object.entries(pinned).map(([name, text]) => [name, sha(text)])),
  })
  writeFileSync(join(dir, "manifest.json"), manifest)
  return manifest
}
const v1 = set("v1", { "items.jsonl": "one\n" })
const v2 = set("v2", { "items.jsonl": "two\n" })
set("v3", { "items.jsonl": "edited in place\n" }, { "items.jsonl": "three\n" })
set("v4", { "items.jsonl": "four\n", "notes.txt": "added by hand\n" }, { "items.jsonl": "four\n" })

describe("resolveVersion", () => {
  test("the latest is the highest number, not the last in text order", () => {
    expect(resolveVersion(["v1.json", "v10.json", "v2.json", "notes.md"])).toBe("v10")
    expect(resolveVersion(["v2", "v1"])).toBe("v2")
  })

  test("an explicit pin wins over the latest, and a pin that is not there throws", () => {
    expect(resolveVersion(["v1.json", "v2.json"], "v1")).toBe("v1")
    expect(() => resolveVersion(["v1.json"], "v4")).toThrow("v4")
    expect(() => resolveVersion([])).toThrow()
  })
})

describe("parsePins", () => {
  test("each --set reads suite@version", () => {
    expect(parsePins(["tools@v2", "speed@v1"])).toEqual({ speed: "v1", tools: "v2" })
    expect(() => parsePins(["tools"])).toThrow("tools")
  })
})

describe("loadConfig and loadSet", () => {
  test("the config's latest loads with its version and the hash of its bytes", async () => {
    const loaded = await loadConfig(root)
    expect(loaded.version).toBe("v10")
    expect(loaded.config.box).toBe("v10-box")
    expect(loaded.hash).toBe(sha(config("v10-box")))
    expect((await loadConfig(root, "v2")).config.box).toBe("v2-box")
  })

  test("a set pinned by --set loads that version and its manifest's hash", async () => {
    expect(await loadSet(root, "tools", "v1")).toMatchObject({ hash: sha(v1), version: "v1" })
    expect(await loadSet(root, "tools", "v2")).toMatchObject({ hash: sha(v2), version: "v2" })
  })

  test("a file that no longer matches its manifest refuses the set", async () => {
    await expect(loadSet(root, "tools", "v3")).rejects.toThrow("items.jsonl")
  })

  test("a file the manifest does not list refuses the set", async () => {
    await expect(loadSet(root, "tools")).rejects.toThrow("notes.txt")
  })
})
