import { createHash } from "node:crypto"
import { homedir } from "node:os"
import { join } from "node:path"
import { parseArgs } from "node:util"

import { readTree, speedFiles, toolsFiles, writeSet } from "./sets"
import type { ToolItem, ToolSchema } from "./tools"

// bun run model-eval:sets --sha <commit> --tools <source.json>: the speed set from the repo's text at that commit, and the tools set from its source, each written as the next version beside the last.
const USAGE = "usage: bun run model-eval:sets --sha <commit> --tools <source.json>"

const fail = (line: string): never => {
  console.error(`model-eval:sets: ${line}`)
  process.exit(2)
}

const { values } = parseArgs({
  options: { sha: { type: "string" }, tools: { type: "string" } },
})
if (!values.sha || !values.tools) fail(USAGE)
const repo = Bun.spawnSync(["git", "-C", import.meta.dir, "rev-parse", "--show-toplevel"])
  .stdout.toString()
  .trim()
const resolved = Bun.spawnSync([
  "git",
  "-C",
  repo,
  "rev-parse",
  "--verify",
  `${values.sha}^{commit}`,
])
if (resolved.exitCode !== 0) fail(`${values.sha} is not a commit in ${repo}`)
const sha = resolved.stdout.toString().trim()
const source = Bun.file(values.tools!)
if (!(await source.exists())) fail(`${values.tools} is not there`)
const text = await source.text()
const root = process.env.MODEL_EVALS_DIR || join(homedir(), "models", "evals")

const sha256 = (bytes: string | Uint8Array) => createHash("sha256").update(bytes).digest("hex")

// the manifest's sha256 is the hash a row records beside the set's version
const report = async (
  suite: string,
  { path, version, wrote }: { path: string; version: string; wrote: boolean },
) => {
  const manifest = await Bun.file(join(path, "manifest.json")).bytes()
  console.log(
    `model-eval:sets: ${suite} ${version} ${wrote ? "written" : "already holds these files"} at ${path}, manifest sha256 ${sha256(manifest)}`,
  )
}

await report("speed", await writeSet(root, "speed", speedFiles(await readTree(repo, sha)), { sha }))
await report(
  "tools",
  await writeSet(
    root,
    "tools",
    await toolsFiles(JSON.parse(text) as { items: ToolItem[]; tools: ToolSchema[] }),
    { sha, tools: sha256(text) },
  ),
)
