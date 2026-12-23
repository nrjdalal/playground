import { expect, test } from "bun:test"
import { lstatSync, readlinkSync } from "node:fs"
import { dirname, join, normalize } from "node:path"

const ROOT = join(import.meta.dir, "..")
const SKILLS = "skills/zerostarter"

const tracked = Bun.spawnSync(["git", "-C", ROOT, "ls-files", "-z"])
  .stdout.toString()
  .split("\0")
  .filter(Boolean)

// every tracked file and folder, and each path again through a link that leads to it
const paths = new Set<string>()
for (const file of tracked) for (let at = file; at !== "."; at = dirname(at)) paths.add(at)
for (const link of tracked.filter((file) => lstatSync(join(ROOT, file)).isSymbolicLink())) {
  const target = normalize(join(dirname(link), readlinkSync(join(ROOT, link))))
  for (const path of [...paths])
    if (path.startsWith(`${target}/`)) paths.add(link + path.slice(target.length))
}

// what the repo ignores is built or made at run time, so a skill may name it
const ignored = (await Bun.file(join(ROOT, ".gitignore")).text())
  .split("\n")
  .filter((line) => line && !/^[#!]|[*?[]/.test(line))
  .map((line) => line.replace(/^\/|\/$/g, ""))
for (const path of ignored) paths.add(path)

// a skill names a path from the repo root or from any folder inside it, so the path's end is enough
const ends = new Set<string>()
for (const path of paths) {
  const parts = path.split("/")
  for (let i = 0; i < parts.length; i++) ends.add(parts.slice(i).join("/"))
}

// a word under one of these is a path whatever its ending, a folder with no last slash or a .py file included
const tops = new Set(tracked.map((file) => file.split("/")[0]!))

const scripts = new Set<string>()
for (const file of tracked.filter((f) => f === "package.json" || f.endsWith("/package.json"))) {
  const json = (await Bun.file(join(ROOT, file)).json()) as { scripts?: Record<string, string> }
  for (const name of Object.keys(json.scripts ?? {})) scripts.add(name)
}

// the skills-manager's Custom table, so custom and vendored are split by one rule
const custom = [
  ...(await Bun.file(join(ROOT, SKILLS, "README.md")).text())
    .split("<!-- skills:custom -->")[1]!
    .split("<!-- /skills:custom -->")[0]!
    .matchAll(/\]\(([\w-]+)\/SKILL\.md\)/g),
].map((match) => match[1]!)

// names the tree does not hold on purpose, each with why
const ALLOWED = new Map([
  ["web/next/src/lib/marketing/fonts.ts", "fonts: where a route-only font would live"],
  ["web/next/src/fonts/marketing/", "fonts: where a route-only font's files would live"],
])

const FILE = /\.(?:css|example|json|jsonc|md|mdx|mjs|sh|toml|ts|tsx|yaml|yml)$/
// a placeholder, a glob, a URL, a package name, a home or absolute path, git's own folder, built output or a sed expression
const NOT_A_REPO_PATH =
  /[<>*{}$…|=]|NNNN|\.\.\.|:\/\/|^[@~/-]|^s\/$|(?:^|\/)(?:\.git|\.next|dist|node_modules)(?:\/|$)/

const named = (text: string): { paths: string[]; scripts: string[] } => {
  const code = [...text.matchAll(/```[^\n]*\n([\s\S]*?)```|`([^`\n]+)`|\]\(([^)\s]+)\)/g)].map(
    (match) => match[1] ?? match[2] ?? match[3]!,
  )
  const words = code.flatMap((span) => span.split(/\s+/))
  return {
    paths: words
      .map((word) => word.replace(/^["'(]+|["'),.;]+$/g, "").replace(/(?:#|:\d).*$/, ""))
      .filter((word) => word.includes("/") && !NOT_A_REPO_PATH.test(word))
      .filter((word) => FILE.test(word) || word.endsWith("/") || tops.has(word.split("/")[0]!)),
    scripts: code.flatMap((span) =>
      [...span.matchAll(/\bbun run ([a-z][\w:-]*)(?![\w./-])/g)].map((match) => match[1]!),
    ),
  }
}

test("every repo path and bun run script a custom skill names exists", async () => {
  expect(custom.length).toBeGreaterThan(0)
  const missing: string[] = []
  for (const file of tracked) {
    const skill = file.startsWith(`${SKILLS}/`) ? file.split("/")[2]! : ""
    if (!custom.includes(skill) || !file.endsWith(".md")) continue
    const found = named(await Bun.file(join(ROOT, file)).text())
    for (const path of found.paths) {
      const bare = path.replace(/^(?:\.\.?\/)+|\/$/g, "")
      const known =
        ends.has(bare) ||
        ends.has(normalize(join(dirname(file), path)).replace(/\/$/, "")) ||
        ignored.some((entry) => bare.startsWith(`${entry}/`)) ||
        ALLOWED.has(path)
      if (!known) missing.push(`${file}: ${path}`)
    }
    for (const name of found.scripts)
      if (!scripts.has(name)) missing.push(`${file}: bun run ${name}`)
  }
  expect(missing).toEqual([])
})
