import { describe, expect, test } from "bun:test"
import { readFileSync, readdirSync, readlinkSync } from "node:fs"
import { dirname, join, normalize } from "node:path"

const ROOT = join(import.meta.dir, "../../..")
const SKILLS = "skills/zerostarter"
const ROOTS = [
  ".agents",
  ".github",
  "api",
  "docs",
  "extensions",
  "packages",
  "scripts",
  "skills",
  "tests",
  "web",
]

const git = (args: string[]) =>
  Bun.spawnSync(["git", ...args], { cwd: ROOT, stdout: "pipe" })
    .stdout.toString()
    .split("\n")
    .filter(Boolean)

const tracked = git(["ls-files"])
const links = new Map(
  git(["ls-files", "-s"])
    .filter((row) => row.startsWith("120000 "))
    .map((row) => row.split("\t")[1]!)
    .map((link) => [link, normalize(join(dirname(link), readlinkSync(join(ROOT, link))))]),
)
const files = new Set(tracked)
const dirs = new Set(
  tracked.flatMap((f) =>
    f
      .split("/")
      .slice(0, -1)
      .map((_, i, parts) => parts.slice(0, i + 1).join("/")),
  ),
)

const exists = (path: string): boolean => {
  const clean = normalize(path).replace(/\/$/, "")
  for (const [link, target] of links)
    if (clean.startsWith(`${link}/`)) return exists(target + clean.slice(link.length))
  return files.has(clean) || dirs.has(clean)
}

const scriptsOf = (dir: string): Set<string> =>
  new Set(
    Object.keys(JSON.parse(readFileSync(join(ROOT, dir, "package.json"), "utf8")).scripts ?? {}),
  )

// A vendored skill names a bare tool as its source and is copied as is, so only the custom ones are read (skills-manager's isVendored).
const custom = readdirSync(join(ROOT, SKILLS), { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name)
  .filter((name) => {
    const source =
      /^source:\s*(\S+)$/m.exec(readFileSync(join(ROOT, SKILLS, name, "SKILL.md"), "utf8"))?.[1] ??
      ""
    return source.includes("/") || source === "local"
  })
  .sort()

const docs = tracked.filter(
  (f) => custom.some((name) => f.startsWith(`${SKILLS}/${name}/`)) && f.endsWith(".md"),
)

// Two skill lines name a path that is not one of the repo's, each kept by its file for its reason.
const NOT_REPO_PATHS = new Set([
  "skills/zerostarter/design/SKILL.md docs/copy-as-markdown.tsx", // under web/next/src/components/, as the line's folder list says
  "skills/zerostarter/design/SKILL.md docs/sidebar.tsx", // under web/next/src/components/, as the line's folder list says
  "skills/zerostarter/fonts/SKILL.md web/next/src/fonts/marketing/", // where an author-only font would go, named as an example
  "skills/zerostarter/fonts/SKILL.md web/next/src/lib/marketing/fonts.ts", // the same example's module
])

type Claim = { at: string; claim: string }
type Script = Claim & { cwd: string; script: string }

const claims = (file: string): { paths: Claim[]; scripts: Script[] } => {
  const paths: Claim[] = []
  const scripts: Script[] = []
  readFileSync(join(ROOT, file), "utf8")
    .split("\n")
    .forEach((line, i) => {
      const at = `${file}:${i + 1}`
      for (const [, target] of line.replace(/`[^`]*`/g, "").matchAll(/\]\(([^)\s]+)\)/g)) {
        const path = target!.split("#")[0]!
        if (path && !/^[a-z]+:/.test(path) && !/[*<>{}$]/.test(path))
          paths.push({ at, claim: normalize(join(dirname(file), path)) })
      }
      for (const [, raw] of line
        .replace(/\]\([^)\s]+\)/g, "]")
        .matchAll(/(?:^|[\s"'=(`[])((?:[\w.@[\]-]+\/)+[\w.@[\]*<>{}$-]*)/g)) {
        const path = raw!.replace(/[.,;:)]+$/, "")
        if (ROOTS.some((r) => path.startsWith(`${r}/`)) && !/[*<>{}$]/.test(path))
          paths.push({ at, claim: path })
      }
      for (const [, cwd, script] of line.matchAll(
        /bun run (?:--cwd[ =](<[^>]*>|\S+) )?(?:--[\w-]+ )*(\w[\w:.-]*)/g,
      ))
        if (!/\.(ts|js)$/.test(script!))
          scripts.push({
            at,
            claim: `bun run ${script}`,
            cwd: cwd?.replace(/\/$/, "") ?? ".",
            script: script!,
          })
    })
  return { paths, scripts }
}

// A path git ignores is made at run time (`.next/`, `.turbo/`), so the tree never holds it.
const ignored = (paths: string[]): Set<string> =>
  new Set(
    Bun.spawnSync(["git", "check-ignore", "--no-index", "--stdin"], {
      cwd: ROOT,
      stdin: Buffer.from(paths.flatMap((p) => [p, `${p}/`]).join("\n")),
      stdout: "pipe",
    })
      .stdout.toString()
      .split("\n")
      .map((p) => p.replace(/\/$/, "")),
  )

describe("every custom skill names only what the repo has (#3544)", () => {
  test("the custom skills are read, and the vendored ones left out", () => {
    expect(custom).toContain("dev")
    expect(custom).not.toContain("portless")
    expect(docs.length).toBeGreaterThan(custom.length - 1)
  })

  test("every repo path a custom skill names is a tracked file or folder", () => {
    const missing = docs
      .flatMap((f) => claims(f).paths)
      .filter(
        ({ at, claim }) => !exists(claim) && !NOT_REPO_PATHS.has(`${at.split(":")[0]} ${claim}`),
      )
    const made = ignored(missing.map(({ claim }) => claim))
    expect(
      missing
        .filter(({ claim }) => !made.has(claim.replace(/\/$/, "")))
        .map(({ at, claim }) => `${at} ${claim}`),
    ).toEqual([])
  })

  test("every `bun run <script>` a custom skill names is a script in its package.json", () => {
    const missing = docs
      .flatMap((f) => claims(f).scripts)
      .filter(
        ({ cwd, script }) => !scriptsOf(files.has(`${cwd}/package.json`) ? cwd : ".").has(script),
      )
    expect(missing.map(({ at, claim }) => `${at} ${claim}`)).toEqual([])
  })
})
