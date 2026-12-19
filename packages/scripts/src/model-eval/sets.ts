import { createHash } from "node:crypto"
import { mkdir, readdir } from "node:fs/promises"
import { join } from "node:path"

import { type AssistantTurn, isAny, runItem, type ToolItem, type ToolSchema } from "./tools"
import { resolveVersion } from "./versions"

export type Source = { path: string; text: string }

// the long text's characters, characters a prompt (about 2K tokens, measured), output tokens a prompt, prompts a file, and prompt files (r0 the warm-up)
export type SpeedShape = {
  bookChars: number
  chars: number
  outputTokens: number
  prompts: number
  runs: number
}

export const SPEED_SHAPE: SpeedShape = {
  bookChars: 640_000,
  chars: 7_000,
  outputTokens: 1_024,
  prompts: 64,
  runs: 6,
}

// the repo's own text: code and prose, all of it public
const TEXT = /\.(md|mdx|ts|tsx)$/

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex")

// Each tracked text file as it was at sha, in path order: regular files only, read in one git cat-file batch.
export const readTree = async (repo: string, sha: string): Promise<Source[]> => {
  const listed = Bun.spawnSync(["git", "-C", repo, "ls-tree", "-r", "-z", sha])
  if (listed.exitCode !== 0)
    throw new Error(`git ls-tree ${sha}: ${listed.stderr.toString().trim()}`)
  const paths = listed.stdout
    .toString()
    .split("\0")
    .flatMap((entry) => {
      const [meta, path] = entry.split("\t")
      return /^100(644|755) blob /.test(meta ?? "") &&
        path &&
        !path.includes("\n") &&
        TEXT.test(path)
        ? [path]
        : []
    })
    .sort()
  const batch = Bun.spawnSync(["git", "-C", repo, "cat-file", "--batch"], {
    stdin: new TextEncoder().encode(paths.map((path) => `${sha}:${path}\n`).join("")),
  })
  if (batch.exitCode !== 0) throw new Error(`git cat-file: ${batch.stderr.toString().trim()}`)
  const bytes = batch.stdout
  const decoder = new TextDecoder()
  const sources: Source[] = []
  let at = 0
  for (const path of paths) {
    const end = bytes.indexOf(10, at)
    const size = Number(decoder.decode(bytes.subarray(at, end)).split(" ")[2])
    sources.push({ path, text: decoder.decode(bytes.subarray(end + 1, end + 1 + size)) })
    at = end + 1 + size + 1
  }
  return sources
}

// Pure: the speed set's files: runs prompt files of prompts distinct pieces each, picked evenly across the whole tree, and the long text.
export const speedFiles = (sources: Source[], shape = SPEED_SHAPE): Record<string, string> => {
  const pieces = sources.flatMap(({ path, text }) => {
    const chars = Array.from(text)
    return Array.from({ length: Math.floor(chars.length / shape.chars) }, (_, at) => ({
      path,
      start: at * shape.chars,
      text: chars.slice(at * shape.chars, (at + 1) * shape.chars).join(""),
    }))
  })
  const need = shape.prompts * shape.runs
  if (pieces.length < need)
    throw new Error(
      `the tree holds ${pieces.length} pieces of ${shape.chars} characters, and the set needs ${need}`,
    )
  const lines: string[][] = Array.from({ length: shape.runs }, () => [])
  for (let k = 0; k < need; k++) {
    const piece = pieces[Math.floor((k * pieces.length) / need)]!
    // the header names each piece's file and offset, so two prompts part within their first line, sharing at most that line's opening
    const prompt = `Explain what this excerpt of ${piece.path} (from character ${piece.start}) does, part by part.\n\n${piece.text}`
    lines[k % shape.runs]!.push(JSON.stringify({ output_tokens: shape.outputTokens, prompt }))
  }
  let book = ""
  let count = 0
  for (const { path, text } of sources) {
    for (const char of `\n\n${path}\n\n${text}`) {
      if (count === shape.bookChars) break
      book += char
      count++
    }
    if (count === shape.bookChars) break
  }
  if (count < shape.bookChars)
    throw new Error(`the tree holds ${count} characters, and the book needs ${shape.bookChars}`)
  return {
    "book.txt": book,
    ...Object.fromEntries(lines.map((run, r) => [`decode-2k-r${r}.jsonl`, `${run.join("\n")}\n`])),
  }
}

// An assistant that makes exactly the item's expected calls, from each argument's first allowed value but null and any: one turn for a single-turn item, one call a turn for a multi-turn one, then an answer.
const goldAsk = (item: ToolItem) => {
  const calls = item.expect.map(({ args, name }, at) => ({
    function: {
      arguments: JSON.stringify(
        Object.fromEntries(
          Object.entries(args).flatMap(([key, allowed]) => {
            const value = allowed.find((one) => one !== null && !isAny(one))
            return value === undefined ? [] : [[key, value]]
          }),
        ),
      ),
      name,
    },
    id: `gold-${at}`,
  }))
  const turns: AssistantTurn[] =
    item.bucket === "multi_turn"
      ? calls.map((call) => ({ content: null, tool_calls: [call] }))
      : [calls.length ? { content: null, tool_calls: calls } : { content: "answered" }]
  let next = 0
  return async () => turns[next++] ?? { content: "done" }
}

// The tools set's files, once every item's expected path grades pass under the runner's own grader.
export const toolsFiles = async (source: {
  items: ToolItem[]
  tools: ToolSchema[]
}): Promise<Record<string, string>> => {
  const seen = new Set<string>()
  for (const item of source.items) {
    if (seen.has(item.id)) throw new Error(`${item.id} is the id of two items`)
    seen.add(item.id)
    const run = await runItem(item, source.tools, goldAsk(item), item.expect.length + 1)
    if (run.outcome !== "pass")
      throw new Error(`${item.id}'s expected path grades ${run.outcome}: ${run.why}`)
  }
  return {
    "items.jsonl": `${source.items.map((item) => JSON.stringify(item)).join("\n")}\n`,
    "tools.json": `${JSON.stringify(source.tools, null, 2)}\n`,
  }
}

// Writes files as the suite's next version with a manifest of their sha256s and source; files the latest version already holds write nothing.
export const writeSet = async (
  root: string,
  suite: string,
  files: Record<string, string>,
  source: Record<string, string>,
): Promise<{ path: string; version: string; wrote: boolean }> => {
  const dir = join(root, "sets", suite)
  await mkdir(dir, { recursive: true })
  const hashes = Object.fromEntries(
    Object.keys(files)
      .sort()
      .map((name) => [name, sha256(files[name]!)]),
  )
  const names = await readdir(dir)
  const latest = names.some((name) => /^v\d+$/.test(name)) ? resolveVersion(names) : null
  if (latest) {
    const manifest = Bun.file(join(dir, latest, "manifest.json"))
    const held = (await manifest.exists())
      ? ((await manifest.json()) as { files?: Record<string, string> }).files
      : null
    if (JSON.stringify(held) === JSON.stringify(hashes))
      return { path: join(dir, latest), version: latest, wrote: false }
  }
  const version = latest ? `v${Number(latest.slice(1)) + 1}` : "v1"
  const path = join(dir, version)
  await mkdir(path)
  for (const [name, text] of Object.entries(files)) await Bun.write(join(path, name), text)
  await Bun.write(
    join(path, "manifest.json"),
    `${JSON.stringify({ files: hashes, source }, null, 2)}\n`,
  )
  return { path, version, wrote: true }
}
