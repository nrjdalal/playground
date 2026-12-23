import { basename, relative } from "node:path"

import { sumOf } from "../local-model/speed"
import { COMMIT } from "./row"
import type { RunnerConfig } from "./versions"

// What one speed call needs: the endpoint, the evals folder and the paths in it, the model's repo and revision for its tokenizer, and the host's HF cache.
export type SpeedPlan = {
  config: RunnerConfig
  endpoint: string
  hfHome: string
  repo: string
  revision: string
  root: string
  runDir: string
  setDir: string
  user: string
}

export type CellA = { outputTps: number; tpotMs: number; ttftP50: number; ttftP99: number }
export type DepthB = { depth: number; pp: number; tg: number; ttftMs: number }

// The folder the bench image sees the evals folder at.
const EVALS = "/evals"
const inImage = (plan: SpeedPlan, path: string) => `${EVALS}/${relative(plan.root, path)}`

// Pure: the tokenizer a bench reads, the snapshot folder of the revision the server runs under the cache at `home`, since the repo's name alone resolves through refs/main, which another revision's server need not share; the repo's name when the revision is unknown.
export const tokenizerOf = (plan: SpeedPlan, home: string) =>
  COMMIT.test(plan.revision)
    ? `${home}/hub/models--${plan.repo.replace("/", "--")}/snapshots/${plan.revision}`
    : plan.repo

// The part of llama-benchy's fallback line (corpus.py, _get_tokenizer) that names no model; it exits 0 after it, so only the output tells.
export const FELL_BACK = "Falling back to 'gpt2' tokenizer"

// Pure: the result file of cell (c, n)'s repeat r, attempt tries.
export const cellAFile = (c: number, r: number, tries: number) => `A-c${c}-r${r}-t${tries}.json`

// Pure: one call's cache_salt, its own for each run, cell, repeat and attempt, since the cells share their prompt files and vLLM's prefix cache would answer a prompt an earlier call sent.
export const cellASalt = (plan: SpeedPlan, c: number, r: number, tries: number) =>
  `${basename(plan.runDir)}-c${c}-r${r}-t${tries}`

// Pure: the argv of one cell A call: the pinned image's `vllm bench serve` on repeat r's real-text prompts under a salt of its own, its result saved under the run folder.
export const cellAArgv = (
  plan: SpeedPlan,
  c: number,
  n: number,
  r: number,
  tries: number,
): string[] => [
  "docker",
  "run",
  "--rm",
  "--network",
  "host",
  "--user",
  plan.user,
  "--entrypoint",
  "vllm",
  "-v",
  `${plan.root}:${EVALS}`,
  "-v",
  `${plan.hfHome}:/models/hf`,
  "-e",
  "HF_HOME=/models/hf",
  "-e",
  "HF_HUB_OFFLINE=1",
  plan.config.engine.image,
  "bench",
  "serve",
  "--backend",
  "openai-chat",
  "--base-url",
  plan.endpoint,
  "--endpoint",
  "/v1/chat/completions",
  "--model",
  "local",
  "--tokenizer",
  tokenizerOf(plan, "/models/hf"),
  "--dataset-name",
  "custom",
  "--dataset-path",
  inImage(plan, `${plan.setDir}/decode-2k-r${r}.jsonl`),
  "--custom-output-len",
  String(plan.config.speed.outputLen),
  "--ignore-eos",
  "--max-concurrency",
  String(c),
  "--no-oversample",
  "--num-prompts",
  String(n),
  "--request-rate",
  "inf",
  "--seed",
  String(r),
  "--num-warmups",
  String(c),
  "--ready-check-timeout-sec",
  "600",
  "--percentile-metrics",
  "ttft,tpot,itl,e2el",
  "--metric-percentiles",
  "50,90,99",
  "--save-result",
  "--result-dir",
  inImage(plan, plan.runDir),
  "--extra-body",
  JSON.stringify({ cache_salt: cellASalt(plan, c, r, tries) }),
  "--result-filename",
  cellAFile(c, r, tries),
]

// Pure: the argv of one cell B call: llama-benchy at every depth, one run, cold or on the cached context, its book served on loopback.
export const cellBArgv = (
  plan: SpeedPlan,
  cached: boolean,
  bookUrl: string,
  path: string,
): string[] => {
  const { depths, pp, tg } = plan.config.speed
  return [
    plan.config.llamaBenchy.bin,
    "--base-url",
    `${plan.endpoint}/v1`,
    "--model",
    plan.repo,
    "--served-model-name",
    "local",
    "--tokenizer",
    tokenizerOf(plan, plan.hfHome),
    "--pp",
    String(pp),
    "--tg",
    String(tg),
    "--exact-tg",
    "--depth",
    ...depths.map(String),
    "--concurrency",
    "1",
    "--runs",
    "1",
    "--warmup-runs",
    "1",
    "--latency-mode",
    "generation",
    cached ? "--enable-prefix-caching" : "--no-cache",
    "--book-url",
    bookUrl,
    "--exit-on-first-fail",
    "--format",
    "json",
    "--save-result",
    path,
  ]
}

// Pure: a `vllm bench serve` result's failed count and figures; single-stream decode is 1000 / median TPOT.
export const parseCellA = (json: Record<string, number>): { failed: number; figures: CellA } => ({
  failed: (json.failed ?? 0) + Math.max(0, (json.num_prompts ?? 0) - (json.completed ?? 0)),
  figures: {
    outputTps: json.output_throughput ?? NaN,
    tpotMs: json.median_tpot_ms ?? NaN,
    ttftP50: json.median_ttft_ms ?? NaN,
    ttftP99: json.p99_ttft_ms ?? NaN,
  },
})

type BenchyStat = { mean: number }
type BenchyRow = {
  context_size: number
  e2e_ttft: BenchyStat
  is_context_prefill_phase?: boolean
  pp_throughput: BenchyStat
  tg_throughput: BenchyStat
}

// Pure: each depth's prefill and decode tok/s and its time to first token, from one llama-benchy JSON; a cached run's context-load rows are left out.
export const parseCellB = (json: { benchmarks: BenchyRow[] }): DepthB[] =>
  json.benchmarks
    .filter((row) => !row.is_context_prefill_phase)
    .map((row) => ({
      depth: row.context_size,
      pp: row.pp_throughput.mean,
      tg: row.tg_throughput.mean,
      ttftMs: row.e2e_ttft.mean,
    }))

const counter = (text: string, name: string) => sumOf(text, `${name}_total`) ?? sumOf(text, name)

// Pure: the draft model's acceptance rate between two /metrics reads, accepted over drafted tokens; null with no draft or an unread side.
export const acceptOf = (before: string | null, after: string | null): number | null => {
  if (before === null || after === null) return null
  const drafted = (text: string) => counter(text, "vllm:spec_decode_num_draft_tokens")
  const accepted = (text: string) => counter(text, "vllm:spec_decode_num_accepted_tokens")
  const [d0, d1, a0, a1] = [drafted(before), drafted(after), accepted(before), accepted(after)]
  if (d0 === null || d1 === null || a0 === null || a1 === null || d1 - d0 <= 0) return null
  return (a1 - a0) / (d1 - d0)
}
