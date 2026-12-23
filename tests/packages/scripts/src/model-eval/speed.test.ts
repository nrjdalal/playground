import { describe, expect, test } from "bun:test"

import {
  acceptOf,
  cellAArgv,
  cellASalt,
  cellBArgv,
  parseCellA,
  parseCellB,
  type SpeedPlan,
  tokenizerOf,
} from "../../../../../packages/scripts/src/model-eval/speed"
import type { RunnerConfig } from "../../../../../packages/scripts/src/model-eval/versions"

const plan: SpeedPlan = {
  config: {
    engine: { image: "vllm/vllm-openai:v0.35.0@sha256:made-up" },
    llamaBenchy: { bin: "llama-benchy", commit: "made-up" },
    speed: {
      cells: [{ c: 4, n: 16 }],
      depths: [0, 32768],
      outputLen: 1024,
      pp: 512,
      runs: 5,
      settleSeconds: 0,
      tg: 512,
    },
  } as RunnerConfig,
  endpoint: "http://127.0.0.1:18001",
  hfHome: "/home/made-up/models/hf",
  repo: "made-up/model-1",
  revision: "0123456789abcdef0123456789abcdef01234567",
  root: "/home/made-up/models/evals",
  runDir: "/home/made-up/models/evals/runs/model-1/stamp",
  setDir: "/home/made-up/models/evals/sets/speed/v1",
  user: "1000:1000",
}

// every sampling field either client could send; a per-request value overrides the server's pin
const SAMPLING =
  /^--(temperature|top-p|top-k|min-p|frequency-penalty|presence-penalty|repetition-penalty)(=|$)/

// an --extra-body whose only key is cache_salt, the one extra body field a call may carry
const extraBodies = (argv: string[]) =>
  argv.flatMap((arg, at) => (arg === "--extra-body" ? [JSON.parse(argv[at + 1]!)] : []))

describe("the speed calls send no sampling field, so the server's pin holds", () => {
  test("vllm bench serve's argv", () => {
    const argv = cellAArgv(plan, 4, 16, 2, 0)
    expect(argv.filter((arg) => SAMPLING.test(arg))).toEqual([])
    expect(extraBodies(argv).map((body) => Object.keys(body))).toEqual([["cache_salt"]])
    expect(argv).toContain("--no-oversample")
    expect(argv).toContain("A-c4-r2-t0.json")
    expect(argv).toContain("/evals/sets/speed/v1/decode-2k-r2.jsonl")
    expect(argv).toContain("/evals/runs/model-1/stamp")
    expect(argv.slice(argv.indexOf("--seed"), argv.indexOf("--seed") + 2)).toEqual(["--seed", "2"])
  })

  test("llama-benchy's argv", () => {
    const argv = cellBArgv(plan, true, "http://127.0.0.1:9/book.txt", "/tmp/out.json")
    expect(argv.filter((arg) => SAMPLING.test(arg))).toEqual([])
    expect(extraBodies(argv)).toEqual([])
    expect(argv).toContain("--enable-prefix-caching")
    expect(cellBArgv(plan, false, "u", "p")).toContain("--no-cache")
  })
})

describe("cache salts", () => {
  test("no two cell A calls share a salt: across cells, repeats, reruns and runs", () => {
    const salts = new Set<string>()
    let calls = 0
    for (const runDir of ["/evals/runs/m/run-1", "/evals/runs/m/run-2"])
      for (const c of [1, 4, 16])
        for (let r = 0; r <= 5; r++)
          for (let tries = 0; tries <= 3; tries++) {
            calls++
            salts.add(cellASalt({ ...plan, runDir }, c, r, tries))
          }
    expect(salts.size).toBe(calls)
  })
})

describe("parsing a speed result", () => {
  test("a bench result's unfinished requests count as failed", () => {
    expect(
      parseCellA({ completed: 14, failed: 1, median_tpot_ms: 20, num_prompts: 16 }).failed,
    ).toBe(3)
  })

  test("llama-benchy's cached context-load rows are left out", () => {
    const stat = (mean: number) => ({ mean })
    const row = (depth: number, load: boolean) => ({
      context_size: depth,
      e2e_ttft: stat(100),
      is_context_prefill_phase: load,
      pp_throughput: stat(900),
      tg_throughput: stat(50),
    })
    expect(parseCellB({ benchmarks: [row(32768, true), row(32768, false)] })).toEqual([
      { depth: 32768, pp: 900, tg: 50, ttftMs: 100 },
    ])
  })
})

describe("acceptOf", () => {
  const metrics = (drafted: number, accepted: number) =>
    `vllm:spec_decode_num_draft_tokens_total{engine="0",model_name="local"} ${drafted}\nvllm:spec_decode_num_draft_tokens_created{engine="0",model_name="local"} 1.7e9\nvllm:spec_decode_num_accepted_tokens_total{engine="0",model_name="local"} ${accepted}\n`

  test("accepted over drafted tokens between two reads", () => {
    expect(acceptOf(metrics(1000, 800), metrics(2000, 1600))).toBe(0.8)
  })

  test("no draft model, no drafts in the window, or an unread side gives null", () => {
    expect(acceptOf("vllm:num_requests_running 0\n", "vllm:num_requests_running 0\n")).toBeNull()
    expect(acceptOf(metrics(1000, 800), metrics(1000, 800))).toBeNull()
    expect(acceptOf(null, metrics(1000, 800))).toBeNull()
  })
})

describe("the tokenizer is the one of the revision the server runs", () => {
  const snapshot = "hub/models--made-up--model-1/snapshots/0123456789abcdef0123456789abcdef01234567"
  const after = (argv: string[], flag: string) => argv[argv.indexOf(flag) + 1]

  test("vllm bench serve reads the snapshot under the image's cache", () => {
    expect(after(cellAArgv(plan, 4, 16, 2, 0), "--tokenizer")).toBe(`/models/hf/${snapshot}`)
  })

  test("llama-benchy reads the snapshot under the host's cache", () => {
    const argv = cellBArgv(plan, true, "http://127.0.0.1:9/book.txt", "/tmp/out.json")
    expect(after(argv, "--tokenizer")).toBe(`/home/made-up/models/hf/${snapshot}`)
  })

  test("an unknown revision falls back to the repo's name", () => {
    expect(tokenizerOf({ ...plan, revision: "unknown" }, "/x")).toBe("made-up/model-1")
  })
})
