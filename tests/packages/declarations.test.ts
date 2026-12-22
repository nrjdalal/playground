import { describe, expect, test } from "bun:test"
import { existsSync } from "node:fs"
import { readdir } from "node:fs/promises"
import { join } from "node:path"

const ROOT = join(import.meta.dir, "../..")
const PACKAGES = join(ROOT, "packages")

// The package a specifier names: `zod/v4/core` is `zod`, `@packages/env/auth` is `@packages/env`.
const packageNameOf = (specifier: string): string => {
  const [head, second] = specifier.split("/")
  return head?.startsWith("@") && second ? `${head}/${second}` : (head ?? "")
}

// Every package a text imports by name, from `from "x"`, `import "x"` and `import("x")` in either quote, with a relative path and a `node:` one left out.
const importedPackages = (text: string): string[] => {
  const names: string[] = []
  for (const match of text.matchAll(/\b(?:from|import)\s*\(?\s*(["'])([^"'\n]+)\1/g)) {
    const specifier = match[2]
    if (!specifier) continue
    if (specifier.startsWith("node:") || /^\.{1,2}(?:[/]|$)/.test(specifier)) continue
    names.push(packageNameOf(specifier))
  }
  return [...new Set(names)].sort()
}

type Manifest = {
  dependencies?: Record<string, string>
  exports?: unknown
  name?: string
  peerDependencies?: Record<string, string>
  types?: unknown
}

// The type paths a manifest exports under dist: its own `types`, and every `types` inside `exports`.
const distTypes = (manifest: Pick<Manifest, "exports" | "types">): string[] => {
  const found: string[] = []
  const walk = (value: unknown, key?: string): void => {
    if (typeof value === "string") {
      if (key === "types" && value.startsWith("./dist/")) found.push(value)
      return
    }
    if (typeof value !== "object" || value === null) return
    for (const [child, entry] of Object.entries(value)) walk(entry, child)
  }
  walk(manifest.types, "types")
  walk(manifest.exports)
  return found
}

const manifests = async (): Promise<{ dir: string; pkg: Manifest }[]> => {
  const rows: { dir: string; pkg: Manifest }[] = []
  for (const entry of await readdir(PACKAGES, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue
    const file = join(PACKAGES, entry.name, "package.json")
    if (!(await Bun.file(file).exists())) continue
    rows.push({ dir: join("packages", entry.name), pkg: (await Bun.file(file).json()) as Manifest })
  }
  return rows.sort((a, b) => a.dir.localeCompare(b.dir))
}

// Each package whose declarations import a package its own manifest does not list, plus each one that should have declarations and has none.
const unlistedImports = async (): Promise<string[]> => {
  const gaps: string[] = []
  for (const { dir, pkg } of await manifests()) {
    const name = pkg.name ?? dir
    if (distTypes(pkg).length === 0) continue
    const dist = join(ROOT, dir, "dist")
    const files = existsSync(dist) ? [...new Bun.Glob("**/*.d.mts").scanSync(dist)].sort() : []
    if (files.length === 0) {
      gaps.push(`${name} has no built declarations under dist`)
      continue
    }
    const listed = new Set([
      ...Object.keys(pkg.dependencies ?? {}),
      ...Object.keys(pkg.peerDependencies ?? {}),
    ])
    for (const file of files) {
      for (const imported of importedPackages(await Bun.file(join(dist, file)).text())) {
        if (imported === name || listed.has(imported)) continue
        gaps.push(`${name} imports ${imported}`)
      }
    }
  }
  return [...new Set(gaps)].sort()
}

describe("a workspace package's built declarations", () => {
  test("import only packages its own package.json lists", async () => {
    expect(await unlistedImports()).toEqual([])
  })

  test("reads each import form, a subpath, a scoped package, a relative path and a node: one", () => {
    const text = [
      `import "zod"`,
      `import { z } from "zod"`,
      `import z from 'zod'`,
      `import type { Schema } from "@packages/env/auth"`,
      `export * from "drizzle-orm/expressions"`,
      `const lazy = await import("better-auth")`,
      `import { join } from "node:path"`,
      `import { org } from "./org.mjs"`,
      `import { org } from "../config/src/org"`,
    ].join("\n")
    expect(importedPackages(text)).toEqual(["@packages/env", "better-auth", "drizzle-orm", "zod"])
  })
})
