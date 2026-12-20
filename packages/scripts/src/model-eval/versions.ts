import { createHash } from "node:crypto"
import { readdir } from "node:fs/promises"
import { join } from "node:path"

// Every run condition, one file per version under config/runner/, the same for every model (the plan's Config v1).
export type RunnerConfig = {
  box: string
  // the pinned vLLM image, serving and as the bench client
  engine: { image: string }
  gate: { load5Max: number; memSlackPct: number; recheckMinutes: number; waitMinutes: number }
  llamaBenchy: { bin: string; commit: string }
  noisyAbove: number
  retries: number
  // each server flag and its value every model is served with, true for a bare flag, checked against the container's own args
  server: Record<string, string | true>
  speed: {
    cells: { c: number; n: number }[]
    depths: number[]
    outputLen: number
    pp: number
    runs: number
    settleSeconds: number
    tg: number
  }
  throwOut: {
    // L_bench, load1 during Qwen4-35B-A3B's first idle run; null until it is measured, which skips the load rule
    loadBench: number | null
    loadOver: number
    loadSeconds: number
    // nvidia-smi's clocks event reasons that count as a throttle, as hex
    throttleMask: string
  }
  tools: {
    concurrency: number
    maxSteps: number
    maxTokens: number
    passes: number
    requestSeconds: number
  }
}

export type Loaded = { hash: string; path: string; version: string }
export type LoadedConfig = Loaded & { config: RunnerConfig }

const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex")
const bytesOf = async (path: string) => new Uint8Array(await Bun.file(path).arrayBuffer())

// Pure: the version a run uses among names of the shape v<N> or v<N>.json: the pin when one is given, else the highest N (ADR 0015).
export const resolveVersion = (names: string[], pin?: string): string => {
  const versions = names.flatMap((name) => /^v(\d+)(?:\.json)?$/.exec(name)?.[1] ?? []).map(Number)
  if (pin) {
    if (!versions.includes(Number(/^v(\d+)$/.exec(pin)?.[1] ?? NaN)))
      throw new Error(
        `${pin} is not there: the versions are ${versions.map((n) => `v${n}`).join(", ") || "none"}`,
      )
    return pin
  }
  if (!versions.length) throw new Error("no v<N> version is there")
  return `v${Math.max(...versions)}`
}

// Pure: each --set suite@v<N> as { suite: version }.
export const parsePins = (values: string[]): Record<string, string> =>
  Object.fromEntries(
    values.map((value) => {
      const found = /^([a-z]+)@(v\d+)$/.exec(value)
      if (!found) throw new Error(`--set ${value} is not <suite>@v<N>`)
      return [found[1]!, found[2]!]
    }),
  )

// The runner config's latest version or its pin, with the sha256 of its bytes.
export const loadConfig = async (root: string, pin?: string): Promise<LoadedConfig> => {
  const dir = join(root, "config/runner")
  const version = resolveVersion(await readdir(dir), pin)
  const path = join(dir, `${version}.json`)
  const bytes = await bytesOf(path)
  return {
    config: JSON.parse(new TextDecoder().decode(bytes)) as RunnerConfig,
    hash: sha256(bytes),
    path,
    version,
  }
}

// A suite's set at its latest version or its pin, refused when any file differs from the sha256 its manifest pins or is not listed there; the hash is the manifest's own.
export const loadSet = async (root: string, suite: string, pin?: string): Promise<Loaded> => {
  const dir = join(root, "sets", suite)
  const version = resolveVersion(await readdir(dir), pin)
  const path = join(dir, version)
  const manifest = await bytesOf(join(path, "manifest.json"))
  const { files } = JSON.parse(new TextDecoder().decode(manifest)) as {
    files: Record<string, string>
  }
  for (const [name, pinned] of Object.entries(files)) {
    const file = Bun.file(join(path, name))
    if (!(await file.exists()) || sha256(await bytesOf(join(path, name))) !== pinned)
      throw new Error(
        `${suite} ${version}'s ${name} differs from its manifest, so the set is not run: a changed file is a new version beside it`,
      )
  }
  for (const name of await readdir(path))
    if (name !== "manifest.json" && !(name in files))
      throw new Error(
        `${suite} ${version} holds ${name}, which its manifest does not pin, so the set is not run: a new file is a new version beside it`,
      )
  return { hash: sha256(manifest), path, version }
}
