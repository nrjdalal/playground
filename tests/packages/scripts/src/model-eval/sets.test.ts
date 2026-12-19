import { afterAll, describe, expect, test } from "bun:test"
import { createHash } from "node:crypto"
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import {
  readTree,
  SPEED_SHAPE,
  speedFiles,
  toolsFiles,
  writeSet,
} from "../../../../../packages/scripts/src/model-eval/sets"
import type { ToolItem, ToolSchema } from "../../../../../packages/scripts/src/model-eval/tools"
import { loadSet } from "../../../../../packages/scripts/src/model-eval/versions"

const temp = mkdtempSync(join(tmpdir(), "model-eval-sets-"))
afterAll(() => rmSync(temp, { force: true, recursive: true }))
const fresh = (name: string) => mkdtempSync(join(temp, `${name}-`))
const sha256 = (text: string) => createHash("sha256").update(text).digest("hex")

const git = (cwd: string, ...args: string[]) => {
  const ran = Bun.spawnSync(["git", "-c", "commit.gpgsign=false", ...args], {
    cwd,
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "t",
      GIT_AUTHOR_EMAIL: "t@t",
      GIT_COMMITTER_NAME: "t",
      GIT_COMMITTER_EMAIL: "t@t",
    },
  })
  if (ran.exitCode !== 0) throw new Error(ran.stderr.toString())
  return ran.stdout.toString().trim()
}

// A made-up repo: two commits, so a read at the first sha shows the tree as it was then.
const repo = fresh("repo")
git(repo, "init", "-q")
writeFileSync(join(repo, "a.ts"), "export const a = 1\n".repeat(40))
writeFileSync(join(repo, "b.md"), "# b\n\nmade-up prose\n".repeat(30))
writeFileSync(join(repo, "logo.png"), "\u0089PNG not text")
git(repo, "add", ".")
git(repo, "commit", "-q", "-m", "one")
const first = git(repo, "rev-parse", "HEAD")
writeFileSync(join(repo, "a.ts"), "changed after the pin\n")
git(repo, "commit", "-q", "-am", "two")

const small = { bookChars: 300, chars: 40, outputTokens: 16, prompts: 2, runs: 3 }

const tools: ToolSchema[] = [
  {
    name: "Read",
    parameters: {
      properties: { file_path: { type: "string" }, limit: { type: "integer" } },
      required: ["file_path"],
      type: "object",
    },
  },
  {
    name: "Edit",
    parameters: {
      properties: {
        file_path: { type: "string" },
        new_string: { type: "string" },
        old_string: { type: "string" },
      },
      required: ["file_path", "old_string", "new_string"],
      type: "object",
    },
  },
]
const simple: ToolItem = {
  bucket: "simple",
  expect: [{ args: { file_path: ["/repo/a.ts"], limit: [null, 20] }, name: "Read" }],
  id: "simple-1",
  messages: [{ content: "Show me the top of /repo/a.ts", role: "user" }],
}
const multi: ToolItem = {
  bucket: "multi_turn",
  expect: [
    { args: { file_path: ["/repo/a.ts"] }, name: "Read" },
    {
      args: {
        file_path: ["/repo/a.ts"],
        new_string: ["const b = 2"],
        old_string: [{ $any: true }, "const a = 1"],
      },
      name: "Edit",
    },
  ],
  files: { "/repo/a.ts": "const a = 1\n" },
  final: { "/repo/a.ts": "const b = 2\n" },
  id: "multi-1",
  messages: [{ content: "Rename a to b in /repo/a.ts and set it to 2", role: "user" }],
}
const irrelevant: ToolItem = {
  bucket: "irrelevance",
  expect: [],
  id: "irrelevance-1",
  messages: [{ content: "What is a monorepo, in one line?", role: "user" }],
}

describe("readTree", () => {
  test("reads each tracked text file as it was at the sha, in path order", async () => {
    const sources = await readTree(repo, first)
    expect(sources.map((one) => one.path)).toEqual(["a.ts", "b.md"])
    expect(sources[0]!.text).toBe("export const a = 1\n".repeat(40))
  })
})

describe("speedFiles", () => {
  test("writes runs prompt files of distinct prompts, one piece each, and a book", async () => {
    const files = speedFiles(await readTree(repo, first), small)
    expect(Object.keys(files).sort()).toEqual([
      "book.txt",
      "decode-2k-r0.jsonl",
      "decode-2k-r1.jsonl",
      "decode-2k-r2.jsonl",
    ])
    const prompts = ["r0", "r1", "r2"].flatMap((r) =>
      files[`decode-2k-${r}.jsonl`]!.trimEnd()
        .split("\n")
        .map((line) => JSON.parse(line) as { output_tokens: number; prompt: string }),
    )
    expect(prompts).toHaveLength(6)
    expect(new Set(prompts.map((one) => one.prompt)).size).toBe(6)
    expect(prompts.every((one) => one.output_tokens === 16)).toBe(true)
    // each prompt is one 40-character piece under a short header naming where it was cut
    expect(prompts.every((one) => one.prompt.length > 40 && one.prompt.length < 40 + 120)).toBe(
      true,
    )
    expect(files["book.txt"]).toHaveLength(300)
  })

  test("the default shape gives each prompt file at least the largest cell's 64 prompts", () => {
    expect(SPEED_SHAPE.prompts).toBeGreaterThanOrEqual(64)
    const big = [
      {
        path: "big.ts",
        text: "x".repeat(SPEED_SHAPE.chars * SPEED_SHAPE.prompts * SPEED_SHAPE.runs),
      },
    ]
    const files = speedFiles(big)
    for (let r = 0; r < SPEED_SHAPE.runs; r++)
      expect(files[`decode-2k-r${r}.jsonl`]!.trimEnd().split("\n")).toHaveLength(
        SPEED_SHAPE.prompts,
      )
  })

  test("a tree too small for every prompt is refused, naming both counts", () => {
    expect(() => speedFiles([{ path: "a.ts", text: "x".repeat(100) }], small)).toThrow(/2 .*6/)
  })
})

describe("toolsFiles", () => {
  test("writes the schemas and one line per item once each item's expected path grades pass", async () => {
    const files = await toolsFiles({ items: [simple, multi, irrelevant], tools })
    expect(JSON.parse(files["tools.json"]!)).toEqual(tools)
    expect(
      files["items.jsonl"]!.trimEnd()
        .split("\n")
        .map((line) => JSON.parse(line).id),
    ).toEqual(["simple-1", "multi-1", "irrelevance-1"])
  })

  test("an item the grader cannot pass is refused, naming it", async () => {
    const noTool = { ...simple, expect: [{ args: { path: ["/a"] }, name: "Glob" }], id: "no-tool" }
    const offSchema = {
      ...simple,
      expect: [{ args: { file_path: [7] }, name: "Read" }],
      id: "off-schema",
    }
    const wrongFinal = { ...multi, final: { "/repo/a.ts": "never\n" }, id: "wrong-final" }
    for (const item of [noTool, offSchema, wrongFinal])
      await expect(toolsFiles({ items: [item], tools })).rejects.toThrow(item.id)
  })

  test("two items with one id are refused", async () => {
    await expect(toolsFiles({ items: [simple, simple], tools })).rejects.toThrow("simple-1")
  })
})

describe("writeSet", () => {
  test("writes v1 with a manifest naming its source and each file's sha256, which loadSet reads", async () => {
    const root = fresh("root")
    const files = { "a.txt": "one\n", "b.txt": "two\n" }
    expect(await writeSet(root, "speed", files, { sha: first })).toMatchObject({
      version: "v1",
      wrote: true,
    })
    const manifest = JSON.parse(readFileSync(join(root, "sets/speed/v1/manifest.json"), "utf8"))
    expect(manifest).toEqual({
      files: { "a.txt": sha256("one\n"), "b.txt": sha256("two\n") },
      source: { sha: first },
    })
    expect((await loadSet(root, "speed")).version).toBe("v1")
  })

  test("the same files again write nothing, and changed files write the next version beside it", async () => {
    const root = fresh("root")
    await writeSet(root, "tools", { "a.txt": "one\n" }, { sha: first })
    expect(await writeSet(root, "tools", { "a.txt": "one\n" }, { sha: first })).toMatchObject({
      version: "v1",
      wrote: false,
    })
    expect(await writeSet(root, "tools", { "a.txt": "two\n" }, { sha: first })).toMatchObject({
      version: "v2",
      wrote: true,
    })
    expect(readdirSync(join(root, "sets/tools")).sort()).toEqual(["v1", "v2"])
    expect(readFileSync(join(root, "sets/tools/v1/a.txt"), "utf8")).toBe("one\n")
  })

  test("two builds at one sha, in two roots, write the same bytes", async () => {
    const build = async () => {
      const root = fresh("root")
      await writeSet(root, "speed", speedFiles(await readTree(repo, first), small), { sha: first })
      const dir = join(root, "sets/speed/v1")
      return Object.fromEntries(
        readdirSync(dir).map((name) => [name, readFileSync(join(dir, name), "utf8")]),
      )
    }
    expect(await build()).toEqual(await build())
  })
})
