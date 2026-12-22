import { homedir } from "node:os"
import { join } from "node:path"
import { parseArgs } from "node:util"

import { MODEL_NAME, memOf } from "../local-model/model"
import { Box, type GateDeps } from "./gate"
import { servedOf, type Took } from "./lease"

// Where vLLM writes its module cache inside the container: /tmp is always writable there, and the HF_HOME mount is read-only.
const HF_MODULES_CACHE_PATH = "/tmp/hf_modules_cache"

// Where the container mounts the box's HF cache read-only, as HF_HOME, so the runner reads the tokenizer from the same cache.
const HF_HOME_CONTAINER = "/models/hf"

// How long the first `docker pull` of the pinned image may take: a pull of gigabytes rides on no docker run's 120 s.
const PULL_MS = 30 * 60_000

// How long a start's leases stand when --for names no window, 12 h: a container left running past it holds the box no longer, since a forgotten stop ends by itself.
const LEASE_MINUTES = 12 * 60

// A trial's served flags, each flag or `--flag value`, as config v<N> pins them.
export type ServerFlags = Record<string, string | true>

// One stop or start, with a one-line outcome the CLI prints.
export type ServeResult = { code: number; line: string }

// A single trial: what to serve, where, and the room it needs.
export type ServeOptions = {
  // the box the config names, whose hostname the container must start on
  box: string
  // flags after `--`, passed straight to `vllm serve`
  extra: string[]
  // the pinned vLLM image, defaulting to the config's engine.image
  image: string
  // the length of the container's leases, in minutes, which --for sets
  minutes: number
  name: string
  // the memory, in GiB, the trial must find free before it starts
  needGib: number
  // the port the container listens on, published on loopback
  port: number
  // the Hugging Face repo the model is from
  repo: string
  revision: string
  server: ServerFlags
  stop: boolean
}

// The leases a start takes and a stop releases, held out of this module so its tests run on fakes; the holder is the name this serve call is for.
export type ServeLeases = {
  giveBack: (resources?: string[]) => Promise<unknown>
  // marks the point past which the container may exist, so its rows stand; a false reads as the caller already giving its rows back, so no container starts
  keep: () => boolean
  take: (resources: string[]) => Promise<Took>
}

export type ServeDeps = GateDeps & {
  box: Box
  fetch: typeof fetch
  hostname: string
  leases: ServeLeases
  // the short machine name the lease table keys its rows by, as `thisMachine()` gives it: the config's box is the full hostname, and a dotted one would name rows no eval shares
  machine: string
}

// The config fields a start reads: the box's hostname, the pinned image and the server flags.
export type ServeConfig = { box: string; engine: { image: string }; server: ServerFlags }

// One serve call's parse: the options to serve with, or the line it refuses with.
export type ServeParse = { error: string } | { options: ServeOptions }

// Pure: one serve call's argv and the config to ServeOptions: the name, --stop, each flag's value and default, and the extras after --.
export const parseServe = (args: string[], config: ServeConfig | null): ServeParse => {
  const dash = args.indexOf("--")
  const head = dash === -1 ? args : args.slice(0, dash)
  const extra = dash === -1 ? [] : args.slice(dash + 1)
  try {
    const { positionals, values } = parseArgs({
      allowPositionals: true,
      args: head,
      options: {
        config: { type: "string" },
        for: { type: "string" },
        image: { type: "string" },
        "need-gib": { type: "string" },
        port: { type: "string" },
        repo: { type: "string" },
        revision: { type: "string" },
        stop: { type: "boolean" },
      },
    })
    const name = positionals[0]
    if (!name || positionals.length > 1)
      return {
        error: positionals.length
          ? `serve takes one name, not ${positionals.length}`
          : "serve takes one name",
      }
    if (!MODEL_NAME.test(name)) return { error: `name ${name} is not a model folder name` }

    const port = values.port ? Number(values.port) : 8000
    if (!Number.isInteger(port) || port < 1 || port > 65535)
      return { error: `--port ${values.port} is not a port` }
    const needGib = values["need-gib"] ? Number(values["need-gib"]) : 0
    if (!Number.isInteger(needGib) || needGib < 0)
      return { error: `--need-gib ${values["need-gib"]} is not a whole number, 0 or more` }

    // the window takes the form `leases take --for` takes, so one spelling serves both
    const span = values.for ? /^([1-9][0-9]*)([mh])$/.exec(values.for) : null
    if (values.for && !span)
      return {
        error: `--for ${values.for} takes a count of minutes or hours above 0, such as 90m or 4h`,
      }
    const minutes = span ? Number(span[1]) * (span[2] === "h" ? 60 : 1) : LEASE_MINUTES

    if (values.stop === true)
      return {
        options: {
          box: "",
          extra,
          image: "",
          minutes,
          name,
          needGib,
          port,
          repo: "",
          revision: "",
          server: {},
          stop: true,
        },
      }
    if (!values.repo || !values.revision)
      return { error: "serve needs --repo <repo> and --revision <rev>, or serve --stop <name>" }
    if (!config) return { error: "serve needs the config's box, engine.image and server" }

    // the pinned values come last and win, so an extra repeating one would be silently ignored
    for (const token of extra) {
      if (!token.startsWith("--")) continue
      const flag = token.split("=")[0]
      if (flag in config.server)
        return { error: `the config pins ${flag}, so serve refuses it after --` }
      if (flag === "--model" || flag === "--port" || flag === "--revision")
        return { error: `serve sets ${flag} itself, so serve refuses it after --` }
    }

    return {
      options: {
        box: config.box,
        extra,
        image: values.image ?? config.engine.image,
        minutes,
        name,
        needGib,
        port,
        repo: values.repo,
        revision: values.revision,
        server: config.server,
        stop: false,
      },
    }
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) }
  }
}

// Pure: the config's server flags, each flag or `--flag value`, in config order.
const serverArgs = (server: ServerFlags): string[] =>
  Object.entries(server).flatMap(([flag, value]) => (value === true ? [flag] : [flag, value]))

// One start's inputs to the argv: the image, the model, the port and the flags.
export type BuildOpts = {
  extra: string[]
  hfHost: string
  image: string
  name: string
  port: number
  repo: string
  revision: string
  server: ServerFlags
}

// Pure: the argv that starts one trial's vLLM on loopback, with the GPU and the box's HF cache read-only.
export const buildArgv = (opts: BuildOpts): string[] => [
  "docker",
  "run",
  "-d",
  "-p",
  `127.0.0.1:${opts.port}:${opts.port}`,
  "--name",
  `model-eval-${opts.name}`,
  "--gpus",
  "all",
  "--ipc",
  "host",
  "-v",
  `${opts.hfHost}:${HF_HOME_CONTAINER}:ro`,
  "-e",
  `HF_HOME=${HF_HOME_CONTAINER}`,
  "-e",
  `HF_MODULES_CACHE=${HF_MODULES_CACHE_PATH}`,
  "--entrypoint",
  "vllm",
  opts.image,
  "serve",
  "--model",
  opts.repo,
  ...opts.extra,
  "--revision",
  opts.revision,
  ...serverArgs(opts.server),
  "--port",
  `${opts.port}`,
]

// Pure: the argv that removes one trial's container by its name alone, never by image or port.
export const stopArgv = (name: string): string[] => [
  "docker",
  "rm",
  "-f",
  "-v",
  `model-eval-${name}`,
]

// One line of a docker error, trimmed, for the refusal message.
const oneLine = (out: string): string => out.trim().split("\n").slice(0, 1).join(" ") || "no output"

// The start: the box check, the leases, the memory check, the pull, the container, the /v1/models wait, one line to report.
const start = async (options: ServeOptions, deps: ServeDeps): Promise<ServeResult> => {
  // refuse to start on any box but the config's, as the runner refuses
  if (deps.hostname !== options.box)
    return {
      code: 1,
      line: `config names ${options.box} as its box, not ${deps.hostname}, so model-eval-${options.name} is not started`,
    }

  // hold this machine's gpu and this server's sessions for the container's window
  const leases = await deps.leases.take(servedOf(deps.machine, String(options.port)))
  if (leases.clash)
    return {
      code: 1,
      line: `${leases.clash}, so model-eval-${options.name} is not started`,
    }

  // every refusal past this point gives the box back, since nothing started holds it
  const refuse = async (line: string): Promise<ServeResult> => {
    await deps.leases.giveBack(leases.taken)
    return { code: 1, line }
  }

  // a throw before the container can exist holds the box for a window nothing runs, so its rows go back and the throw stands
  try {
    // refuse to start when the box has no room for the trial, or no reading to weigh it
    if (options.needGib > 0) {
      const memory = memOf((await deps.box.read("/proc/meminfo").catch(() => "")).trim())
      if (!memory)
        return refuse(
          `MemAvailable could not be read from /proc/meminfo, so model-eval-${options.name} is not started`,
        )
      if (memory.available < options.needGib)
        return refuse(
          `MemAvailable ${memory.available.toFixed(1)} GiB is below the --need-gib of ${
            options.needGib
          }, so model-eval-${options.name} is not started`,
        )
    }

    // pull the pinned image first, so its gigabytes ride on no docker run's 120 s
    const pulled = await deps.box.run(["docker", "pull", options.image], PULL_MS)
    if (pulled.code !== 0)
      return refuse(`docker pull ${options.image} failed: ${oneLine(pulled.out)}`)
  } catch (error) {
    await deps.leases.giveBack(leases.taken)
    throw error
  }

  // past here the container may exist, so a signal leaves its rows standing
  if (!deps.leases.keep())
    return refuse(
      `the start was stopped while it ran, so model-eval-${options.name} is not started`,
    )

  const ran = await deps.box.run(
    buildArgv({
      extra: options.extra,
      hfHost: join(homedir(), "models", "hf"),
      image: options.image,
      name: options.name,
      port: options.port,
      repo: options.repo,
      revision: options.revision,
      server: options.server,
    }),
    120_000,
  )
  if (ran.code !== 0) return refuse(`docker run failed: ${oneLine(ran.out)}`)

  // wait for the server's /v1/models to answer; a refused connection is not ready yet, so the poll goes on
  const deadline = deps.now().getTime() + 10 * 60_000
  while (deps.now().getTime() < deadline) {
    const res = await deps
      .fetch(`http://127.0.0.1:${options.port}/v1/models`, {
        signal: AbortSignal.timeout(5000),
      })
      .catch(() => null)
    if (res?.ok)
      return {
        code: 0,
        line: `${options.name} is serving model-eval-${options.name} on 127.0.0.1:${options.port}`,
      }
    await deps.sleep(2000)
  }

  // the wait ran out: read the container's last lines first, since the removal takes its logs with it, and the 2>&1 rides a crash's traceback, which Python writes to stderr, into the tail
  const logs = await deps.box.run(
    ["sh", "-c", `docker logs --tail 5 model-eval-${options.name} 2>&1`],
    60_000,
  )
  const lines =
    logs.code === 0
      ? logs.out
          .trim()
          .split("\n")
          .map((line) => line.trim())
          .filter((line) => line !== "")
      : []
  const why = lines.length ? `, and its last log line was ${lines[lines.length - 1]}` : ""

  // remove the container by its name, so the next serve meets no name conflict
  const removed = await deps.box.run(stopArgv(options.name), 60_000)
  const line = `model-eval-${options.name} did not answer http://127.0.0.1:${options.port}/v1/models within 10 min${why}${
    removed.code === 0
      ? ", so it was removed"
      : ` and is still there: serve --stop ${options.name} removes it`
  }`
  // a container that is gone holds the box no more; one still there does, so its leases stand until a stop releases them
  if (removed.code === 0) await deps.leases.giveBack(leases.taken)
  return { code: 1, line }
}

// Stop the trial's container, or start it and wait for /v1/models: one line to report.
export const serve = async (options: ServeOptions, deps: ServeDeps): Promise<ServeResult> => {
  if (options.stop) {
    const ran = await deps.box.run(stopArgv(options.name), 60_000)
    if (ran.code !== 0)
      return {
        code: 1,
        line: `docker rm -fv model-eval-${options.name} failed: ${oneLine(ran.out)}`,
      }
    // the container is gone, so every row its holder left goes with it
    const left = await deps.leases.giveBack()
    return {
      code: left ? 1 : 0,
      line: `${options.name} is stopped: model-eval-${options.name} removed${
        left ? `, but its leases stand: ${left}` : ""
      }`,
    }
  }
  return start(options, deps)
}
