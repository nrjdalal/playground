import { memOf } from "../local-model/model"
import { Box, type GateDeps } from "./gate"

// Where vLLM writes its module cache when the HF_HOME mount is read-only: /tmp is always writable inside the container.
const HF_MODULES_CACHE_PATH = "/tmp/hf_modules_cache"

// A trial's served flags, each flag or `--flag value`, as config v<N> pins them.
export type ServerFlags = Record<string, string | true>

// One stop or start, with a one-line outcome the CLI prints.
export type ServeResult = { code: number; line: string }

// A single trial: what to serve, where, and the room it needs.
export type ServeOptions = {
  // flags after `--`, passed straight to `vllm serve`
  extra: string[]
  // the pinned vLLM image, defaulting to the config's engine.image
  image: string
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

export type ServeDeps = GateDeps & { box: Box; fetch: typeof fetch }

// Pure: whether path, or something inside it, sits under a mount whose options list ro, as /proc/mounts gives it (device mountpoint fstype options).
export const mountsReadOnly = (mountsText: string, path: string): boolean => {
  const norm = path.replace(/\/+$/, "")
  return mountsText
    .split("\n")
    .map((line) => line.trim().split(/\s+/))
    .some(([_device, mountpoint, _fstype, options]) => {
      const covers = mountpoint && (mountpoint === norm || norm.startsWith(`${mountpoint}/`))
      return covers && /(^|,)ro(,|$)/.test(options ?? "")
    })
}

// Pure: the config's server flags, each flag or `--flag value`, in config order.
const serverArgs = (server: ServerFlags): string[] =>
  Object.entries(server).flatMap(([flag, value]) => (value === true ? [flag] : [flag, value]))

// Pure: the argv that starts one trial's vLLM on loopback, or null's place where the cache is writable.
export type BuildOpts = {
  extra: string[]
  hfModulesCache: string | null
  image: string
  name: string
  port: number
  revision: string
  repo: string
  server: ServerFlags
}

export const buildArgv = (opts: BuildOpts): string[] => {
  const flags = [
    "docker",
    "run",
    "-d",
    "-p",
    `127.0.0.1:${opts.port}:${opts.port}`,
    "--name",
    `model-eval-${opts.name}`,
    "--entrypoint",
    "vllm",
  ]
  if (opts.hfModulesCache) flags.push("-e", `HF_MODULES_CACHE=${opts.hfModulesCache}`)
  return [
    ...flags,
    opts.image,
    "serve",
    "--model",
    opts.repo,
    "--revision",
    opts.revision,
    ...serverArgs(opts.server),
    "--port",
    `${opts.port}`,
    ...opts.extra,
  ]
}

// Pure: the argv that removes one trial's container by its name alone, never by image or port.
export const stopArgv = (name: string): string[] => [
  "docker",
  "rm",
  "-f",
  "-v",
  `model-eval-${name}`,
]

// The start: the container, the memory gate, the /v1/models wait, one line to report.
const start = async (options: ServeOptions, deps: ServeDeps): Promise<ServeResult> => {
  // refuse to start when the box has no room for the trial
  const memory = memOf((await deps.box.read("/proc/meminfo").catch(() => "")).trim())
  if (memory && memory.available < options.needGib)
    return {
      code: 1,
      line: `MemAvailable ${memory.available.toFixed(1)} GiB is below the --need-gib of ${
        options.needGib
      }, so model-eval-${options.name} is not started`,
    }

  // write modules to /tmp when the HF_HOME mount is read-only, so the image can cache them
  const home = process.env.HF_HOME
  const hfModulesCache =
    home && mountsReadOnly(await deps.box.read("/proc/mounts"), home) ? HF_MODULES_CACHE_PATH : null

  const ran = await deps.box.run(
    buildArgv({
      extra: options.extra,
      hfModulesCache,
      image: options.image,
      name: options.name,
      port: options.port,
      revision: options.revision,
      repo: options.repo,
      server: options.server,
    }),
    120_000,
  )
  if (ran.code !== 0)
    return {
      code: 1,
      line: `docker run failed: ${oneLine(ran.out)}`,
    }

  // wait for the server's /v1/models to answer, then report it running
  const deadline = deps.now().getTime() + 10 * 60_000
  while (deps.now().getTime() < deadline) {
    const res = await deps.fetch(`http://127.0.0.1:${options.port}/v1/models`, {
      signal: AbortSignal.timeout(5000),
    })
    if (res.ok)
      return {
        code: 0,
        line: `${options.name} is serving model-eval-${options.name} on 127.0.0.1:${options.port}`,
      }
    await deps.sleep(2000)
  }
  return {
    code: 1,
    line: `model-eval-${options.name} did not answer http://127.0.0.1:${options.port}/v1/models within 10 min, so it is not started`,
  }
}

// One line of a docker error, trimmed, for the refusal message.
const oneLine = (out: string): string => out.trim().split("\n").slice(0, 1).join(" ") || "no output"

// Stop the trial's container, or start it and wait for /v1/models: one line to report.
export const serve = async (options: ServeOptions, deps: ServeDeps): Promise<ServeResult> => {
  if (options.stop) {
    const ran = await deps.box.run(stopArgv(options.name), 60_000)
    return ran.code === 0
      ? { code: 0, line: `${options.name} is stopped: model-eval-${options.name} removed` }
      : {
          code: 1,
          line: `docker rm -fv model-eval-${options.name} failed: ${oneLine(ran.out)}`,
        }
  }
  return start(options, deps)
}
