import { describe, expect, test } from "bun:test"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { readModelMetrics } from "../../../../../packages/scripts/src/local-model/live"
import {
  busyOf,
  commandArgv,
  type Figures,
  keepUp,
  type Machine,
  memOf,
  metricsBusy,
  type ModelConfig,
  type ModelDeps,
  type Ran,
  recordServer,
  sizeOf,
  useModel,
} from "../../../../../packages/scripts/src/local-model/model"
import {
  machineState,
  modelHold,
  modelServers,
  readModelState,
  statePath,
  writeMachineState,
} from "../../../../../packages/scripts/src/local-model/state"
import { peerRecordArgv } from "../../../../../packages/scripts/src/machine-record/record"
import { BEATS } from "../../../../../packages/scripts/src/ops-tick/tick"
import { JOBS } from "../../../../../packages/settings/src/jobs"

const KiB = 1024 * 1024
// the settings' measured figures for K and M
const K: Figures = { cap: 0.7, kvKiBPerToken: 12.77, overheadGiB: 6.65, weightsGiB: 21.86 }
const M: Figures = { cap: 0.75, kvKiBPerToken: 18.45, overheadGiB: 2.38, weightsGiB: 72.38 }
const meminfo = (availableGiB: number, totalGiB = 121) =>
  `MemTotal:       ${Math.round(totalGiB * KiB)} kB\nMemFree:        1000 kB\nMemAvailable:   ${Math.round(availableGiB * KiB)} kB\n`
const metrics = (running: number, waiting = 0) =>
  `# HELP vllm:num_requests_running Number of requests running.\nvllm:num_requests_running{engine="0",model_name="local"} ${running}.0\nvllm:num_requests_waiting{engine="0",model_name="local"} ${waiting}.0\n`
// a full page, as the speed reading needs: the counters and histograms beside the request gauges
const page = (tokens: number, itl: number, ttftSum: number, ttftCount: number, waiting = 0) =>
  `${metrics(1, waiting)}vllm:generation_tokens_total{engine="0",model_name="local"} ${tokens}\nvllm:inter_token_latency_seconds_sum{engine="0",model_name="local"} ${itl}\nvllm:time_to_first_token_seconds_sum{engine="0",model_name="local"} ${ttftSum}\nvllm:time_to_first_token_seconds_count{engine="0",model_name="local"} ${ttftCount}\n`
const SIZED = "${CONTAINER:-\n${PORT:-\n${GPU_MEMORY_UTILIZATION:-\n${MAX_NUM_SEQS:-\n"

type Box = {
  // a null reading is a /metrics that does not answer
  busy: Record<number, (number | null)[]>
  containers: Set<string>
  // the containers Docker brought back after a crash, each with the minutes its current run has lasted
  crashed?: Map<string, number>
  health: string[]
  memory: number[]
  // a port's whole /metrics pages, read before busy when set
  pages?: Record<number, string[]>
  // what docker update answers when it fails
  restartFails?: string
  serves: Record<string, string>
  // what ssh writes to stderr, which the runner puts after the command's own answer
  warning?: string
}

const PEER: Machine = { name: "spark-test", target: "me@spark-test" }
const HERE: Machine = { name: "spark-here" }
// the peer's reserve: the 15 GiB floor and two box runs of 2.25 GiB
const PEER_CONFIG: ModelConfig = {
  container: "local-vllm",
  drainMinutes: 30,
  idleMinutes: 30,
  keep: "k-model",
  minFreeGiB: 15,
  models: { "k-model": K, "m-model": M },
  reserveGiB: 19.5,
  sessionTokens: 65536,
}

// A stub machine: each argv's command answered from the box, every step named in order; nothing reaches a machine or Docker.
const stub = (box: Box, data: string, overrides: Partial<ModelDeps> = {}) => {
  const steps: string[] = []
  const calls: string[][] = []
  const holds: (string | null)[] = []
  let clock = Date.parse("2026-11-17T06:00:00.000Z")
  const next = <T>(list: T[] | undefined, last: T): T =>
    list && list.length > 1 ? list.shift()! : (list?.[0] ?? last)
  const deps: ModelDeps = {
    config: PEER_CONFIG,
    data,
    key: "/home/me/.ssh/playground_spark",
    machine: PEER,
    now: () => new Date(clock),
    record: async () => {},
    run: async (argv) => {
      calls.push(argv)
      expect(argv.slice(0, -1)).toEqual(commandArgv(deps.machine, deps.key, "").slice(0, -1))
      const command = argv.at(-1)!
      let found: RegExpExecArray | null
      if (
        (found = /^test -f ~\/models\/([a-z0-9.-]+)\/serve\.sh && echo found && grep /.exec(
          command,
        ))
      ) {
        steps.push(`serves ${found[1]}`)
        const text = box.serves[found[1]!]
        return text === undefined ? { code: 1, out: "" } : { code: 0, out: `found\n${text}` }
      }
      if (
        (found =
          /^CONTAINER=(\S+) PORT=(\d+) GPU_MEMORY_UTILIZATION=([0-9.]+) MAX_NUM_SEQS=(\d+) ~\/models\/([a-z0-9.-]+)\/serve\.sh$/.exec(
            command,
          ))
      ) {
        steps.push(`serve ${found[5]} as ${found[1]} on ${found[2]} at ${found[3]} for ${found[4]}`)
        box.containers.add(found[1]!)
        return { code: 0, out: "0123abcd\n" }
      }
      if (
        (found =
          /^docker inspect --format '\{\{\.State\.Running\}\} \{\{\.RestartCount\}\} \{\{\.State\.StartedAt\}\}' (\S+)$/.exec(
            command,
          ))
      ) {
        steps.push(`inspect ${found[1]}`)
        if (!box.containers.has(found[1]!)) return { code: 1, out: "Error: No such object" }
        const lasted = box.crashed?.get(found[1]!)
        const startedAt = new Date(clock - (lasted ?? 0) * 60_000).toISOString()
        return {
          code: 0,
          out: `true ${lasted === undefined ? 0 : 1} ${startedAt}\n${box.warning ?? ""}`,
        }
      }
      if ((found = /^docker rm -fv (\S+)$/.exec(command))) {
        steps.push(`stop ${found[1]}`)
        box.crashed?.delete(found[1]!)
        // docker rm -fv exits 0 for a name no container has, measured on Docker 29.6.2
        return {
          code: 0,
          out: box.containers.delete(found[1]!)
            ? `${found[1]}\n`
            : `Error response from daemon: No such container: ${found[1]}\n`,
        }
      }
      if ((found = /^docker update --restart unless-stopped (\S+)$/.exec(command))) {
        steps.push(`restart ${found[1]}`)
        return box.restartFails
          ? { code: 1, out: `${box.restartFails}\n` }
          : { code: 0, out: `${found[1]}\n` }
      }
      if (command === "cat /proc/meminfo") {
        steps.push("memory")
        return { code: 0, out: meminfo(next(box.memory, 100)) }
      }
      if ((found = /^curl -sf --max-time 5 http:\/\/127\.0\.0\.1:(\d+)\/metrics$/.exec(command))) {
        steps.push(`metrics ${found[1]}`)
        const pages = box.pages?.[Number(found[1])]
        if (pages?.length) return { code: 0, out: next(pages, "") }
        const readings = box.busy[Number(found[1])] ?? [0]
        const busy = (readings.length > 1 ? readings.shift() : readings[0]) as number | null
        return busy === null ? { code: 28, out: "" } : { code: 0, out: metrics(busy) }
      }
      if (
        (found =
          /^curl -s --max-time 5 -o \/dev\/null -w '%\{http_code\}' http:\/\/127\.0\.0\.1:(\d+)\/health$/.exec(
            command,
          ))
      ) {
        steps.push(`health ${found[1]}`)
        const status = next(box.health, "200")
        // curl exits 7 when nothing listens on the port
        return { code: status === "000" ? 7 : 0, out: `${status}${box.warning ?? ""}` }
      }
      throw new Error(`unexpected command: ${command}`)
    },
    say: () => {},
    sleep: async (ms) => {
      holds.push((await modelHold(data, deps.machine.name))?.for ?? null)
      clock += ms
    },
    ...overrides,
  }
  return { advance: (ms: number) => (clock += ms), calls, deps, holds, steps }
}

const WARNING = "Warning: Permanently added 'spark-test' to the list of known hosts.\n"
// what a look at a container reads when docker, or ssh to its machine, does not answer
const SILENT = [
  { code: 1, out: "failed to connect to the docker API at unix:///var/run/docker.sock\n" },
  { code: 255, out: "ssh: connect to host spark-test port 22: No route to host\n" },
]
// deps whose stop of a container fails, each look after it answering as given, or from the box when none is
const unstoppable = ({ deps }: ReturnType<typeof stub>, look?: Ran): ModelDeps => {
  let tried = false
  return {
    ...deps,
    run: async (argv, timeoutMs) => {
      const command = argv.at(-1)!
      if (command.startsWith("docker rm -fv ")) {
        tried = true
        return { code: 1, out: "boom\n" }
      }
      return tried && look && command.startsWith("docker inspect ")
        ? look
        : deps.run(argv, timeoutMs)
    },
  }
}

const scratch = () => mkdtempSync(join(tmpdir(), "local-model-"))
const box = (part: Partial<Box> = {}): Box => ({
  busy: {},
  containers: new Set(),
  health: ["200"],
  memory: [117.1],
  serves: { "k-model": SIZED, "m-model": SIZED },
  ...part,
})
const kServer = {
  busyAt: "2026-11-17T05:00:00.000Z",
  container: "local-vllm-k-model",
  maxSessions: 70,
  port: 8000,
  share: 0.7,
  startedAt: "2026-11-17T05:00:00.000Z",
}

describe("sizing a server from a memory reading (PG-2543)", () => {
  test("K and M on the idle peer take their working shares, and the sessions their KV cache leaves at 64k tokens", () => {
    // measured: 117.1 GiB free of 121 on the idle peer
    const idle = { available: 117.1, total: 121 }
    expect(sizeOf(idle, K, PEER_CONFIG)).toMatchObject({ maxSessions: 70, share: 0.7 })
    expect(sizeOf(idle, M, PEER_CONFIG)).toMatchObject({ maxSessions: 13, share: 0.75 })
  })

  test("this machine's 40 GiB reserve sizes K below its cap", () => {
    const here = { ...PEER_CONFIG, reserveGiB: 40 }
    expect(sizeOf({ available: 103, total: 121 }, K, here)).toMatchObject({
      maxSessions: 43,
      roomGiB: 63,
      share: 0.52,
    })
  })

  test("a reading that leaves no room for one session sizes to none", () => {
    // K serving at 0.70 leaves about 32 GiB free: M's weights alone do not fit there
    expect(sizeOf({ available: 32.4, total: 121 }, M, PEER_CONFIG).maxSessions).toBe(0)
    expect(sizeOf({ available: 10, total: 121 }, K, PEER_CONFIG)).toMatchObject({
      maxSessions: 0,
      share: 0,
    })
  })
})

describe("playground model use (PG-2543)", () => {
  test("K to M to K on the peer: holds, drains K, stops it by name, sizes M again, starts it; K comes back after M sits idle 30 minutes", async () => {
    const data = scratch()
    await writeMachineState(data, PEER.name, { servers: { "k-model": kServer } })
    const peer = box({
      busy: { 8000: [2, 0] },
      containers: new Set(["local-vllm-k-model"]),
      health: ["000", "200"],
      memory: [32.4, 32.4, 117.1, 26.3],
    })
    const { advance, deps, holds, steps } = stub(peer, data)
    expect(await useModel("m-model", deps)).toEqual({
      code: 0,
      line: "m-model serves on spark-test at 127.0.0.1:8000, share 0.75, up to 13 sessions, with 26.3 GiB free",
      started: true,
    })
    expect(steps).toEqual([
      "serves m-model",
      "inspect local-vllm-m-model",
      "memory",
      "metrics 8000",
      "metrics 8000",
      "stop local-vllm-k-model",
      "memory",
      "memory",
      "serve m-model as local-vllm-m-model on 8000 at 0.75 for 13",
      "inspect local-vllm-m-model",
      "restart local-vllm-m-model",
      "memory",
      "health 8000",
      "memory",
      "health 8000",
    ])
    // the hold is set from the first wait on: no new start on the peer while K drains and M loads
    expect(holds).toEqual(["m-model", "m-model", "m-model"])
    expect(await modelHold(data, PEER.name)).toBeNull()
    expect(Object.keys(await modelServers(data, PEER.name))).toEqual(["m-model"])

    // M busy keeps it up and K waits; 30 idle minutes after that stop M by name and bring K back
    steps.length = 0
    peer.busy = { 8000: [1] }
    expect(await keepUp(deps)).toBeNull()
    expect(steps).toEqual(["metrics 8000"])
    advance(29 * 60_000)
    peer.busy = { 8000: [0] }
    expect(await keepUp(deps)).toBeNull()
    advance(60_000)
    steps.length = 0
    peer.memory = [117.1, 30]
    peer.health = ["200"]
    expect(await keepUp(deps)).toBe(
      "m-model sat idle 30 minutes on spark-test, so playground model use stopped it; k-model serves on spark-test at 127.0.0.1:8000, share 0.7, up to 70 sessions, with 30 GiB free",
    )
    expect(steps).toEqual([
      "metrics 8000",
      "stop local-vllm-m-model",
      "serves k-model",
      "inspect local-vllm-k-model",
      "memory",
      "serve k-model as local-vllm-k-model on 8000 at 0.7 for 70",
      "inspect local-vllm-k-model",
      "restart local-vllm-k-model",
      "memory",
      "health 8000",
    ])
    expect(Object.keys(await modelServers(data, PEER.name))).toEqual(["k-model"])
    // with the kept model serving, the beat reads its /metrics for the local gate and checks it
    steps.length = 0
    expect(await keepUp(deps)).toBeNull()
    expect(steps).toEqual(["metrics 8000", "serves k-model", "inspect local-vllm-k-model"])
  })

  test("starts beside the running model when the reading holds a session of both, with no hold and nothing stopped", async () => {
    const data = scratch()
    await writeMachineState(data, HERE.name, { servers: { "k-model": kServer } })
    const here = box({ containers: new Set(["local-vllm-k-model"]), memory: [100, 30] })
    const { deps, holds, steps } = stub(here, data, {
      config: { ...PEER_CONFIG, reserveGiB: 15 },
      machine: HERE,
    })
    expect(await useModel("m-model", deps)).toEqual({
      code: 0,
      line: "m-model serves on spark-here at 127.0.0.1:8001, share 0.7, up to 8 sessions, beside k-model, with 30 GiB free",
      started: true,
    })
    expect(steps).toEqual([
      "serves m-model",
      "inspect local-vllm-m-model",
      "memory",
      "serve m-model as local-vllm-m-model on 8001 at 0.7 for 8",
      "inspect local-vllm-m-model",
      "restart local-vllm-m-model",
      "memory",
      "health 8001",
    ])
    expect(holds).toEqual([])
    expect(Object.keys(await modelServers(data, HERE.name)).sort()).toEqual(["k-model", "m-model"])
  })

  test("refuses with the reading when not even one session fits once the wait for memory runs out", async () => {
    const data = scratch()
    const { deps, steps } = stub(box({ memory: [60] }), data)
    expect(await useModel("m-model", deps)).toEqual({
      code: 1,
      line: "spark-test has 60 GiB free; above its 19.5 GiB reserve that leaves 40.5 GiB, a share of 0.33, which holds no 65536-token session of m-model, so nothing started",
    })
    expect(steps.filter((step) => step === "memory").length).toBeGreaterThan(2)
    expect(steps.some((step) => step.startsWith("serve "))).toBe(false)
    expect(await modelHold(data, PEER.name)).toBeNull()
  })

  test("a call that set no hold leaves another run's hold standing", async () => {
    const data = scratch()
    const other = { for: "k-model", since: "2026-11-17T06:00:01.000Z" }
    const run = stub(box({ memory: [60] }), data, {
      // another swap sets its hold while this start waits for memory
      sleep: async (ms) => {
        if (!(await modelHold(data, PEER.name)))
          await writeMachineState(data, PEER.name, { hold: other })
        run.advance(ms)
      },
    })
    expect((await useModel("m-model", run.deps)).code).toBe(1)
    expect(await modelHold(data, PEER.name)).toEqual(other)
  })

  test("refuses a name with no serve.sh, one with no sizing figures, and one that could name a path, running nothing", async () => {
    const data = scratch()
    const { deps, steps } = stub(box(), data)
    expect(await useModel("q-model", deps)).toEqual({
      code: 1,
      line: "localModels.models has no sizing figures for q-model, so nothing changed: add its cap, weightsGiB, overheadGiB and kvKiBPerToken",
    })
    for (const name of ["../k-model", "K-Model", "-rf", "k model", ""])
      expect((await useModel(name, deps)).code).toBe(1)
    expect(steps).toEqual([])
    const bare = stub(box({ serves: {} }), data)
    expect(await useModel("m-model", bare.deps)).toEqual({
      code: 1,
      line: "spark-test has no ~/models/m-model/serve.sh, so nothing changed",
    })
    expect(bare.steps).toEqual(["serves m-model"])
  })

  test("a serve.sh that does not take the size from its environment is refused, so its hard-coded share never starts unsized", async () => {
    const data = scratch()
    const { deps, steps } = stub(box({ serves: { "m-model": "${CONTAINER:-\n" } }), data)
    expect((await useModel("m-model", deps)).line).toBe(
      "~/models/m-model/serve.sh on spark-test does not take PORT, GPU_MEMORY_UTILIZATION, MAX_NUM_SEQS from its environment, so it cannot be sized and nothing changed",
    )
    expect(steps).toEqual(["serves m-model"])
  })

  test("never stops a container it did not start: one under its own name but not in the state, or the hand-started local-vllm", async () => {
    const data = scratch()
    const claimed = stub(box({ containers: new Set(["local-vllm-m-model"]) }), data)
    expect(await useModel("m-model", claimed.deps)).toEqual({
      code: 1,
      line: "local-vllm-m-model on spark-test was not started by playground model use, so it is left as it is: check it, or remove it by hand and run playground model use m-model again",
    })
    expect(claimed.steps).toEqual(["serves m-model", "inspect local-vllm-m-model"])
    // the hand-started server holds the memory; the start waits, refuses, and leaves it running
    const hand = box({ containers: new Set(["local-vllm"]), memory: [32.4] })
    const handStart = stub(hand, data)
    expect((await useModel("m-model", handStart.deps)).code).toBe(1)
    expect(handStart.steps.some((step) => step.startsWith("stop"))).toBe(false)
    expect(hand.containers.has("local-vllm")).toBe(true)
    expect(await readModelState(data)).toEqual({})
  })

  test("stops the server it just started when free memory falls under 15 GiB while it loads", async () => {
    const data = scratch()
    const { deps, steps } = stub(box({ health: ["000"], memory: [117.1, 14] }), data)
    expect(await useModel("m-model", deps)).toEqual({
      code: 1,
      line: "free memory on spark-test fell to 14 GiB while m-model loaded, under 15 GiB, so playground model use stopped local-vllm-m-model",
    })
    expect(steps).toEqual([
      "serves m-model",
      "inspect local-vllm-m-model",
      "memory",
      "serve m-model as local-vllm-m-model on 8000 at 0.75 for 13",
      "inspect local-vllm-m-model",
      "restart local-vllm-m-model",
      "memory",
      "stop local-vllm-m-model",
    ])
    expect(await modelServers(data, PEER.name)).toEqual({})
  })

  // a server this command started, crashed a minute ago, its port refusing connections
  const crashedK = () =>
    box({
      containers: new Set(["local-vllm-k-model"]),
      crashed: new Map([["local-vllm-k-model", 1]]),
      health: ["000"],
    })

  test.each(SILENT)(
    "PG-4508 a restart whose stop fails keeps its row while the look after it reads $out",
    async (look) => {
      const data = scratch()
      await writeMachineState(data, PEER.name, { servers: { "k-model": kServer } })
      const run = stub(crashedK(), data)
      expect(await useModel("k-model", unstoppable(run, look))).toEqual({
        code: 1,
        line: "docker rm -fv local-vllm-k-model failed on spark-test, so nothing started",
      })
      expect(run.steps.some((step) => step.startsWith("serve "))).toBe(false)
      expect(await modelServers(data, PEER.name)).toEqual({ "k-model": kServer })
    },
  )

  test("PG-4508 a swap whose stop fails keeps the running model's row while docker does not answer", async () => {
    const data = scratch()
    await writeMachineState(data, PEER.name, { servers: { "k-model": kServer } })
    const run = stub(box({ containers: new Set(["local-vllm-k-model"]), memory: [32.4] }), data)
    expect(await useModel("m-model", unstoppable(run, SILENT[0]))).toEqual({
      code: 1,
      line: "docker rm -fv local-vllm-k-model failed on spark-test, so nothing started",
    })
    expect(await modelServers(data, PEER.name)).toEqual({ "k-model": kServer })
    expect(await modelHold(data, PEER.name)).toBeNull()
  })

  // docker's words, which can differ between its versions
  test.each([
    "Error: No such object: local-vllm-k-model",
    "error: no such object: local-vllm-k-model",
    "Error response from daemon: No such container: local-vllm-k-model",
  ])("PG-4508 a restart whose stop fails goes on once docker says %s", async (out) => {
    const data = scratch()
    await writeMachineState(data, PEER.name, { servers: { "k-model": kServer } })
    const run = stub(crashedK(), data)
    await useModel("k-model", unstoppable(run, { code: 1, out }))
    expect(run.steps.some((step) => step.startsWith("serve k-model"))).toBe(true)
  })

  test.each([
    ["docker still shows it", undefined],
    ["docker does not answer", SILENT[0]],
  ])(
    "PG-4508 a server whose stop fails when memory runs low keeps its row and may still run: %s",
    async (_, look) => {
      const data = scratch()
      const peer = box({ health: ["000"], memory: [117.1, 14] })
      expect(await useModel("m-model", unstoppable(stub(peer, data), look))).toEqual({
        code: 1,
        line: "free memory on spark-test fell to 14 GiB while m-model loaded, under 15 GiB, but docker rm -fv local-vllm-m-model failed, so it may still run: check it, or stop it by hand",
      })
      expect((await modelServers(data, PEER.name))["m-model"]?.container).toBe("local-vllm-m-model")
    },
  )

  test("PG-4508 a server just started keeps its row when docker does not answer the look at it", async () => {
    const data = scratch()
    const { deps, steps } = stub(box(), data)
    const { run } = deps
    deps.run = async (argv, timeoutMs) =>
      steps.some((step) => step.startsWith("serve ")) && argv.at(-1)!.startsWith("docker inspect ")
        ? SILENT[0]!
        : run(argv, timeoutMs)
    expect((await useModel("m-model", deps)).started).toBe(true)
    expect(Object.keys(await modelServers(data, PEER.name))).toEqual(["m-model"])
  })

  test("a drain that outlasts drainMinutes keeps K serving and lifts the hold", async () => {
    const data = scratch()
    await writeMachineState(data, PEER.name, { servers: { "k-model": kServer } })
    const { deps, steps } = stub(
      box({ busy: { 8000: [3] }, containers: new Set(["local-vllm-k-model"]), memory: [32.4] }),
      data,
    )
    expect((await useModel("m-model", deps)).line).toBe(
      "k-model still has 3 requests running or waiting after 30 minutes, so it keeps serving",
    )
    expect(steps.some((step) => step.startsWith("stop"))).toBe(false)
    expect(await modelHold(data, PEER.name)).toBeNull()
    expect(Object.keys(await modelServers(data, PEER.name))).toEqual(["k-model"])
  })

  test("a /metrics that does not answer is waited on while its container runs, and a stopped one ends the wait", async () => {
    const data = scratch()
    await writeMachineState(data, PEER.name, { servers: { "k-model": kServer } })
    const silent = stub(
      box({ busy: { 8000: [null] }, containers: new Set(["local-vllm-k-model"]), memory: [32.4] }),
      data,
    )
    expect((await useModel("m-model", silent.deps)).line).toBe(
      "k-model still does not answer /metrics while it runs after 30 minutes, so it keeps serving",
    )
    expect(silent.steps.some((step) => step.startsWith("stop"))).toBe(false)
    const gone = box({ busy: { 8000: [null] }, memory: [32.4, 117.1] })
    const stopped = stub(gone, data)
    expect((await useModel("m-model", stopped.deps)).code).toBe(0)
    expect(stopped.steps.slice(0, 5)).toEqual([
      "serves m-model",
      "inspect local-vllm-m-model",
      "memory",
      "metrics 8000",
      "inspect local-vllm-k-model",
    ])
  })

  test.each(SILENT)(
    "PG-4508 a swap waits for a server whose /metrics is silent while the look at it reads $out",
    async (look) => {
      const data = scratch()
      await writeMachineState(data, PEER.name, { servers: { "k-model": kServer } })
      const { deps, steps } = stub(
        box({
          busy: { 8000: [null] },
          containers: new Set(["local-vllm-k-model"]),
          memory: [32.4],
        }),
        data,
      )
      const { run } = deps
      deps.run = async (argv, timeoutMs) =>
        /^docker inspect .* local-vllm-k-model$/.test(argv.at(-1)!) ? look : run(argv, timeoutMs)
      expect(await useModel("m-model", deps)).toEqual({
        code: 1,
        line: "k-model still answers neither /metrics nor docker inspect after 30 minutes, so it is left as it is",
      })
      expect(steps.some((step) => step.startsWith("stop "))).toBe(false)
      expect(await modelServers(data, PEER.name)).toEqual({ "k-model": kServer })
    },
  )

  test("PG-4508 a swap ends its wait once docker answers that the silent server does not run", async () => {
    const data = scratch()
    await writeMachineState(data, PEER.name, { servers: { "k-model": kServer } })
    const peer = { ...crashedK(), busy: { 8000: [null] }, health: ["200"], memory: [32.4, 117.1] }
    const { deps, holds, steps } = stub(peer, data)
    expect((await useModel("m-model", deps)).started).toBe(true)
    expect(steps).toContain("stop local-vllm-k-model")
    expect(holds).toEqual([])
  })

  test("a peer that does not answer over ssh is named, not read as a missing serve.sh", async () => {
    const data = scratch()
    const { deps } = stub(box(), data, {
      run: async () => ({
        code: 255,
        out: "ssh: connect to host spark-test port 22: No route to host\n",
      }),
    })
    expect((await useModel("m-model", deps)).line).toBe(
      "spark-test did not answer over ssh (ssh: connect to host spark-test port 22: No route to host), so nothing changed",
    )
  })

  test("a container name or port in the state file of any other shape is never sent to a shell", async () => {
    for (const [field, value] of [
      ["container", "local-vllm-k-model;true"],
      ["port", "8000;true"],
    ] as const) {
      const data = scratch()
      const odd = { ...kServer, [field]: value } as unknown as typeof kServer
      await writeMachineState(data, PEER.name, { servers: { "k-model": odd } })
      // a silent /metrics, so the drain would ask docker whether that container runs
      const { calls, deps, steps } = stub(box({ busy: { 8000: [null] }, memory: [32.4] }), data)
      expect((await useModel("m-model", deps)).line).toBe(
        `the state file's entry for k-model on spark-test (container ${odd.container}, port ${odd.port}) is not one playground model use starts, so nothing changed: fix or remove it in ${statePath(data)}`,
      )
      expect(await modelHold(data, PEER.name)).toBeNull()
      deps.config = { ...PEER_CONFIG, keep: "m-model" }
      await keepUp(deps)
      expect(calls.some((argv) => argv.at(-1)!.includes(value))).toBe(false)
      expect(steps.some((step) => /^(stop|metrics|inspect local-vllm-k-model)/.test(step))).toBe(
        false,
      )
      expect(Object.keys(await modelServers(data, PEER.name))).toEqual(["k-model"])
    }
  })

  test("PG-3784 the kept model's own entry with an odd port never reaches a shell, though its container runs or crashed", async () => {
    const container = "local-vllm-k-model"
    for (const crashed of [new Map<string, number>(), new Map([[container, 1]])]) {
      const data = scratch()
      const odd = { ...kServer, port: "8000;true" } as unknown as typeof kServer
      await writeMachineState(data, PEER.name, {
        refused: { at: "2026-11-17T05:55:00.000Z", line: "k-model did not answer" },
        servers: { "k-model": odd },
      })
      const { calls, deps } = stub(box({ containers: new Set([container]), crashed }), data)
      await keepUp(deps)
      expect(calls.some((argv) => argv.at(-1)!.includes("8000;true"))).toBe(false)
    }
  })

  test("a swap already running holds every other start, and a hold a killed run left behind is lifted", async () => {
    const data = scratch()
    await writeMachineState(data, PEER.name, {
      hold: { for: "k-model", since: "2026-11-17T05:50:00.000Z" },
    })
    const { deps } = stub(box(), data)
    expect((await useModel("m-model", deps)).line).toBe(
      "a swap to k-model has run on spark-test since 2026-11-17T05:50:00.000Z, so nothing changed",
    )
    await writeMachineState(data, PEER.name, {
      hold: { for: "k-model", since: "2026-11-16T05:50:00.000Z" },
    })
    expect((await useModel("m-model", deps)).code).toBe(0)
    expect(await modelHold(data, PEER.name)).toBeNull()
  })

  test("records the container on its own machine through the machine record's add, and a failed write never fails the start", async () => {
    const data = scratch()
    const recorded: { entries: { kind: string; path: string }[]; where: string }[] = []
    const { deps } = stub(box(), data, {
      record: async (entries, where) => void recorded.push({ entries, where }),
    })
    expect((await useModel("k-model", deps)).code).toBe(0)
    expect(recorded).toEqual([
      {
        entries: [
          expect.objectContaining({
            kind: "container",
            path: "docker container local-vllm-k-model",
          }),
        ],
        where: "peer",
      },
      {
        entries: [expect.objectContaining({ kind: "file", path: statePath(data) })],
        where: "here",
      },
    ])
    const failing = stub(box(), scratch(), {
      machine: HERE,
      record: async () => {
        throw new Error("no record")
      },
    })
    expect((await useModel("k-model", failing.deps)).code).toBe(0)
  })

  test.each([
    ["here", HERE],
    ["on the peer", PEER],
  ])("PG-3784 a start %s sets its container to come back after a reboot", async (_, machine) => {
    const { calls, deps } = stub(box(), scratch(), { machine })
    expect((await useModel("k-model", deps)).code).toBe(0)
    expect(calls).toContainEqual(
      commandArgv(machine, deps.key, "docker update --restart unless-stopped local-vllm-k-model"),
    )
  })

  test("PG-3784 a restart policy that does not take is named in the start's line, and the server keeps running", async () => {
    const data = scratch()
    const { deps, steps } = stub(box({ restartFails: "Restart policy cannot be updated" }), data)
    const started = await useModel("k-model", deps)
    expect(started).toMatchObject({ code: 0, started: true })
    expect(started.line).toEndWith(
      "; docker update --restart unless-stopped local-vllm-k-model failed, so a reboot leaves it down: Restart policy cannot be updated",
    )
    expect(steps).not.toContain("stop local-vllm-k-model")
    expect(Object.keys(await modelServers(data, PEER.name))).toEqual(["k-model"])
  })

  test("PG-3784 a kept model Docker brought back after a crash is sized and started again, not read as serving", async () => {
    const data = scratch()
    await writeMachineState(data, PEER.name, { servers: { "k-model": kServer } })
    const container = "local-vllm-k-model"
    const peer = box({
      containers: new Set([container]),
      crashed: new Map([[container, 14]]),
      health: ["000", "200"],
      memory: [60],
    })
    const { deps, steps } = stub(peer, data)
    expect(await keepUp(deps)).toBe(
      "k-model serves on spark-test at 127.0.0.1:8000, share 0.33, up to 14 sessions, with 60 GiB free",
    )
    expect(steps).toEqual([
      "metrics 8000",
      "serves k-model",
      `inspect ${container}`,
      "health 8000",
      `stop ${container}`,
      "memory",
      `serve k-model as ${container} on 8000 at 0.33 for 14`,
      `inspect ${container}`,
      `restart ${container}`,
      "memory",
      "health 8000",
    ])
  })

  test.each([
    ["", undefined],
    [", and a warning follows docker's answer and /health's", WARNING],
  ])(
    "PG-3784 a kept model that crashed and answers again is left to serve%s",
    async (_, warning) => {
      const data = scratch()
      await writeMachineState(data, PEER.name, { servers: { "k-model": kServer } })
      const container = "local-vllm-k-model"
      const peer = box({
        containers: new Set([container]),
        crashed: new Map([[container, 1]]),
        warning,
      })
      const { deps, steps } = stub(peer, data)
      expect(await keepUp(deps)).toBeNull()
      expect(steps).toEqual([
        "metrics 8000",
        "serves k-model",
        `inspect ${container}`,
        "health 8000",
      ])
    },
  )

  test("PG-3784 a kept model that crashed once and has served since is left alone while it is too busy to answer", async () => {
    const data = scratch()
    await writeMachineState(data, PEER.name, { servers: { "k-model": kServer } })
    const container = "local-vllm-k-model"
    const peer = box({
      busy: { 8000: [null] },
      containers: new Set([container]),
      crashed: new Map([[container, 15]]),
      health: ["000"],
    })
    const { deps, steps } = stub(peer, data)
    expect(await keepUp(deps)).toBeNull()
    expect(steps).toEqual(["metrics 8000", "serves k-model", `inspect ${container}`])
  })

  test.each([
    ["", undefined],
    [", and a warning follows docker's answer", WARNING],
  ])(
    "PG-3784 a swap waits for a server that crashed once and has served since, though its /metrics is silent%s",
    async (_, warning) => {
      const data = scratch()
      await writeMachineState(data, PEER.name, { servers: { "k-model": kServer } })
      const container = "local-vllm-k-model"
      const peer = box({
        busy: { 8000: [null] },
        containers: new Set([container]),
        crashed: new Map([[container, 15]]),
        memory: [32.4],
        warning,
      })
      const { deps, steps } = stub(peer, data)
      expect((await useModel("m-model", deps)).line).toBe(
        "k-model still does not answer /metrics while it runs after 30 minutes, so it keeps serving",
      )
      expect(steps.some((step) => step.startsWith("stop"))).toBe(false)
    },
  )

  test.each([
    ["ssh fails", { code: 255, out: "No route to host\n" }, "exit 255: No route to host"],
    ["the runner ends a call that hangs", { code: 143, out: "" }, "exit 143: no output"],
  ])(
    "PG-4722 a kept model that crashed is left as it is when %s for the /health call alone",
    async (_, look, why) => {
      const data = scratch()
      await writeMachineState(data, PEER.name, { servers: { "k-model": kServer } })
      const { deps, steps } = stub(crashedK(), data)
      const { run } = deps
      deps.run = async (argv, timeoutMs) =>
        argv.at(-1)!.startsWith("curl -s ") ? look : run(argv, timeoutMs)
      expect(await useModel("k-model", deps)).toEqual({
        code: 1,
        line: `the /health call to k-model on spark-test failed (${why}), so nothing changed`,
      })
      expect(steps).toEqual(["serves k-model", "inspect local-vllm-k-model"])
      expect(await modelServers(data, PEER.name)).toEqual({ "k-model": kServer })
    },
  )

  test("PG-4722 a new server that answers 200 with a warning after it reads as serving", async () => {
    const data = scratch()
    const { deps } = stub(box({ warning: WARNING }), data)
    expect(await useModel("k-model", deps)).toMatchObject({ code: 0, started: true })
  })

  test("PG-4722 after a refusal, a kept model that answers 200 with a warning after it is not named as silent", async () => {
    const data = scratch()
    await writeMachineState(data, PEER.name, {
      refused: { at: "2026-11-17T05:55:00.000Z", line: "no room for k-model" },
      servers: { "k-model": kServer },
    })
    const peer = box({ containers: new Set(["local-vllm-k-model"]), warning: WARNING })
    expect(await keepUp(stub(peer, data).deps)).toBeNull()
    expect((await machineState(data, PEER.name)).refused).toBeUndefined()
  })

  test("PG-3784 another model that keeps crashing is silent, not busy, so its idle stop brings the kept one back", async () => {
    const data = scratch()
    const container = "local-vllm-m-model"
    await writeMachineState(data, PEER.name, { servers: { "m-model": { ...kServer, container } } })
    const peer = box({
      busy: { 8000: [null] },
      containers: new Set([container]),
      crashed: new Map([[container, 1]]),
    })
    const { deps, steps } = stub(peer, data)
    expect(await keepUp(deps)).toStartWith("m-model sat idle 30 minutes on spark-test")
    expect(steps.slice(0, 3)).toEqual(["metrics 8000", `inspect ${container}`, `stop ${container}`])
    expect(Object.keys(await modelServers(data, PEER.name))).toEqual(["k-model"])
  })

  test("the keep beat asks for the kept model when nothing serves, and says a repeated refusal again only 6 hours after it was last sent (PG-3784)", async () => {
    const data = scratch()
    const { advance, deps } = stub(box({ serves: {} }), data, { machine: HERE })
    const refused = "spark-here has no ~/models/k-model/serve.sh, so nothing changed"
    expect(await keepUp(deps)).toBe(refused)
    advance(5 * 60_000)
    expect(await keepUp(deps)).toBeNull()
    advance(6 * 3_600_000 - 5 * 60_000 - 1)
    expect(await keepUp(deps)).toBeNull()
    advance(1)
    expect(await keepUp(deps)).toBe(refused)
    advance(5 * 60_000)
    expect(await keepUp(deps)).toBeNull()
    expect((await machineState(data, HERE.name)).refused).toEqual({
      at: "2026-11-17T12:00:00.000Z",
      line: refused,
    })
  })

  test("PG-3784 a start whose load ran out of time is said again 6 hours later while the model still does not answer", async () => {
    const data = scratch()
    const peer = box({ health: ["000"] })
    const { advance, deps } = stub(peer, data)
    const refused =
      "k-model does not answer /health on spark-test; it is left running as local-vllm-k-model"
    expect(await keepUp(deps)).toBe(refused)
    advance(5 * 60_000)
    expect(await keepUp(deps)).toBeNull()
    advance(6 * 3_600_000)
    expect(await keepUp(deps)).toBe(refused)
    peer.health = ["200"]
    expect(await keepUp(deps)).toBeNull()
    expect((await machineState(data, PEER.name)).refused).toBeUndefined()
  })

  test("PG-3784 a peer that answers ssh again with its model silent is named for the model, not for ssh", async () => {
    const data = scratch()
    const { advance, deps } = stub(box({ health: ["000"] }), data)
    const answers = deps.run
    const silent =
      "k-model does not answer /health on spark-test; it is left running as local-vllm-k-model"
    expect(await keepUp(deps)).toBe(silent)
    advance(5 * 60_000)
    deps.run = async () => ({ code: 255, out: "No route to host" })
    expect(await keepUp(deps)).toBe(
      "spark-test did not answer over ssh (No route to host), so nothing changed",
    )
    deps.run = answers
    advance(5 * 60_000)
    expect(await keepUp(deps)).toBe(silent)
    advance(5 * 60_000)
    expect(await keepUp(deps)).toBeNull()
    advance(6 * 3_600_000)
    expect(await keepUp(deps)).toBe(silent)
  })

  test("PG-3784 a kept model started by hand after a refusal is not named as silent while it loads", async () => {
    const data = scratch()
    const container = "local-vllm-k-model"
    const refused = { at: "2026-11-17T05:55:00.000Z", line: "no room for k-model" }
    await writeMachineState(data, PEER.name, {
      refused,
      servers: { "k-model": { ...kServer, startedAt: "2026-11-17T05:58:00.000Z" } },
    })
    const peer = box({ containers: new Set([container]), health: ["000"] })
    const { advance, deps } = stub(peer, data)
    expect(await keepUp(deps)).toBeNull()
    expect((await machineState(data, PEER.name)).refused).toEqual(refused)
    advance(13 * 60_000)
    expect(await keepUp(deps)).toBe(
      "k-model does not answer /health on spark-test; it is left running as local-vllm-k-model",
    )
  })

  test("an entry the keep beat skips is no model asked for: the kept model starts, and ops hears of the entry once in 6 hours", async () => {
    const data = scratch()
    const odd = { ...kServer, container: "local-vllm-m-model", port: "8000;true" }
    await writeMachineState(data, PEER.name, {
      servers: { "m-model": odd as unknown as typeof kServer },
    })
    const { advance, calls, deps, steps } = stub(box(), data)
    const skipped = `the state file's entry for m-model on spark-test (container local-vllm-m-model, port 8000;true) is not one playground model use starts, so the keep beat skips it: fix or remove it in ${statePath(data)}`
    const first = await keepUp(deps)
    expect(first).toStartWith(`${skipped}; `)
    expect(steps).toContain("serve k-model as local-vllm-k-model on 8000 at 0.7 for 70")
    expect(await keepUp(deps)).toBeNull()
    advance(6 * 3_600_000)
    expect(await keepUp(deps)).toBe(skipped)
    expect(await keepUp(deps)).toBeNull()
    expect(calls.some((argv) => argv.at(-1)!.includes("8000;true"))).toBe(false)
    // once the entry is fixed and broken again, ops hears of it again
    const told = await machineState(data, PEER.name)
    const { "m-model": _, ...fixed } = told.servers!
    await writeMachineState(data, PEER.name, { ...told, servers: fixed })
    expect(await keepUp(deps)).toBeNull()
    await writeMachineState(data, PEER.name, {
      ...(await machineState(data, PEER.name)),
      servers: { ...fixed, "m-model": odd as unknown as typeof kServer },
    })
    expect(await keepUp(deps)).toBe(skipped)
  })

  test("the state file keeps each machine's servers under its name, the shape the local-worker gate reads", async () => {
    const data = scratch()
    const { deps } = stub(box({ memory: [103] }), data, {
      config: { ...PEER_CONFIG, reserveGiB: 40 },
      machine: HERE,
    })
    expect((await useModel("k-model", deps)).code).toBe(0)
    expect(statePath(data)).toBe(join(data, "models", "state.json"))
    expect(await Bun.file(statePath(data)).json()).toEqual({
      machines: {
        "spark-here": {
          servers: {
            "k-model": {
              busyAt: "2026-11-17T06:00:00.000Z",
              container: "local-vllm-k-model",
              maxSessions: 43,
              port: 8000,
              share: 0.52,
              startedAt: "2026-11-17T06:00:00.000Z",
            },
          },
        },
      },
    })
  })

  test("a restart sizes from a fresh reading, never from the share the state file kept", async () => {
    const data = scratch()
    // K was sized at 0.70 before a reboot; its container is gone and 60 GiB is free now
    await writeMachineState(data, PEER.name, { servers: { "k-model": kServer } })
    const { deps, steps } = stub(box({ memory: [60] }), data)
    expect((await useModel("k-model", deps)).line).toBe(
      "k-model serves on spark-test at 127.0.0.1:8000, share 0.33, up to 14 sessions, with 60 GiB free",
    )
    expect(steps).toEqual([
      "serves k-model",
      "inspect local-vllm-k-model",
      "stop local-vllm-k-model",
      "memory",
      "serve k-model as local-vllm-k-model on 8000 at 0.33 for 14",
      "inspect local-vllm-k-model",
      "restart local-vllm-k-model",
      "memory",
      "health 8000",
    ])
    expect((await modelServers(data, PEER.name))["k-model"]).toMatchObject({
      maxSessions: 14,
      share: 0.33,
    })
  })

  test("no command model use or the keep beat sends holds gh, a git credential helper, docker login or a keyring read", async () => {
    const data = scratch()
    await writeMachineState(data, PEER.name, { servers: { "k-model": kServer } })
    const peer = box({
      busy: { 8000: [2, 0] },
      containers: new Set(["local-vllm-k-model"]),
      memory: [32.4, 117.1, 26.3],
    })
    const { advance, calls, deps } = stub(peer, data)
    // a swap, the beat's idle stop and the kept model's start, and a start beside it
    expect((await useModel("m-model", deps)).code).toBe(0)
    advance(31 * 60_000)
    peer.memory = [117.1, 30]
    expect(await keepUp(deps)).toContain("k-model serves")
    peer.memory = [100, 30]
    deps.config = { ...PEER_CONFIG, reserveGiB: 15 }
    expect((await useModel("m-model", deps)).code).toBe(0)
    expect(calls.length).toBeGreaterThan(10)
    // a peer start's machine record entry goes over its own ssh, past the stub's record seam
    for (const argv of [...calls, peerRecordArgv("<key>", "box@peer", "~/playground", "add")]) {
      expect(argv[0]).toBe("ssh")
      const text = argv.join(" ")
      expect(text).not.toMatch(/(^|[\s;&|(])gh(\s|$)/)
      expect(text).not.toMatch(
        /credential|docker login|secret-tool|keyring|keychain|DBUS|security find|git /,
      )
    }
  })

  test("a usage pause leaves the models up: the keep beat runs in ops-tick and the tunnel in its own job, neither marked as calling a Claude model", () => {
    expect(BEATS.find((beat) => beat.name === "model-keep")).toMatchObject({ cron: "*/5 * * * *" })
    expect(JOBS["ops-tick"]!.callsModel).toBe(false)
    expect(JOBS["ops-model-tunnel"]!.callsModel).toBe(false)
  })

  test("a state file that does not read throws rather than read as no servers", async () => {
    const data = scratch()
    await Bun.write(statePath(data), "{not json")
    await expect(modelServers(data, HERE.name)).rejects.toThrow()
  })
})

describe("the keep beat reads each server's /metrics (PG-2559, PG-2604)", () => {
  // M loaded on request an hour ago, past the 30 idle minutes, with K kept
  const mServer = { ...kServer, container: "local-vllm-m-model", maxSessions: 13, share: 0.75 }

  test("PG-2604 a silent /metrics on a running container past idleMinutes is no idle time, so the server is not stopped", async () => {
    const data = scratch()
    await writeMachineState(data, PEER.name, { servers: { "m-model": mServer } })
    const peer = box({ busy: { 8000: [null] }, containers: new Set(["local-vllm-m-model"]) })
    const { deps, steps } = stub(peer, data)
    expect(await keepUp(deps)).toBeNull()
    expect(steps).toEqual(["metrics 8000", "inspect local-vllm-m-model"])
    expect(peer.containers.has("local-vllm-m-model")).toBe(true)
    expect((await modelServers(data, PEER.name))["m-model"]?.busyAt).toBe(
      "2026-11-17T06:00:00.000Z",
    )
  })

  test.each(SILENT)(
    "PG-4715 a silent /metrics past idleMinutes stops nothing while the look at the container reads $out",
    async (look) => {
      const data = scratch()
      await writeMachineState(data, PEER.name, { servers: { "m-model": mServer } })
      const peer = box({ busy: { 8000: [null] }, containers: new Set(["local-vllm-m-model"]) })
      const { deps, steps } = stub(peer, data)
      const { run } = deps
      deps.run = async (argv, timeoutMs) =>
        argv.at(-1)!.startsWith("docker inspect ") ? look : run(argv, timeoutMs)
      expect(await keepUp(deps)).toBeNull()
      expect(steps).toEqual(["metrics 8000"])
      expect(await modelServers(data, PEER.name)).toEqual({ "m-model": mServer })
    },
  )

  test("PG-4715 a silent server docker restarted once is not stopped past idleMinutes, though a warning follows docker's answer", async () => {
    const data = scratch()
    await writeMachineState(data, PEER.name, { servers: { "m-model": mServer } })
    const container = "local-vllm-m-model"
    const peer = box({
      busy: { 8000: [null] },
      containers: new Set([container]),
      crashed: new Map([[container, 15]]),
      warning: WARNING,
    })
    const { deps, steps } = stub(peer, data)
    expect(await keepUp(deps)).toBeNull()
    expect(steps).toEqual(["metrics 8000", `inspect ${container}`])
  })

  test("PG-4715 a server whose container docker calls gone loses its row past idleMinutes, and the kept one comes back", async () => {
    const data = scratch()
    await writeMachineState(data, PEER.name, { servers: { "m-model": mServer } })
    const { deps, steps } = stub(box({ busy: { 8000: [null] } }), data)
    expect(await keepUp(deps)).toContain("k-model serves on spark-test")
    expect(steps.slice(0, 3)).toEqual([
      "metrics 8000",
      "inspect local-vllm-m-model",
      "stop local-vllm-m-model",
    ])
    expect(Object.keys(await modelServers(data, PEER.name))).toEqual(["k-model"])
  })

  test("PG-4715 an idle server whose stop fails keeps its row and its last busy time", async () => {
    const data = scratch()
    await writeMachineState(data, PEER.name, { servers: { "m-model": mServer } })
    const run = stub(box({ containers: new Set(["local-vllm-m-model"]) }), data)
    expect(await keepUp(unstoppable(run))).toBeNull()
    expect(await modelServers(data, PEER.name)).toEqual({ "m-model": mServer })
  })

  test("PG-4715 a server with requests past idleMinutes is not stopped, and its idle time starts again", async () => {
    const data = scratch()
    await writeMachineState(data, PEER.name, { servers: { "m-model": mServer } })
    const { deps, steps } = stub(
      box({ busy: { 8000: [2] }, containers: new Set(["local-vllm-m-model"]) }),
      data,
    )
    expect(await keepUp(deps)).toBeNull()
    expect(steps).toEqual(["metrics 8000"])
    expect((await modelServers(data, PEER.name))["m-model"]?.busyAt).toBe(
      "2026-11-17T06:00:00.000Z",
    )
  })

  test("PG-2604 a /metrics reading zero requests past idleMinutes still stops it", async () => {
    const data = scratch()
    await writeMachineState(data, PEER.name, { servers: { "m-model": mServer } })
    const peer = box({ busy: { 8000: [0] }, containers: new Set(["local-vllm-m-model"]) })
    const { deps, steps } = stub(peer, data)
    expect(await keepUp(deps)).toStartWith(
      "m-model sat idle 30 minutes on spark-test, so playground model use stopped it",
    )
    expect(steps.slice(0, 2)).toEqual(["metrics 8000", "stop local-vllm-m-model"])
  })

  test("PG-2559 the kept server's snapshot and its speed since the last are kept for the local gate", async () => {
    const data = scratch()
    const prev = {
      at: "2026-11-17T05:55:00.000Z",
      firstTokenCount: 6,
      firstTokenSeconds: 12,
      generationTokens: 1000,
      interTokenSeconds: 40,
      waiting: 0,
    }
    await writeMachineState(data, PEER.name, {
      servers: { "k-model": { ...kServer, metrics: prev } },
    })
    const peer = box({
      containers: new Set(["local-vllm-k-model"]),
      pages: { 8000: [page(4000, 140, 42, 16, 2)] },
    })
    const { deps } = stub(peer, data)
    expect(await keepUp(deps)).toBeNull()
    const kept = (await modelServers(data, PEER.name))["k-model"]!
    expect(kept.metrics).toEqual({
      at: "2026-11-17T06:00:00.000Z",
      firstTokenCount: 16,
      firstTokenSeconds: 42,
      generationTokens: 4000,
      interTokenSeconds: 140,
      waiting: 2,
    })
    expect(kept.speed).toEqual({
      at: "2026-11-17T06:00:00.000Z",
      decodeTps: 30,
      ttftMean: 3,
      waiting: 2,
    })
  })

  test("PG-2559 a /metrics that does not read drops the last snapshot and speed, so the gate reads no samples", async () => {
    const data = scratch()
    const speed = { at: "2026-11-17T05:55:00.000Z", decodeTps: 30, ttftMean: 3, waiting: 0 }
    await writeMachineState(data, PEER.name, { servers: { "k-model": { ...kServer, speed } } })
    const peer = box({ busy: { 8000: [null] }, containers: new Set(["local-vllm-k-model"]) })
    const { deps } = stub(peer, data)
    await keepUp(deps)
    const kept = (await modelServers(data, PEER.name))["k-model"]!
    expect(kept.speed).toBeUndefined()
    expect(kept.metrics).toBeUndefined()
  })
})

describe("the model readers (PG-2543)", () => {
  test("ssh takes the key alone, never prompts, and runs one fixed command; this machine runs it under sh", () => {
    expect(commandArgv(PEER, "/k", "cat /proc/meminfo")).toEqual([
      "ssh",
      "-F",
      "none",
      "-i",
      "/k",
      "-o",
      "IdentitiesOnly=yes",
      "-o",
      "BatchMode=yes",
      "-o",
      "ConnectTimeout=10",
      "me@spark-test",
      "cat /proc/meminfo",
    ])
    expect(commandArgv(HERE, "/k", "cat /proc/meminfo")).toEqual(["sh", "-c", "cat /proc/meminfo"])
  })

  test("memory reads in GiB from /proc/meminfo, and the request count sums running and waiting", () => {
    expect(memOf(meminfo(40, 120))).toEqual({ available: 40, total: 120 })
    expect(memOf("nothing")).toBeNull()
    expect(busyOf(metrics(2, 3))).toBe(5)
    expect(busyOf("")).toBeNull()
  })

  // PG-2741: the quiet skip holds a local session back only on a /metrics read that shows the model working, so every other read falls toward flagging
  test("the model reads busy only when running and waiting are above 0", () => {
    expect(metricsBusy(metrics(2, 3))).toBe(true)
    expect(metricsBusy(metrics(0, 0))).toBe(false)
    expect(metricsBusy("")).toBe(false)
    expect(metricsBusy(null)).toBe(false)
  })
})

describe("readModelMetrics (PG-2749)", () => {
  // A stub HTTP server answers /metrics; the read takes the URL alone, so it needs no model record, and the test never reaches the live model or 127.0.0.1:8000.
  test("reads /metrics at the given url, so a session the model serves is skipped with no model record", async () => {
    const text = metrics(2, 0)
    const server = Bun.serve({
      port: 0,
      async fetch(request) {
        expect(new URL(request.url).pathname).toEqual("/metrics")
        return new Response(text)
      },
    })
    try {
      const url = `http://127.0.0.1:${server.port}`
      expect(await readModelMetrics(url)).toBe(text)
      expect(metricsBusy(await readModelMetrics(url))).toBe(true)
    } finally {
      server.stop()
    }
  })

  test("a failed read or a status other than 200 reads null, so the quiet session is still flagged", async () => {
    const server = Bun.serve({ port: 0, fetch: () => new Response("down", { status: 503 }) })
    try {
      expect(await readModelMetrics(`http://127.0.0.1:${server.port}`)).toBeNull()
    } finally {
      await server.stop()
    }
    expect(await readModelMetrics(`http://127.0.0.1:${server.port}`)).toBeNull()
  })

  test("a body that breaks off after a 200 reads null, not a throw that fails the whole cycle", async () => {
    const server = Bun.listen({
      hostname: "127.0.0.1",
      port: 0,
      socket: {
        data: (socket) => {
          socket.end("HTTP/1.1 200 OK\r\nContent-Length: 100\r\n\r\nvllm:num_requests_running 2\n")
        },
      },
    })
    try {
      expect(await readModelMetrics(`http://127.0.0.1:${server.port}`)).toBeNull()
    } finally {
      server.stop(true)
    }
  })
})

describe("playground model record, a server started by hand", () => {
  const now = () => new Date("2026-11-17T06:00:00.000Z")
  const at = { machine: PEER.name, now }

  test("writes this machine's row: its port and maxSessions, with a blank container", async () => {
    const data = scratch()
    expect(await recordServer("qwen36", 8001, 2, { ...at, data })).toEqual({
      code: 0,
      line: `qwen36 on ${PEER.name} at 127.0.0.1:8001, up to 2 sessions, is recorded in ${statePath(data)}`,
    })
    expect(await modelServers(data, PEER.name)).toEqual({
      qwen36: {
        busyAt: "2026-11-17T06:00:00.000Z",
        container: "",
        maxSessions: 2,
        port: 8001,
        share: 0,
        startedAt: "2026-11-17T06:00:00.000Z",
      },
    })
  })

  test.each([
    ["a name no model folder takes", "Qwen/3", 8001, 2, "Qwen/3 is not a model name"],
    ["a port outside PORTS", "qwen36", 9000, 2, "9000 is no model server's port"],
    ["a cap of 0", "qwen36", 8001, 0, "--max-sessions takes a whole number over 0"],
    ["a cap that is no number", "qwen36", 8001, Number("x"), "--max-sessions takes"],
  ])("refuses %s and writes nothing", async (_, name, port, cap, line) => {
    const data = scratch()
    const result = await recordServer(name, port, cap, { ...at, data })
    expect(result.code).toBe(1)
    expect(result.line).toContain(line)
    expect(await readModelState(data)).toEqual({})
  })

  test("refuses a port another model's row holds, leaving it as it is", async () => {
    const data = scratch()
    await writeMachineState(data, PEER.name, { servers: { "k-model": kServer } })
    const result = await recordServer("qwen36", 8000, 2, { ...at, data })
    expect(result.code).toBe(1)
    expect(result.line).toContain(`names k-model on ${PEER.name}'s port 8000`)
    expect(await modelServers(data, PEER.name)).toEqual({ "k-model": kServer })
  })

  test("refuses a name whose row playground model use made, leaving its container as it is", async () => {
    const data = scratch()
    await writeMachineState(data, PEER.name, { servers: { "k-model": kServer } })
    const result = await recordServer("k-model", 8001, 2, { ...at, data })
    expect(result.code).toBe(1)
    expect(result.line).toContain(
      `k-model on ${PEER.name} is a container playground model use started`,
    )
    expect(await modelServers(data, PEER.name)).toEqual({ "k-model": kServer })
  })

  test("model use of a recorded server that is up says so, changes no row and starts nothing", async () => {
    const data = scratch()
    await recordServer("k-model", 8001, 2, { ...at, data })
    const before = await modelServers(data, PEER.name)
    const run = stub(box(), data)
    expect(await useModel("k-model", run.deps)).toEqual({
      code: 0,
      line: `k-model already serves on ${PEER.name} at 127.0.0.1:8001`,
    })
    expect(run.steps).toEqual(["health 8001"])
    expect(await modelServers(data, PEER.name)).toEqual(before)
  })

  test("model use of a recorded server that is up needs no serve.sh and no sizing figures", async () => {
    const data = scratch()
    await recordServer("qwen36", 8001, 2, { ...at, data })
    const run = stub(box({ serves: {} }), data)
    expect(await useModel("qwen36", run.deps)).toEqual({
      code: 0,
      line: `qwen36 already serves on ${PEER.name} at 127.0.0.1:8001`,
    })
    expect(run.steps).toEqual(["health 8001"])
  })

  test("model use of a recorded server that is down starts it and keeps one row", async () => {
    const data = scratch()
    await recordServer("k-model", 8001, 2, { ...at, data })
    const run = stub(box({ health: ["000", "200"] }), data)
    expect((await useModel("k-model", run.deps)).started).toBe(true)
    const servers = await modelServers(data, PEER.name)
    expect(Object.keys(servers)).toEqual(["k-model"])
    expect(servers["k-model"]?.container).toBe("local-vllm-k-model")
  })

  for (const [fault, crashed] of [
    ["crashed is not removed", new Map([["local-vllm-k-model", 1]])],
    ["runs while its port refuses is not said to serve", new Map<string, number>()],
  ] as const)
    test(`PG-4508 a recorded server's own container that ${fault}, and it and the row stay`, async () => {
      const container = "local-vllm-k-model"
      const data = scratch()
      await recordServer("k-model", 8001, 2, { ...at, data })
      const before = await modelServers(data, PEER.name)
      const peer = box({ containers: new Set([container]), crashed, health: ["000"] })
      const run = stub(peer, data)
      expect(await useModel("k-model", run.deps)).toEqual({
        code: 1,
        line: `${container} on ${PEER.name} is already there and does not answer, so it is left as it is: check it, or remove it by hand and run playground model use k-model again`,
      })
      expect(run.steps.some((step) => /^(serve|stop) /.test(step))).toBe(false)
      expect(peer.containers.has(container)).toBe(true)
      expect(await modelServers(data, PEER.name)).toEqual(before)
    })

  test.each(SILENT)(
    "PG-4508 a recorded server's container is left alone while the look at it reads $out",
    async (look) => {
      const data = scratch()
      await recordServer("k-model", 8001, 2, { ...at, data })
      const before = await modelServers(data, PEER.name)
      const { deps, steps } = stub(box({ health: ["000"] }), data)
      const { run } = deps
      deps.run = async (argv, timeoutMs) =>
        argv.at(-1)!.startsWith("docker inspect ") ? look : run(argv, timeoutMs)
      expect(await useModel("k-model", deps)).toEqual({
        code: 1,
        line: `docker on ${PEER.name} did not say whether local-vllm-k-model is there (${look.out.trim()}), so nothing changed`,
      })
      expect(steps).toEqual(["health 8001", "serves k-model"])
      expect(await modelServers(data, PEER.name)).toEqual(before)
    },
  )

  test("PG-4508 model use of a recorded server with no container of its name stops none", async () => {
    const data = scratch()
    await recordServer("k-model", 8001, 2, { ...at, data })
    const run = stub(box({ health: ["000", "200"] }), data)
    expect((await useModel("k-model", run.deps)).started).toBe(true)
    expect(run.steps.some((step) => step.startsWith("stop "))).toBe(false)
  })

  test("model use of a recorded server that is down leaves its row when the start is refused for memory", async () => {
    const data = scratch()
    await recordServer("k-model", 8001, 2, { ...at, data })
    const before = await modelServers(data, PEER.name)
    const run = stub(box({ health: ["000"], memory: [20] }), data)
    const result = await useModel("k-model", run.deps)
    expect(result.line).toContain("so nothing started")
    expect(await modelServers(data, PEER.name)).toEqual(before)
  })

  test("model use of a recorded server that is down leaves its row when the start script fails", async () => {
    const data = scratch()
    await recordServer("k-model", 8001, 2, { ...at, data })
    const before = await modelServers(data, PEER.name)
    const run = stub(box({ health: ["000"] }), data)
    const { run: answer } = run.deps
    run.deps.run = async (argv, timeoutMs) =>
      argv.at(-1)!.startsWith("CONTAINER=") ? { code: 1, out: "boom" } : answer(argv, timeoutMs)
    const result = await useModel("k-model", run.deps)
    expect(result.line).toContain("serve.sh failed")
    expect(await modelServers(data, PEER.name)).toEqual(before)
  })

  test("model use of a recorded server that is down leaves its row when the swap is refused", async () => {
    const data = scratch()
    await recordServer("k-model", 8001, 2, { ...at, data })
    const before = (await modelServers(data, PEER.name))["k-model"]
    await writeMachineState(data, PEER.name, {
      servers: {
        "k-model": before!,
        "m-model": { ...kServer, container: "local-vllm-m-model", port: 8000 },
      },
    })
    const run = stub(
      box({
        busy: { 8000: [1] },
        containers: new Set(["local-vllm-m-model"]),
        health: ["000"],
        memory: [20],
      }),
      data,
    )
    const result = await useModel("k-model", run.deps)
    expect(result.line).toContain("so it keeps serving")
    expect((await modelServers(data, PEER.name))["k-model"]).toEqual(before)
  })

  test("PG-4722 model use of a recorded server that answers 200 with a warning after it says that it serves", async () => {
    const data = scratch()
    await recordServer("k-model", 8001, 2, { ...at, data })
    const run = stub(box({ warning: WARNING }), data)
    expect(await useModel("k-model", run.deps)).toEqual({
      code: 0,
      line: "k-model already serves on spark-test at 127.0.0.1:8001",
    })
  })

  test("model use of a recorded server that answers without being healthy refuses and changes nothing", async () => {
    const data = scratch()
    await recordServer("k-model", 8001, 2, { ...at, data })
    const before = await modelServers(data, PEER.name)
    const run = stub(box({ health: ["503"] }), data)
    const result = await useModel("k-model", run.deps)
    expect(result.code).toBe(1)
    expect(result.line).toContain("127.0.0.1:8001 did not answer /health with 200")
    expect(run.steps.some((step) => step.startsWith("serve "))).toBe(false)
    expect(await modelServers(data, PEER.name)).toEqual(before)
  })

  test("the keep beat leaves a recorded server alone when it is the kept model's name", async () => {
    const data = scratch()
    await recordServer("k-model", 8001, 2, { ...at, data })
    const run = stub(box(), data)
    run.advance(24 * 60 * 60_000)
    expect(await keepUp(run.deps)).toBeNull()
    expect(run.steps).toEqual(["metrics 8001"])
    expect((await modelServers(data, PEER.name))["k-model"]).toMatchObject({
      container: "",
      port: 8001,
      maxSessions: 2,
    })
  })

  test("the keep beat reads a recorded server's /metrics, never stops it and tells ops nothing", async () => {
    const data = scratch()
    await recordServer("qwen36", 8001, 2, { ...at, data })
    const run = stub(box(), data, { config: { ...PEER_CONFIG, keep: "" } })
    run.advance(24 * 60 * 60_000)
    expect(await keepUp(run.deps)).toBeNull()
    expect(run.steps).toEqual(["metrics 8001"])
    expect((await modelServers(data, PEER.name)).qwen36?.port).toBe(8001)
  })
})
