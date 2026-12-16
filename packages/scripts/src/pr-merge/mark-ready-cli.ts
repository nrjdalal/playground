import { parseArgs } from "node:util"

import type { Run } from "./merge"
import { readyOf } from "./reviewed"

const USAGE = `Usage: bun run pr:ready <n> [-R <owner/repo>]

Marks PR <n> ready for review (gh pr ready) once its review is finished at its head, and
refuses, naming what is open and the command that lists it, unless:

  threads    every review thread is resolved
  CodeRabbit where the base branch holds .coderabbit.yaml, CodeRabbit's newest status at
             the head reads "Review completed", or a "Path filters excluded" note

A read that fails refuses too, naming it. It runs from any Playground checkout, the main one
included, on any repository: bun run --cwd "$PLAYGROUND_REPO" pr:ready <n> -R <owner/repo>.
The repository is -R's, else the one gh sees from the folder it runs in.`

const run: Run = async (args) => {
  const proc = Bun.spawn(["gh", ...args], { stderr: "pipe", stdin: "ignore", stdout: "pipe" })
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ])
  return { code, stderr, stdout }
}

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: { help: { short: "h", type: "boolean" }, repo: { short: "R", type: "string" } },
})
const n = Number(positionals[0])
if (values.help || positionals.length !== 1 || !Number.isInteger(n) || n <= 0) {
  console.log(USAGE)
  process.exit(values.help ? 0 : 2)
}
let repo = values.repo
if (!repo) {
  const view = await run(["repo", "view", "--json", "nameWithOwner", "--jq", ".nameWithOwner"])
  if (view.code !== 0) {
    console.error(`pr:ready: no -R given, and gh repo view failed: ${view.stderr.trim()}`)
    process.exit(1)
  }
  repo = view.stdout.trim()
}
const why = await readyOf(run, repo, n)
if (why) {
  console.error(`pr:ready refuses ${repo}#${n}: ${why}`)
  process.exit(1)
}
console.log(`pr:ready: ${repo}#${n} is ready for review`)
