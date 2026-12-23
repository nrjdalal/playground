import { join } from "node:path"

import {
  type Box,
  checkGate,
  type GateDeps,
  type GateReading,
  readGate,
  readSample,
  type Sample,
  startSampler,
  throwOutReason,
  waitForGate,
} from "./gate"
import { engineOf, type Row, serverDrift, type ToolsRow, withRow } from "./row"
import {
  acceptOf,
  cellAArgv,
  cellAFile,
  cellBArgv,
  FELL_BACK,
  parseCellA,
  parseCellB,
  type SpeedPlan,
  tokenizerOf,
} from "./speed"
import { passAll, type Summary, summary, wilson } from "./stats"
import {
  type AssistantTurn,
  type ChatMessage,
  type ItemRun,
  runItem,
  type ToolItem,
  type ToolSchema,
} from "./tools"
import { loadConfig, loadSet, type RunnerConfig } from "./versions"

export const SUITES = ["speed", "tools"] as const
export type Suite = (typeof SUITES)[number]

export type EvalOptions = {
  configPin?: string
  endpoint: string
  name: string
  root: string
  setPins: Record<string, string>
  suites: Suite[]
}

export type EvalDeps = GateDeps & {
  box: Box
  bun: string
  fetch: typeof fetch
  hostname: string
  mkdir: (path: string) => Promise<void>
  readHost: (path: string) => Promise<string | null>
  repoSha: string
  user: string
  write: (path: string, text: string) => Promise<void>
}

export type EvalResult = { code: number; line: string; row?: Row }

type Figures = Record<string, number>
type Attempt<T> = (r: number, tries: number) => Promise<{ failed: number; figures: T }>

// a gate that stayed shut for its whole wait, which stops the run
class GateStop extends Error {}
// an endpoint or transport failure, which reruns the item and counts apart from the model's own failures
class InfraError extends Error {}
// a bench that counted tokens with another tokenizer than the model's, which fails its cell with no rerun
class TokenizerError extends Error {}

const SPEED_CALL_MS = 60 * 60_000

// Pure: each figure's median, min, max and spread across the kept runs.
const summarize = (runs: Figures[]): Record<string, Summary> =>
  Object.fromEntries(
    Object.keys(runs[0] ?? {}).map((key) => [key, summary(runs.map((run) => run[key]!))]),
  )

const chat =
  (endpoint: string, tools: ToolSchema[], config: RunnerConfig, fetchFn: typeof fetch) =>
  async (messages: ChatMessage[]): Promise<AssistantTurn> => {
    let body: { choices?: { message?: AssistantTurn }[] }
    try {
      const response = await fetchFn(`${endpoint}/v1/chat/completions`, {
        body: JSON.stringify({
          max_tokens: config.tools.maxTokens,
          messages,
          model: "local",
          tools: tools.map((tool) => ({ function: tool, type: "function" })),
        }),
        headers: { "content-type": "application/json" },
        method: "POST",
        signal: AbortSignal.timeout(config.tools.requestSeconds * 1000),
      })
      if (!response.ok) throw new InfraError(`HTTP ${response.status}`)
      body = (await response.json()) as typeof body
    } catch (error) {
      throw error instanceof InfraError
        ? error
        : new InfraError(error instanceof Error ? error.message : String(error))
    }
    const message = body.choices?.[0]?.message
    if (!message) throw new InfraError("no message in the reply")
    return { content: message.content ?? null, tool_calls: message.tool_calls }
  }

// Runs items through work at most limit at a time, keeping their order.
const pool = async <T, R>(items: T[], limit: number, work: (item: T) => Promise<R>) => {
  const results: R[] = Array.from({ length: items.length })
  let next = 0
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const at = next++
        results[at] = await work(items[at]!)
      }
    }),
  )
  return results
}

// The container that publishes the endpoint's port on the host, from `docker ps`.
const containerOf = async (box: Box, port: string) => {
  const ps = await box.run(["docker", "ps", "--format", "{{.Names}}\t{{.Ports}}"])
  return ps.out
    .split("\n")
    .map((line) => line.split("\t"))
    .find(([, ports]) => ports?.split(", ").some((one) => one.includes(`:${port}->`)))?.[0]
}

// bun run model-eval: the gated, repeated suites against one served model, its row added to results.md.
export async function modelEval(options: EvalOptions, deps: EvalDeps): Promise<EvalResult> {
  const { box, now, say, sleep } = deps
  const refuse = (line: string): EvalResult => ({ code: 1, line })
  const loaded = await loadConfig(options.root, options.configPin)
  const { config } = loaded
  if (deps.hostname !== config.box)
    return refuse(
      `config runner/${loaded.version} runs on ${config.box}, not ${deps.hostname}, so nothing ran`,
    )
  const sets = Object.fromEntries(
    await Promise.all(
      options.suites.map(
        async (suite) =>
          [suite, await loadSet(options.root, suite, options.setPins[suite])] as const,
      ),
    ),
  )
  const endpoint = options.endpoint.replace(/\/+$/, "")
  const port = new URL(endpoint).port || "80"
  const container = await containerOf(box, port)
  if (!container) return refuse(`no container publishes port ${port} on this box, so nothing ran`)
  const inspected = await box.run(["docker", "inspect", container])
  if (inspected.code !== 0)
    return refuse(
      `docker inspect ${container} failed (${inspected.out.trim().slice(0, 100)}), so nothing ran`,
    )
  const inspect = JSON.parse(inspected.out)[0]
  const digests = await box.run([
    "docker",
    "image",
    "inspect",
    "--format",
    "{{json .RepoDigests}}",
    inspect.Image,
  ])
  const version = await deps
    .fetch(`${endpoint}/version`, { signal: AbortSignal.timeout(5000) })
    .then((response) => response.json() as Promise<{ version?: string }>)
    .catch((error: unknown) => (error instanceof Error ? error : new Error(String(error))))
  if (version instanceof Error)
    return refuse(`${endpoint}/version is not readable (${version.message}), so nothing ran`)
  const drift = serverDrift(inspect.Args, config.server)
  if (drift.length)
    return refuse(
      `${container} is not served as config runner/${loaded.version} pins, so nothing ran: ${drift.join("; ")}`,
    )
  const repoDigests = digests.code === 0 ? (JSON.parse(digests.out) as string[]) : []
  // the serving image and the bench client are one pinned image, so a server on another build is never measured as the pin
  const pinned = /@(sha256:[0-9a-f]+)$/.exec(config.engine.image)?.[1]
  if (!pinned)
    return refuse(
      `config runner/${loaded.version}'s engine.image pins no @sha256 digest, so nothing ran`,
    )
  if (!repoDigests.some((digest) => digest.endsWith(`@${pinned}`)))
    return refuse(
      `${container} runs ${repoDigests.join(", ") || inspect.Image}, not config runner/${loaded.version}'s ${pinned}, so nothing ran`,
    )
  if (options.suites.includes("speed")) {
    const benchy = await box.run([config.llamaBenchy.bin, "--version"])
    // a vcs build's version names its commit, as 0.4.1.dev3+ge9be344
    if (benchy.code !== 0 || !benchy.out.includes(config.llamaBenchy.commit.slice(0, 7)))
      return refuse(
        `${config.llamaBenchy.bin} is not the build at ${config.llamaBenchy.commit.slice(0, 7)} (it says ${benchy.out.trim().slice(0, 100) || "nothing"}), so nothing ran`,
      )
  }
  const engine = await engineOf(inspect, repoDigests, version.version ?? "unknown", deps.readHost)
  if (options.suites.includes("speed") && !engine.hfHome)
    return refuse(`${container} mounts no HF_HOME, so the tokenizer is not readable`)
  const at = now().toISOString()
  const modelDir = join(options.root, "runs", options.name)
  const runDir = join(modelDir, at.replaceAll(":", "-"))
  await deps.mkdir(runDir)
  const gateFile = join(modelDir, "gate.json")
  let lastMem =
    (JSON.parse((await deps.readHost(gateFile)) ?? "{}") as { memAvailableGiB?: number })
      .memAvailableGiB ?? null
  const flags: string[] = []
  let nValid = 0
  let nThrown = 0
  let gateBefore: GateReading | null = null
  let gateAfter: GateReading | null = null
  const readGateNow = () => readGate(box, container)

  const gated = async () => {
    const result = await waitForGate(readGateNow, config.gate, lastMem, deps)
    if (!result.ok)
      throw new GateStop(
        `the box stayed busy for ${config.gate.waitMinutes} minutes: ${result.reasons.join("; ")}`,
      )
    gateBefore ??= result.reading
  }

  // A cell's measured runs: each gated, sampled every second into the run folder, judged by the throw-out rule and rerun up to config.retries times; null when it stays unstable.
  const measure = async <T>(
    cell: string,
    concurrency: number,
    attempt: Attempt<T>,
    warmup: boolean,
    runs: number,
  ): Promise<T[] | null> => {
    if (warmup) {
      await gated()
      await attempt(0, 0)
      await sleep(config.speed.settleSeconds * 1000)
    }
    const kept: T[] = []
    let thrown = 0
    for (let r = 1; r <= runs; r++) {
      for (let tries = 0; ; tries++) {
        await gated()
        const sampler = startSampler(() => readSample(box))
        let samples: Sample[] = []
        let out: { failed: number; figures: T }
        try {
          out = await attempt(r, tries)
        } finally {
          samples = await sampler.stop()
        }
        await deps.write(
          join(runDir, `samples-${cell.replaceAll(" ", "-")}-r${r}-t${tries}.json`),
          `${JSON.stringify(samples)}\n`,
        )
        const post = await readGateNow()
        gateAfter = post
        const reason = throwOutReason(
          {
            concurrency,
            failed: out.failed,
            postGate: checkGate(post, config.gate, lastMem),
            samples,
          },
          config.throwOut,
        )
        await sleep(config.speed.settleSeconds * 1000)
        if (!reason) {
          kept.push(out.figures)
          nValid++
          lastMem = post.memAvailableGiB
          break
        }
        nThrown++
        say(`${cell} run ${r} thrown out: ${reason}`)
        if (++thrown > config.retries) {
          flags.push(`${cell} unstable`)
          return null
        }
      }
    }
    return kept
  }

  const row: Row = {
    at,
    box: deps.hostname,
    bun: deps.bun,
    config: `runner/${loaded.version}@${loaded.hash.slice(0, 12)}`,
    engine,
    flags,
    gateAfter: null,
    gateBefore: null,
    model: options.name,
    nThrown: 0,
    nValid: 0,
    repoSha: deps.repoSha,
    sets: Object.fromEntries(
      Object.entries(sets).map(([suite, set]) => [
        suite,
        `${set.version}@${set.hash.slice(0, 12)}`,
      ]),
    ),
  }

  try {
    if (options.suites.includes("speed")) {
      const plan: SpeedPlan = {
        config,
        endpoint,
        hfHome: engine.hfHome!,
        repo: engine.repo,
        revision: engine.revision,
        root: options.root,
        runDir,
        setDir: sets.speed!.path,
        user: deps.user,
      }
      row.speed = {}
      // a speed call with the draft model's acceptance rate over it added, read from /metrics before and after; a figure the result lacks counts as a failed request
      const drafted = async (call: () => Promise<{ failed: number; figures: Figures }>) => {
        const before = await box.metrics()
        const out = await call()
        const rate = acceptOf(before, await box.metrics())
        const failed = Object.values(out.figures).every(Number.isFinite)
          ? out.failed
          : Math.max(1, out.failed)
        return {
          failed,
          figures: rate === null ? out.figures : { ...out.figures, "draft accept %": rate * 100 },
        }
      }
      for (const { c, n } of config.speed.cells) {
        const runs = await measure<Figures>(
          `A c${c}`,
          c,
          async (r, tries) =>
            drafted(async () => {
              const file = cellAFile(c, r, tries)
              const ran = await box.run(cellAArgv(plan, c, n, r, tries), SPEED_CALL_MS)
              const text = await deps.readHost(join(runDir, file))
              if (text === null) return { failed: n, figures: {} as Figures }
              const { failed, figures } = parseCellA(JSON.parse(text))
              return {
                failed: ran.code === 0 ? failed : Math.max(1, failed),
                figures: {
                  "1-stream tok/s": 1000 / figures.tpotMs,
                  "out tok/s": figures.outputTps,
                  "ttft p50 ms": figures.ttftP50,
                  "ttft p99 ms": figures.ttftP99,
                },
              }
            }),
          true,
          config.speed.runs,
        )
        if (runs) row.speed[`A c${c}`] = summarize(runs)
      }
      const book = (await deps.readHost(join(plan.setDir, "book.txt"))) ?? ""
      const server = Bun.serve({
        fetch: () => new Response(book),
        hostname: "127.0.0.1",
        port: 0,
      })
      const bookUrl = `http://127.0.0.1:${server.port}/${sets.speed!.hash.slice(0, 12)}-book.txt`
      try {
        for (const cached of [false, true]) {
          const cell = `B ${cached ? "cached" : "cold"}`
          const runs = await measure<Figures>(
            cell,
            1,
            async (r, tries) =>
              drafted(async () => {
                const path = join(runDir, `B-${cached ? "cached" : "cold"}-r${r}-t${tries}.json`)
                const ran = await box.run(cellBArgv(plan, cached, bookUrl, path), SPEED_CALL_MS)
                if (ran.out.includes(FELL_BACK))
                  throw new TokenizerError(
                    `llama-benchy did not load the tokenizer ${tokenizerOf(plan, plan.hfHome)} and fell back to gpt2`,
                  )
                const text = await deps.readHost(path)
                if (ran.code !== 0 || text === null) return { failed: 1, figures: {} as Figures }
                return {
                  failed: 0,
                  figures: Object.fromEntries(
                    parseCellB(JSON.parse(text)).flatMap(({ depth, pp, tg, ttftMs }) => [
                      [`d${depth} pp tok/s`, pp],
                      [`d${depth} tg tok/s`, tg],
                      [`d${depth} ttft ms`, ttftMs],
                    ]),
                  ),
                }
              }),
            false,
            config.speed.runs,
          ).catch((error: unknown) => {
            if (!(error instanceof TokenizerError)) throw error
            flags.push(`${cell} no tokenizer`)
            say(`${cell} failed: ${error.message}`)
            return null
          })
          if (runs) row.speed[cell] = summarize(runs)
        }
      } finally {
        server.stop(true)
      }
    }

    if (options.suites.includes("tools")) {
      const dir = sets.tools!.path
      const tools = JSON.parse(
        (await deps.readHost(join(dir, "tools.json"))) ?? "[]",
      ) as ToolSchema[]
      const items = ((await deps.readHost(join(dir, "items.jsonl"))) ?? "")
        .split("\n")
        .filter((line) => line.trim())
        .map((line) => JSON.parse(line) as ToolItem)
      const ask = chat(endpoint, tools, config, deps.fetch)
      const passes = await measure<(ItemRun | "infra")[]>(
        "tools",
        config.tools.concurrency,
        async () => ({
          failed: 0,
          figures: await pool(items, config.tools.concurrency, async (item) => {
            for (let tries = 0; tries <= config.retries; tries++) {
              try {
                return await runItem(item, tools, ask, config.tools.maxSteps)
              } catch (error) {
                if (!(error instanceof InfraError)) throw error
                say(`tools ${item.id}: ${error.message}, rerunning`)
              }
            }
            return "infra" as const
          }),
        }),
        false,
        config.tools.passes,
      )
      if (passes) {
        const counts: ToolsRow["counts"] = {}
        for (const pass of passes)
          for (const run of pass) {
            const key = run === "infra" ? "infra" : run.outcome
            counts[key] = (counts[key] ?? 0) + 1
          }
        const graded = passes.flat().filter((run) => run !== "infra")
        row.tools = {
          counts,
          items: items.length,
          passAll: passAll(
            items
              .map((_, at) => passes.map((pass) => pass[at]!))
              .filter((runs) => runs.every((run) => run !== "infra"))
              .map((runs) => runs.map((run) => (run as ItemRun).outcome === "pass")),
          ),
          passAt1: wilson(graded.filter((run) => run.outcome === "pass").length, graded.length),
          passes: config.tools.passes,
        }
      }
    }
  } catch (error) {
    if (error instanceof GateStop)
      return refuse(`${error.message}; stopped, and no row was written`)
    throw error
  }

  if (nThrown > config.noisyAbove) flags.push("noisy")
  Object.assign(row, { gateAfter, gateBefore, nThrown, nValid })
  const results = join(options.root, "results.md")
  await deps.write(join(runDir, "row.json"), `${JSON.stringify(row, null, 2)}\n`)
  await deps.write(results, withRow(await deps.readHost(results), row))
  if (lastMem !== null)
    await deps.write(
      gateFile,
      `${JSON.stringify({ at: now().toISOString(), memAvailableGiB: lastMem })}\n`,
    )
  return {
    code: 0,
    line: `${options.name}'s row is in ${results}: ${nValid} runs kept, ${nThrown} thrown out${flags.length ? `, ${flags.join(", ")}` : ""}`,
    row,
  }
}
