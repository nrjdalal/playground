import { mkdir } from "node:fs/promises"
import { homedir, hostname } from "node:os"
import { join } from "node:path"
import { parseArgs } from "node:util"

import { MODEL_NAME } from "../local-model/model"
import type { Ran } from "./gate"
import { modelEval, SUITES, type Suite } from "./run"
import { serve as runServe, type ServeOptions } from "./serve"
import { loadConfig, parsePins, type RunnerConfig } from "./versions"

// bun run model-eval <endpoint> --as <name> [--suite speed,tools] [--config v<N>] [--set <suite>@v<N>]: run on the box the config names, against its own loopback endpoint.
// bun run model-eval serve <name> --repo <repo> --revision <rev> [--image <@sha256>] [--port <n>] [--need-gib <n>] [-- <vllm flags>]: start the container named model-eval-<name> on 127.0.0.1 and wait for /v1/models.
// bun run model-eval serve --stop <name>: remove model-eval-<name> by its name alone.
const USAGE =
  "usage: bun run model-eval <endpoint> --as <name> [--suite speed,tools] [--config v<N>] [--set <suite>@v<N>] | bun run model-eval serve <name> --repo <repo> --revision <rev> [--image <@sha256>] [--port <n>] [--need-gib <n>] [-- <vllm flags>] | bun run model-eval serve --stop <name>"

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
    needGib: { type: "string" },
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
  const name = positionals[1]
  const extra = positionals.slice(2)
  const stop = values.stop === true

  if (!name) fail(USAGE)
  if (!MODEL_NAME.test(name)) fail(`--name ${name} is not a model folder name`)
  if (!stop && (!values.repo || !values.revision)) fail(USAGE)

  const port = values.port ? Number(values.port) : 8000
  const needGib = values.needGib ? Number(values.needGib) : 0
  if (!Number.isInteger(port) || port < 1 || port > 65535)
    fail(`--port ${values.port} is not a port`)
  if (!Number.isInteger(needGib) || needGib < 0)
    fail(`--need-gib ${values.needGib} is not a number`)

  const root = process.env.MODEL_EVALS_DIR || join(homedir(), "models", "evals")
  const options: ServeOptions = {
    extra,
    image: "",
    name: name!,
    needGib,
    port,
    repo: "",
    revision: "",
    server: {},
    stop,
  }
  if (!stop) {
    const config: RunnerConfig = (await loadConfig(root, values.config)).config
    options.image = values.image ?? config.engine.image
    options.repo = values.repo!
    options.revision = values.revision!
    options.server = config.server
  }
  const result = await runServe(options, {
    box: {
      metrics: async () => null,
      read: (path) => Bun.file(path).text(),
      run,
    },
    fetch,
    now: () => new Date(),
    say: (line) => console.log(`model-eval: ${line}`),
    sleep: (ms) => Bun.sleep(ms),
  })
  console.log(`model-eval: ${result.line}`)
  process.exit(result.code)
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
const result = await modelEval(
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
console.log(`model-eval: ${result.line}`)
process.exit(result.code)
