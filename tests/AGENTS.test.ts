import { describe, expect, test } from "bun:test"
import { dirname, join } from "node:path"

const ROOT = join(import.meta.dir, "..")

// Claude Code loads it when a session reads a file its paths name, so a dashboard rule's line costs no other session's start.
const RULES = ".claude/rules/dashboard.md"
const textOf = (file: string) => Bun.file(join(ROOT, file)).text()

// AGENTS.md plus every file it imports, in chars: what every session loads before its first turn, set at 21,670 plus 5% once the dashboard section moved to RULES.
const BUDGET = 22_750

// The test goes red at this share of BUDGET, which keeps 3% of it free for PRs that pass alone and merge together.
const MARGIN = 0.97

// Every ALWAYS rule by its first five words: each keeps its line in AGENTS.md, which loads into every session, or a dashboard rule in RULES, while a dashboard rule's full text stays in its topic file.
const ALWAYS = [
  "Do every change in its",
  "Settle a new or altered",
  "Point local database work at",
  "Keep documentation in sync with",
  "When code, a convention, a",
  "Make the smallest change that",
  "Before you build a form,",
  "Use `@/` for imports, if",
  "Put every test under the",
  "Put a new build or",
  "TypeScript under Bun for every",
  "Prefer a Bun-native API when",
  "Keep enumerable lists alphabetical (A→Z),",
  "Version every root `catalog` entry",
  "Follow the `design` skill for",
  "For any frontend or UI",
  "Write repo text (docs, skills,",
  "Call the Skill tool with",
  "Land everything you learn in",
  "Track Playground's work as GitHub",
  "Keep app copy generic, so anyone",
  "In every comment and review",
  "File a new Linear ticket",
  "Keep Playground out of every",
  "Send every link in a",
  "Load [playbook](./extensions/core/skills/playbook/SKILL.md) when you are",
  "Signal only processes you started;",
  "Start it (`bun run dev`)",
  "Serve first run's setup with",
  "A person's stack reads their",
  "Keep it on loopback: the",
  "Stop `bun run dev` before",
  "Keep the dashboard on the",
  "Keep the `claude_*` tables (`packages/db/src/schema/claude.ts`:",
  "Read an organisation's own values",
  "Route every herdr call through",
  "Count a session record as",
  "Run the System panel's commands",
  "Send anything to a session",
  "Send a herdr session (herdr.md)",
  "Reach the session the dashboard",
  "Keep a message's files in",
  "Render text from a session's",
  "Send a message from the",
  "Guard every dashboard write with",
  "Test a dashboard write on",
  "Verify dashboard work with `bun",
  "Keep the dashboard map current.",
]

// An import as AGENTS.md writes one: a line that is only `@` and a path, read relative to the file that holds it, outside a code fence.
const importsOf = (text: string): string[] => {
  let fenced = false
  return text.split("\n").flatMap((line) => {
    if (line.trimStart().startsWith("```")) fenced = !fenced
    const path = !fenced && /^@(\S+)$/.exec(line)?.[1]
    return path ? [path] : []
  })
}

// AGENTS.md and every file it imports, its imports' imports included, as Claude Code loads them.
async function loaded(file: string, seen = new Set<string>()): Promise<string[]> {
  if (seen.has(file)) return []
  seen.add(file)
  const text = await Bun.file(file).text()
  const nested = await Promise.all(
    importsOf(text).map((path) => loaded(join(dirname(file), path), seen)),
  )
  return [text, ...nested.flat()]
}

describe("AGENTS.md", () => {
  test("every @ import resolves to a file", async () => {
    const missing: string[] = []
    for (const path of importsOf(await Bun.file(join(ROOT, "AGENTS.md")).text()))
      if (!(await Bun.file(join(ROOT, path)).exists())) missing.push(path)
    expect(missing).toEqual([])
  })

  // A topic file holds dashboard rules with no ALWAYS line too, so each is reached by a pointer naming when to read it.
  test("every dashboard topic file is reached by a pointer", async () => {
    const text = await textOf(RULES)
    const topics = [...new Bun.Glob(".agents/dashboard/*.md").scanSync({ cwd: ROOT, dot: true })]
    expect(topics.length).toBeGreaterThan(0)
    expect(
      topics.filter((file) => !text.includes(`read \`${file}\` before you change`)).sort(),
    ).toEqual([])
  })

  // A rule no topic file opens binds every session, so RULES, which most sessions never load, is no home for it.
  test("every ALWAYS rule keeps its line in AGENTS.md, a dashboard rule there or in the dashboard's rule file", async () => {
    const every = await textOf("AGENTS.md")
    const either = every + (await textOf(RULES))
    const topics = [...new Bun.Glob(".agents/dashboard/*.md").scanSync({ cwd: ROOT, dot: true })]
    const dashboard = await Promise.all(topics.map((file) => Bun.file(join(ROOT, file)).text()))
    const heads = dashboard.flatMap((topic) =>
      [...topic.matchAll(/^- ALWAYS: (\S+(?: \S+){0,4})/gm)].map((match) => match[1]),
    )
    expect(
      [...new Set([...ALWAYS, ...heads])].filter(
        (head) => !(heads.includes(head) ? either : every).includes(`- ALWAYS: ${head}`),
      ),
    ).toEqual([])
  })

  // Claude Code matches paths from the worktree the session started in, so a session that reads another checkout's file, or only runs the stack, reaches RULES by this line alone.
  test("the dashboard's rule file loads on the dashboard's folders, and AGENTS.md points every other session to it", async () => {
    const front = /^---\npaths:\n((?:  - "[^"]+"\n)+)---\n/.exec(await textOf(RULES))?.[1]
    const paths = [...(front ?? "").matchAll(/"([^"]+)"/g)].map((match) => match[1])
    expect(paths).toEqual(["api/hono/**", "packages/db/**", "web/next/**"])
    const pointer = (await textOf("AGENTS.md"))
      .split("\n")
      .find((line) =>
        line.startsWith(`- Read \`${RULES}\` before you change or review a file under`),
      )
    for (const path of paths) expect(pointer).toContain(`\`${path.replace("**", "")}\``)
    expect(pointer).toContain("in whichever checkout it is")
    expect(pointer).toContain("before you run `bun run dev`")
  })

  test("AGENTS.md keeps the two rules that bind a session which opens no dashboard file", async () => {
    const text = await textOf("AGENTS.md")
    expect(text).toContain("\n- ALWAYS: Start it (`bun run dev`) as a process of a herdr pane")
    expect(text).toContain("\n- ALWAYS: Stop `bun run dev` before running")
  })

  // A dashboard rule's line in RULES sits under its topic's pointer, indented or not, until the next heading, and that topic file still holds the rule whole.
  test("every dashboard ALWAYS line opens a rule its topic file holds", async () => {
    const lost: string[] = []
    let topic = ""
    for (const line of (await textOf(RULES)).split("\n")) {
      if (line.startsWith("#")) topic = ""
      topic = /read `(\.agents\/dashboard\/[^`]+)` before you change/.exec(line)?.[1] ?? topic
      const head = /^\s*- ALWAYS: (\S+(?: \S+){0,4})/.exec(line)?.[1]
      if (!head || !topic) continue
      if (!(await Bun.file(join(ROOT, topic)).text()).includes(`- ALWAYS: ${head}`))
        lost.push(`${topic}: ${head}`)
    }
    expect(lost).toEqual([])
  })

  test("AGENTS.md and its imports load under MARGIN of BUDGET chars", async () => {
    const size = (await loaded(join(ROOT, "AGENTS.md"))).join("").length
    const limit = Math.floor(BUDGET * MARGIN)
    const topics = [".agents/*.md", ".agents/dashboard/*.md"]
      .flatMap((pattern) => [...new Bun.Glob(pattern).scanSync({ cwd: ROOT })])
      .sort()
    expect(
      size < limit
        ? ""
        : `AGENTS.md and its imports load ${size} chars, at or over ${limit}, ${MARGIN * 100}% of BUDGET ${BUDGET}: move reference out of AGENTS.md into the topic file it belongs to (${topics.join(", ")}), leaving a pointer`,
    ).toBe("")
  })

  // Claude Code's guide asks for a CLAUDE.md under 200 lines, since a longer one is followed less well.
  test("AGENTS.md stays under 200 lines", async () => {
    const lines = (await Bun.file(join(ROOT, "AGENTS.md")).text()).trimEnd().split("\n").length
    expect(
      lines < 200
        ? ""
        : `AGENTS.md holds ${lines} lines: move detail into the file its line points to, leaving the line and its pointer`,
    ).toBe("")
  })

  test("every hook .claude/settings.json registers has its section in scripts/hooks/README.md (#2242)", async () => {
    const settings = await Bun.file(join(ROOT, ".claude/settings.json")).text()
    const hooks = [
      ...new Set(
        [...settings.matchAll(/scripts\/hooks\/(?:bundled\/)?([a-z0-9-]+)\.[jt]s/g)].map(
          (m) => m[1],
        ),
      ),
    ]
    const readme = await textOf("scripts/hooks/README.md")
    expect(hooks.length).toBeGreaterThan(10)
    expect(hooks).toContain("guards")
    expect(hooks.filter((hook) => !readme.includes(`\n## ${hook}\n`))).toEqual([])
  })

  // Shipping step 1's body and pre-review pass live in .agents/shipping.md (#2514), which step 1 points to at both moments.
  test("Shipping step 1 points to .agents/shipping.md before the body and before the review's round 1 (#2514)", async () => {
    expect(await Bun.file(join(ROOT, "AGENTS.md")).text()).toContain(
      "Read [.agents/shipping.md](./.agents/shipping.md) before you write its body and again before the review's round 1",
    )
  })

  test("Shipping step 1 settles docs, skills and the body before the review's round 1 (#2205)", async () => {
    expect(await Bun.file(join(ROOT, ".agents/shipping.md")).text()).toContain(
      "settle in your own pass what a round should never spend its turn on",
    )
  })

  test("the tracking rule files an org's or a person's work in that extension's repo (PG-83)", async () => {
    const text = await Bun.file(join(ROOT, "AGENTS.md")).text()
    const lines = text.split("\n")
    const at = lines.findIndex((l) => l.includes("Track Playground's work as GitHub issues"))
    expect(at).toBeGreaterThan(-1)
    const line = `${lines[at]}\n${lines[at + 1]}`
    expect(line).toContain(
      "The repo tracks the factory's own work alone, since an org's work goes in that org's extension repo and a person's in their login extension",
    )
    expect(line).toContain("[ADR 0016]")
  })

  test("CLAUDE.md is AGENTS.md, so both load the same rules", async () => {
    expect(await Bun.file(join(ROOT, "CLAUDE.md")).text()).toBe(
      await Bun.file(join(ROOT, "AGENTS.md")).text(),
    )
  })

  test("a canary merge runs the changed-term grep for what the incoming commits changed, with its measured case", async () => {
    const lines = (await Bun.file(join(ROOT, ".agents/shipping.md")).text()).split("\n")
    const at = lines.findIndex((l) => l.includes("After you merge `canary` into the branch"))
    const line = `${lines[at]}\n${lines[at + 1]}`
    expect(
      lines.filter((l) => l.includes("After you merge `canary` into the branch")),
    ).toHaveLength(1)
    expect(lines[at - 1]).toContain(
      "run the changed-term grep for each term whose meaning the diff changes",
    )
    expect(line).toContain("`git log -p HEAD^1..HEAD^2` while the merge commit is `HEAD`")
    expect(line).toContain("the PR's own changed docs")
    expect(line).toContain("before you ask for the next round")
    expect(line).toContain("two docs-only rounds")
    expect(line).toContain(
      "done when no line of the PR's docs describes a meaning those commits changed",
    )
  })
})
