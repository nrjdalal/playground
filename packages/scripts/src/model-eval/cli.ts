import { mkdir } from "node:fs/promises"
import { homedir, hostname } from "node:os"
import { join } from "node:path"
import { parseArgs } from "node:util"

import { MODEL_NAME } from "../local-model/model"
import { thisMachine } from "../local-model/state"
import type { Ran } from "./gate"
import { giveBack, resourcesOf, takeAll } from "./lease"
import { modelEval, SUITES, type Suite } from "./run"
import { parseServe, serve as runServe, type ServeConfig } from "./serve"
import { loadConfig, parsePins } from "./versions"

// bun run model-eval <endpoint> --as <name> [--suite speed,tools] [--config v<N>] [--set <suite>@v<N>]: run on the box the config names, against its own loopback endpoint.
// bun run model-eval serve <name> --repo <repo> --revision <rev> [--image <@sha256>] [--port <n>] [--need-gib <n>] [--config v<N>] [-- <vllm flags>]: start the container named model-eval-<name> on 127.0.0.1 and wait for /v1/models.
// bun run model-eval serve --stop <name>: remove model-eval-<name> by its name alone.
const USAGE =
  "usage: bun run model-eval <endpoint> --as <name> [--suite speed,tools] [--config v<N>] [--set <suite>@v<N>] | bun run model-eval serve <name> --repo <repo> --revision <rev> [--image <@sha256>] [--port <n>] [--need-gib <n>] [--config v<N>] [-- <vllm flags>] | bun run model-eval serve --stop <name>"

const fail = (line: string): never => {
  console.error(`model-eval: ${line}`)
  process.exit(2)
}

// Run one argv on the box, capturing stdout, stderr and exit code, up to a timeout.
const run = async (argv: string[], timeoutMs = 60_000): Promise<Ran> => {
  const child = Bun.spawn(argv, { stderr: "pipe", stdin: "ignore", stdout: "pipe" })
  const timer = setTimeout(() => child.kill(), timeoutMs)
  const [out, err, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ])
  clearTimeout(timer)
  return { code, out: code === 0 ? out : `${out}${err}` }
}

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    as: { type: "string" },
    config: { type: "string" },
    image: { type: "string" },
    "need-gib": { type: "string" },
    port: { type: "string" },
    repo: { type: "string" },
    revision: { type: "string" },
    set: { multiple: true, type: "string" },
    stop: { type: "boolean" },
    suite: { default: SUITES.join(","), type: "string" },
  },
})

// serve: `serve <name> --repo ... --revision ... [-- <flags>]` or `serve --stop <name>`
if (positionals[0] === "serve") {
  const raw = process.argv.slice(2)
  const root = process.env.MODEL_EVALS_DIR || join(homedir(), "models", "evals")
  let config: ServeConfig | null = null
  if (values.stop !== true) {
    try {
      config = (await loadConfig(root, values.config)).config
    } catch (error) {
      fail(error instanceof Error ? error.message : String(error))
    }
  }
  const parsed = parseServe(raw.slice(raw.indexOf("serve") + 1), config)
  if ("error" in parsed) {
    fail(parsed.error)
  } else {
    const result = await runServe(parsed.options, {
      box: {
        metrics: async () => null,
        read: (path) => Bun.file(path).text(),
        run,
      },
      fetch,
      hostname: hostname(),
      now: () => new Date(),
      say: (line) => console.log(`model-eval: ${line}`),
      sleep: (ms) => Bun.sleep(ms),
    })
    console.log(`model-eval: ${result.line}`)
    process.exit(result.code)
  }
}

const [endpoint] = positionals
if (!endpoint || positionals.length > 1 || !values.as) fail(USAGE)
if (!MODEL_NAME.test(values.as!)) fail(`--as ${values.as} is not a model folder name`)
if (!/^http:\/\/127\.0\.0\.1:\d+\/?$/.test(endpoint!))
  fail(`${endpoint} is not a loopback endpoint, http://127.0.0.1:<port>`)
const suites = values.suite.split(",") as Suite[]
const unknown = suites.filter((suite) => !SUITES.includes(suite))
if (unknown.length) fail(`--suite ${unknown.join(",")} is not one of ${SUITES.join(", ")}`)

const sha = await run(["git", "-C", import.meta.dir, "rev-parse", "HEAD"])
const leases = {
  holder: `model-eval:${values.as}`,
  minutes: 240,
  run,
  via: process.env.MODEL_EVAL_LEASES_SSH,
}
const clash = await takeAll(leases, resourcesOf(thisMachine(), new URL(endpoint!).port))
if (clash) fail(`${clash}`)
const stop = (code: number) => () => void giveBack(leases).finally(() => process.exit(code))
process.on("SIGINT", stop(130))
process.on("SIGTERM", stop(143))
let result: Awaited<ReturnType<typeof modelEval>>
try {
  result = await modelEval(
    {
      configPin: values.config,
      endpoint: endpoint!,
      name: values.as!,
      root: process.env.MODEL_EVALS_DIR || join(homedir(), "models", "evals"),
      setPins: parsePins(values.set ?? []),
      suites,
    },
    {
      box: {
        metrics: () =>
          fetch(`${endpoint!.replace(/\/+$/, "")}/metrics`, { signal: AbortSignal.timeout(5000) })
            .then((response) => (response.ok ? response.text() : null))
            .catch(() => null),
        read: (path) => Bun.file(path).text(),
        run,
      },
      bun: Bun.version,
      fetch,
      hostname: hostname(),
      mkdir: async (path) => void (await mkdir(path, { recursive: true })),
      now: () => new Date(),
      readHost: async (path) => {
        const file = Bun.file(path)
        return (await file.exists()) ? file.text() : null
      },
      repoSha: sha.code === 0 ? sha.out.trim() : "unknown",
      say: (line) => console.log(`model-eval: ${line}`),
      sleep: (ms) => Bun.sleep(ms),
      user: `${process.getuid?.() ?? 0}:${process.getgid?.() ?? 0}`,
      write: async (path, text) => void (await Bun.write(path, text)),
    },
  )
} finally {
  await giveBack(leases)
}
console.log(`model-eval: ${result.line}`)
process.exit(result.code)
