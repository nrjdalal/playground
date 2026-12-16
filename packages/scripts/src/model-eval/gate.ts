import type { RunnerConfig } from "./versions"

export type GateReading = {
  at: string
  ciUnits: string[]
  gpuPids: number[]
  load5: number
  memAvailableGiB: number
  running: number
  serverPids: number[]
  waiting: number
}

export type Sample = {
  at: number
  gpuClockMHz: number
  gpuTempC: number
  load1: number
  memAvailableGiB: number
  running: number
  throttle: number
  waiting: number
}

export type GateDeps = {
  now: () => Date
  say: (line: string) => void
  sleep: (ms: number) => Promise<void>
}

export type GateResult = { ok: boolean; reading: GateReading; reasons: string[] }

export type RunCheck = {
  concurrency: number
  failed: number
  postGate: string[]
  samples: Sample[]
}

export const checkGate = (
  reading: GateReading,
  gate: RunnerConfig["gate"],
  lastMemGiB: number | null,
): string[] => {
  throw new Error(`checkGate not built: ${reading.at} ${gate.load5Max} ${lastMemGiB}`)
}

export const waitForGate = async (
  read: () => Promise<GateReading>,
  gate: RunnerConfig["gate"],
  lastMemGiB: number | null,
  deps: GateDeps,
): Promise<GateResult> => {
  throw new Error(
    `waitForGate not built: ${typeof read} ${gate.load5Max} ${lastMemGiB} ${typeof deps}`,
  )
}

export const throwOutReason = (run: RunCheck, rule: RunnerConfig["throwOut"]): string | null => {
  throw new Error(`throwOutReason not built: ${run.samples.length} ${rule.loadOver}`)
}
