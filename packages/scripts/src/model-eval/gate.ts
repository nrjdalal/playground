import { memOf } from "../local-model/model"
import { sumOf } from "../local-model/speed"
import type { RunnerConfig } from "./versions"

// One reading of the box before or after a run.
export type GateReading = {
  at: string
  ciUnits: string[]
  // every compute process on the GPU
  gpuPids: number[]
  load5: number
  memAvailableGiB: number
  running: number
  // the serving container's own processes
  serverPids: number[]
  waiting: number
}

// One 1 s reading during a run; at in ms.
export type Sample = {
  at: number
  gpuClockMHz: number
  gpuTempC: number
  load1: number
  memAvailableGiB: number
  running: number
  // nvidia-smi's clocks event reasons bitmask
  throttle: number
  waiting: number
}

export type GateDeps = {
  now: () => Date
  say: (line: string) => void
  sleep: (ms: number) => Promise<void>
}

export type GateResult = { ok: boolean; reading: GateReading; reasons: string[] }

// What one run left to judge it by.
export type RunCheck = {
  concurrency: number
  failed: number
  postGate: string[]
  samples: Sample[]
}

export type Ran = { code: number; out: string }

// The box's reads: a fixed argv, a file and the engine's /metrics, each its own call so a test fakes them.
export type Box = {
  metrics: () => Promise<string | null>
  read: (path: string) => Promise<string>
  run: (argv: string[], timeoutMs?: number) => Promise<Ran>
}

// Pure: why the box is not idle enough to run on, empty when it is.
export const checkGate = (
  reading: GateReading,
  gate: RunnerConfig["gate"],
  lastMemGiB: number | null,
): string[] => {
  const reasons: string[] = []
  if (!(reading.load5 <= gate.load5Max))
    reasons.push(`load5 ${reading.load5} is over ${gate.load5Max}`)
  if (reading.ciUnits.length) reasons.push(`ci units: ${reading.ciUnits.join(", ")}`)
  if (!(reading.running === 0)) reasons.push(`the engine has ${reading.running} requests running`)
  if (!(reading.waiting === 0)) reasons.push(`the engine has ${reading.waiting} requests waiting`)
  const foreign = reading.gpuPids.filter((pid) => !reading.serverPids.includes(pid))
  if (foreign.length)
    reasons.push(`GPU compute processes other than the server: ${foreign.join(", ")}`)
  if (
    lastMemGiB !== null &&
    !(Math.abs(reading.memAvailableGiB - lastMemGiB) <= (lastMemGiB * gate.memSlackPct) / 100)
  )
    reasons.push(
      `MemAvailable ${reading.memAvailableGiB.toFixed(1)} GiB is more than ${gate.memSlackPct}% off the last clean run's ${lastMemGiB.toFixed(1)} GiB`,
    )
  return reasons
}

// Reads the gate until it passes, waiting recheckMinutes between reads, for at most waitMinutes; then it stops with the last reasons.
export const waitForGate = async (
  read: () => Promise<GateReading>,
  gate: RunnerConfig["gate"],
  lastMemGiB: number | null,
  { now, say, sleep }: GateDeps,
): Promise<GateResult> => {
  const until = now().getTime() + gate.waitMinutes * 60_000
  for (;;) {
    const reading = await read()
    const reasons = checkGate(reading, gate, lastMemGiB)
    if (!reasons.length) return { ok: true, reading, reasons }
    if (now().getTime() + gate.recheckMinutes * 60_000 > until)
      return { ok: false, reading, reasons }
    say(`the box is not idle (${reasons.join("; ")}); rechecking in ${gate.recheckMinutes} minutes`)
    await sleep(gate.recheckMinutes * 60_000)
  }
}

// Pure: why a run is thrown out, or null when it stays.
export const throwOutReason = (run: RunCheck, rule: RunnerConfig["throwOut"]): string | null => {
  if (run.failed > 0) return `${run.failed} requests failed or timed out`
  if (run.samples.some((sample) => Number.isNaN(sample.running)))
    return "the engine's running count did not read"
  const foreign = run.samples.find((sample) => sample.running > run.concurrency)
  if (foreign)
    return `a foreign request: ${foreign.running} running at a concurrency of ${run.concurrency}`
  if (rule.loadBench !== null) {
    const over = rule.loadBench + rule.loadOver
    let streak = 0
    for (const sample of run.samples) {
      streak = sample.load1 > over ? streak + 1 : 0
      if (streak >= rule.loadSeconds) return `load1 over ${over} for ${rule.loadSeconds} s`
    }
  }
  const mask = Number.parseInt(rule.throttleMask, 16)
  const throttled = run.samples.find((sample) => sample.throttle & mask)
  if (throttled) return `GPU throttle 0x${throttled.throttle.toString(16)} seen`
  if (run.postGate.length) return `the post-run gate failed: ${run.postGate.join("; ")}`
  return null
}

const metricOf = (text: string | null, name: string) =>
  text === null ? NaN : (sumOf(text, name) ?? NaN)

const numbersOf = (out: string) =>
  out
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => /^\d+$/.test(line))
    .map(Number)

// One gate reading of this box, for the engine container named; a read that fails reads NaN, which fails the gate.
export const readGate = async (box: Box, container: string): Promise<GateReading> => {
  const [loadavg, meminfo, units, apps, top, metrics] = await Promise.all([
    box.read("/proc/loadavg").catch(() => ""),
    box.read("/proc/meminfo").catch(() => ""),
    box.run([
      "systemctl",
      "--user",
      "list-units",
      "--state=active",
      "--no-legend",
      "--plain",
      "ci-*",
    ]),
    box.run(["nvidia-smi", "--query-compute-apps=pid", "--format=csv,noheader"]),
    box.run(["docker", "top", container, "-eo", "pid"]),
    box.metrics(),
  ])
  return {
    at: new Date().toISOString(),
    ciUnits:
      units.code === 0
        ? units.out.split("\n").flatMap((line) => line.trim().split(/\s+/)[0] || [])
        : [`unread, systemctl --user failed (${units.out.trim().slice(0, 100)})`],
    gpuPids: apps.code === 0 ? numbersOf(apps.out) : [-1],
    load5: Number(loadavg.split(" ")[1] ?? NaN),
    memAvailableGiB: memOf(meminfo)?.available ?? NaN,
    running: metricOf(metrics, "vllm:num_requests_running"),
    serverPids: top.code === 0 ? numbersOf(top.out) : [],
    waiting: metricOf(metrics, "vllm:num_requests_waiting"),
  }
}

// One 1 s sample; a GPU read that fails, or a throttle field that reads [N/A], reads as every bit, which throws the run out.
export const readSample = async (box: Box): Promise<Sample> => {
  const [loadavg, meminfo, gpu, metrics] = await Promise.all([
    box.read("/proc/loadavg").catch(() => ""),
    box.read("/proc/meminfo").catch(() => ""),
    box.run([
      "nvidia-smi",
      "--query-gpu=clocks.sm,temperature.gpu,clocks_event_reasons.active",
      "--format=csv,noheader,nounits",
    ]),
    box.metrics(),
  ])
  const [clock, temp, reasons] = gpu.out.split(",").map((field) => field.trim())
  const throttle = gpu.code === 0 ? Number(reasons || NaN) : NaN
  return {
    at: Date.now(),
    gpuClockMHz: Number(clock),
    gpuTempC: Number(temp),
    load1: Number(loadavg.split(" ")[0] ?? NaN),
    memAvailableGiB: memOf(meminfo)?.available ?? NaN,
    running: metricOf(metrics, "vllm:num_requests_running"),
    throttle: Number.isFinite(throttle) ? throttle : 0xffff,
    waiting: metricOf(metrics, "vllm:num_requests_waiting"),
  }
}

// Samples every everyMs until stopped, then hands back every sample.
export const startSampler = (read: () => Promise<Sample>, everyMs = 1000) => {
  const samples: Sample[] = []
  let going = true
  const loop = (async () => {
    while (going) {
      const started = Date.now()
      samples.push(await read())
      await Bun.sleep(Math.max(0, everyMs - (Date.now() - started)))
    }
  })()
  return {
    stop: async () => {
      going = false
      await loop
      return samples
    },
  }
}
