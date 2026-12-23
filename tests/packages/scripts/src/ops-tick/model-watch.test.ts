import { afterAll, describe, expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { managerOf } from "../../../../../packages/config/src/kinds"
import { type Get, modelWatch } from "../../../../../packages/scripts/src/ops-tick/model-watch"
import { BEATS, type Context } from "../../../../../packages/scripts/src/ops-tick/tick"
import { fakeRun } from "./fake-run"

const dirs: string[] = []
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { force: true, recursive: true })
})

const GIB = 2 ** 30
// A saved copy of Anthropic's models page, fetched once from https://platform.claude.com/docs/en/models/overview.md.
const PAGE = readFileSync(join(import.meta.dir, "fixtures", "anthropic-models.md"), "utf8")
// The newest ids the default models.claude runs, so the watch has nothing to tell.
// The ids the tests run, written to policy.json so a moved default changes no test.
const RUNNING = ["claude-fable-5-2", "claude-opus-5-6", "claude-sonnet-5-5", "claude-haiku-5-5"]
const SAME =
  "| Claude API ID | `claude-opus-5-6` | `claude-sonnet-5-5` | `claude-haiku-5-5` | `claude-fable-5-2` |"
const NOW = new Date("2026-12-17T03:35:00Z")
const LAST = "2026-12-16T03:31:00Z"
const OUT = "2026-12-16T20:00:00.000Z"

const list = (author: string) =>
  `https://huggingface.co/api/models?author=${author}&sort=createdAt&direction=-1&limit=50`
const about = (id: string) => `https://huggingface.co/api/models/${id}?blobs=true`
const commits = (repo: string, since = LAST) =>
  `https://api.github.com/repos/${repo}/commits?since=${since}&per_page=10`
const repos = (owner: string) =>
  `https://api.github.com/users/${owner}/repos?sort=pushed&per_page=10`

// One row of HF's model list as measured on 16 Dec: id, createdAt and pipeline_tag, the tag absent on an untagged model.
const listed = (id: string, tag?: string) => ({
  createdAt: OUT,
  id,
  ...(tag && { pipeline_tag: tag }),
})

// HF's ?blobs=true detail as measured: each file a sibling with its size in bytes, the base model in cardData, the architectures and any quantization_config in config, an unquantized repo's dtypes in safetensors.parameters.
const detail = (files: [string, number][], extra: Record<string, unknown> = {}) => ({
  safetensors: { parameters: { BF16: 1 } },
  siblings: files.map(([rfilename, gib]) => ({ rfilename, size: Math.round(gib * GIB) })),
  ...extra,
})

// GitHub's commits list as measured: the message and committer date under commit.
const commit = (message: string, date: string) => ({ commit: { committer: { date }, message } })

// A get that answers each URL from answers, throwing an Error answer and any URL it has no answer for, and records each URL in order.
const fakeGet = (answers: Record<string, unknown>) => {
  const calls: string[] = []
  const get: Get = async (url) => {
    calls.push(url)
    if (!(url in answers)) throw new Error(`404 ${url}`)
    const answer = answers[url]
    if (answer instanceof Error) throw answer
    return answer
  }
  return { calls, get }
}

type Kept = {
  at: string
  labs: string[]
  seen: Record<string, string>
  shown: string[]
  told?: string[]
}

const SEEN: Kept = {
  at: LAST,
  labs: ["acme", "quantco"],
  seen: { "acme/Huge-400B": LAST, "acme/Old-7B": LAST },
  shown: ["acme/Old-7B"],
}

const ASKED = "f167b6b9-f570-4f15-a4b4-eb15b8c4876f\n#i601\n"

// One run of the watch in a scratch data folder holding state as model-watch.json, answering each HF and GitHub read from answers.
const watch = async ({
  answers = {},
  asked = { out: ASKED } as { code?: number; out: string },
  authors = ["acme"],
  models = RUNNING,
  noLog = false,
  now = NOW,
  page = SAME,
  policy,
  sent = true,
  sources = [] as string[],
  state = SEEN as Kept | null,
  zone,
}: {
  answers?: Record<string, unknown>
  asked?: { code?: number; out: string }
  authors?: string[]
  models?: string[]
  noLog?: boolean
  now?: Date
  page?: Error | string
  policy?: string
  sent?: boolean
  sources?: string[]
  state?: Kept | null
  zone?: string
}) => {
  const data = mkdtempSync(join(tmpdir(), "model-watch-"))
  dirs.push(data)
  mkdirSync(join(data, "ops"))
  const path = join(data, "model-watch.json")
  if (state) writeFileSync(path, JSON.stringify(state))
  mkdirSync(join(data, "extensions"))
  writeFileSync(
    join(data, "extensions", "policy.json"),
    policy ??
      JSON.stringify({
        schemaVersion: 1,
        values: { "models.claude": models, ...(zone && { "clock.ownerZone": zone }) },
      }),
  )
  // a file where the log folder goes, so the log write fails
  if (noLog) writeFileSync(join(data, "ops", "log"), "")
  const { calls, get } = fakeGet(answers)
  const { inputs, run } = fakeRun({ "ask new": asked })
  const lines: [string, string][] = []
  const agains: (boolean | undefined)[] = []
  const send = async (to: string, text: string, again?: boolean) => {
    lines.push([to, text])
    agains.push(again)
    return sent
  }
  const ctx: Context = { now, ops: join(data, "ops"), repo: "/repo", run, send }
  const readPage = async () => {
    if (page instanceof Error) throw page
    return page
  }
  let error: unknown
  try {
    await modelWatch({ authors, get, readPage, sources })(ctx)
  } catch (thrown) {
    error = thrown
  }
  const logPath = join(data, "ops", "log", "model-watch.log")
  return {
    calls,
    cards: inputs.map((input) => JSON.parse(input)),
    error,
    kept: existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as Kept) : null,
    agains,
    lines,
    log: !noLog && existsSync(logPath) ? readFileSync(logPath, "utf8") : "",
  }
}

const textOf = (card: { preview: { text: string } }) => card.preview.text

describe("model-watch", () => {
  test("the ops tick starts it every 5 minutes, and it runs on the first beat after 03:30 UTC once a day", async () => {
    const beat = BEATS.find((b) => b.name === "model-watch")
    expect(beat?.cron).toBe("*/5 * * * *")
    const answers = { [list("acme")]: [] }
    const before = await watch({ answers, now: new Date("2026-12-17T03:29:00Z") })
    expect(before.calls).toEqual([])
    expect(before.kept).toEqual(SEEN)
    const due = await watch({ answers, now: new Date("2026-12-17T03:30:00Z") })
    expect(due.calls).toEqual([list("acme")])
    expect(due.kept?.at).toBe("2026-12-17T03:30:00Z")
    const again = await watch({
      answers,
      now: new Date("2026-12-17T21:00:00Z"),
      state: { ...SEEN, at: "2026-12-17T03:30:00Z" },
    })
    expect(again.calls).toEqual([])
  })

  test("the first run marks every listed model seen and posts nothing", async () => {
    const first = await watch({
      answers: { [list("acme")]: [listed("acme/Small-20B", "text-generation")] },
      sources: ["builder-x/recipes"],
      state: null,
    })
    expect(first.error).toBeUndefined()
    expect(first.calls).toEqual([list("acme")])
    expect(first.cards).toEqual([])
    expect(first.kept).toEqual({
      at: "2026-12-17T03:35:00Z",
      labs: ["acme"],
      seen: { "acme/Small-20B": "2026-12-17T03:35:00Z" },
      shown: [],
    })
  })

  test("a new model that fits one Spark and one that fits both make rows, and one that fits neither is only marked seen", async () => {
    const run = await watch({
      answers: {
        [list("acme")]: [
          listed("acme/Small-20B", "text-generation"),
          listed("acme/Big-120B", "image-text-to-text"),
          listed("acme/Huge-500B", "text-generation"),
        ],
        [about("acme/Small-20B")]: detail([["model.safetensors", 20]]),
        [about("acme/Big-120B")]: detail([
          ["model-00001-of-00002.safetensors", 60],
          ["model-00002-of-00002.safetensors", 60],
        ]),
        [about("acme/Huge-500B")]: detail([["model.safetensors", 500]]),
      },
    })
    expect(run.error).toBeUndefined()
    expect(run.cards).toHaveLength(1)
    const text = textOf(run.cards[0])
    expect(text).toContain(
      "| [acme/Small-20B](https://huggingface.co/acme/Small-20B) | BF16 | 20.0 GiB | one Spark |",
    )
    expect(text).toContain(
      "| [acme/Big-120B](https://huggingface.co/acme/Big-120B) | BF16 | 120.0 GiB | both |",
    )
    expect(text).not.toContain("Huge-500B")
    expect(Object.keys(run.kept!.seen).sort()).toEqual([
      "acme/Big-120B",
      "acme/Huge-400B",
      "acme/Huge-500B",
      "acme/Old-7B",
      "acme/Small-20B",
    ])
    expect(run.kept!.shown).toEqual(["acme/Big-120B", "acme/Old-7B", "acme/Small-20B"])
  })

  test("two quant builds of one base model make one row, its smallest build, a GGUF repo sized by its smallest quant", async () => {
    const base = { cardData: { base_model: "acme/Fresh-30B" } }
    const run = await watch({
      answers: {
        [list("acme")]: [listed("acme/Fresh-30B", "text-generation")],
        [list("quantco")]: [
          listed("quantco/Fresh-30B-FP8", "text-generation"),
          listed("quantco/Fresh-30B-GGUF", "text-generation"),
        ],
        [about("acme/Fresh-30B")]: detail([["model.safetensors", 60]]),
        [about("quantco/Fresh-30B-FP8")]: detail([["model.safetensors", 30]], {
          ...base,
          config: { quantization_config: { quant_method: "fp8" } },
        }),
        [about("quantco/Fresh-30B-GGUF")]: detail(
          [
            ["Fresh-30B-UD-Q2_K_XL.gguf", 9],
            ["IQ1_M/Fresh-30B-IQ1_M-00001-of-00002.gguf", 4],
            ["IQ1_M/Fresh-30B-IQ1_M-00002-of-00002.gguf", 4],
            ["Q4_K_M/Fresh-30B-Q4_K_M-00001-of-00002.gguf", 9],
            ["Q4_K_M/Fresh-30B-Q4_K_M-00002-of-00002.gguf", 9],
            ["Q8_0/Fresh-30B-Q8_0-00001-of-00002.gguf", 16],
            ["Q8_0/Fresh-30B-Q8_0-00002-of-00002.gguf", 16],
            ["mmproj-F16.gguf", 1],
          ],
          { cardData: { base_model: ["acme/Fresh-30B"] } },
        ),
      },
      authors: ["acme", "quantco"],
    })
    expect(run.error).toBeUndefined()
    const text = textOf(run.cards[0])
    expect(text).toContain(
      "| [quantco/Fresh-30B-GGUF](https://huggingface.co/quantco/Fresh-30B-GGUF) | Q4_K_M | 18.0 GiB | one Spark |",
    )
    expect(text.match(/huggingface\.co/g)).toHaveLength(1)
  })

  test("a quant of a base model a card has shown makes no row, while a later quant of a base seen but never shown and a fine-tune of a seen base each make one", async () => {
    const run = await watch({
      answers: {
        [list("acme")]: [listed("acme/Tuned-7B", "text-generation")],
        [list("quantco")]: [
          listed("quantco/Huge-400B-GGUF", "text-generation"),
          listed("quantco/Old-7B-GGUF", "text-generation"),
        ],
        [about("acme/Tuned-7B")]: detail([["model.safetensors", 14]], {
          cardData: { base_model: "acme/Old-7B" },
        }),
        [about("quantco/Huge-400B-GGUF")]: detail([["Huge-400B-Q4_K_M.gguf", 150]], {
          cardData: { base_model: "acme/Huge-400B" },
        }),
        [about("quantco/Old-7B-GGUF")]: detail([["Old-7B-Q4_K_M.gguf", 4]], {
          cardData: { base_model: "acme/Old-7B" },
        }),
      },
      authors: ["acme", "quantco"],
    })
    expect(run.error).toBeUndefined()
    const rows = textOf(run.cards[0])
      .split("\n")
      .filter((line) => line.startsWith("| ["))
    expect(rows).toEqual([
      "| [acme/Tuned-7B](https://huggingface.co/acme/Tuned-7B) | BF16 | 14.0 GiB | one Spark |",
      "| [quantco/Huge-400B-GGUF](https://huggingface.co/quantco/Huge-400B-GGUF) | Q4_K_M | 150.0 GiB | both |",
    ])
    expect(run.kept!.seen["quantco/Old-7B-GGUF"]).toBe("2026-12-17T03:35:00Z")
    expect(run.kept!.shown).toEqual(["acme/Huge-400B", "acme/Old-7B", "acme/Tuned-7B"])
  })

  test("a build's shards make one build whatever their digit count", async () => {
    const run = await watch({
      answers: {
        [list("acme")]: [
          listed("acme/Wide-60B", "text-generation"),
          listed("acme/Bare-50B", "text-generation"),
        ],
        [about("acme/Wide-60B")]: detail([
          ["model-00001-of-000002.safetensors", 30],
          ["model-00002-of-000002.safetensors", 30],
        ]),
        [about("acme/Bare-50B")]: detail([
          ["model-1-of-2.safetensors", 25],
          ["model-2-of-2.safetensors", 25],
        ]),
      },
    })
    expect(run.error).toBeUndefined()
    const text = textOf(run.cards[0])
    expect(text).toContain(
      "| [acme/Wide-60B](https://huggingface.co/acme/Wide-60B) | BF16 | 60.0 GiB | both |",
    )
    expect(text).toContain(
      "| [acme/Bare-50B](https://huggingface.co/acme/Bare-50B) | BF16 | 50.0 GiB | both |",
    )
  })

  test("a model whose list row has no release time makes its row with no release line", async () => {
    const run = await watch({
      answers: {
        [list("acme")]: [{ id: "acme/Undated-9B", pipeline_tag: "text-generation" }],
        [about("acme/Undated-9B")]: detail([["model.safetensors", 9]]),
      },
    })
    expect(run.error).toBeUndefined()
    const text = textOf(run.cards[0])
    expect(text).toContain("acme/Undated-9B")
    expect(text).not.toContain("🕐")
  })

  test("a build under 4 bits is left out, each format names its build, and a repo whose bits cannot be read is skipped with a log line", async () => {
    const quantized = (config: Record<string, unknown>) => ({
      config: { quantization_config: config },
      safetensors: {},
    })
    const run = await watch({
      answers: {
        [list("acme")]: [
          listed("acme/Awq-20B", "text-generation"),
          listed("acme/Ct-8B-w4a16", "text-generation"),
          listed("acme/Mixed-9B", "text-generation"),
          listed("acme/Exl-20B-3.0bpw", "text-generation"),
          listed("acme/Exl-20B-6.0bpw", "text-generation"),
          listed("acme/Low-20B-GGUF", "text-generation"),
          listed("acme/Mystery-20B", "text-generation"),
          listed("acme/Nv-30B-NVFP4", "text-generation"),
        ],
        [about("acme/Awq-20B")]: detail(
          [["model.safetensors", 11]],
          quantized({ bits: 4, quant_method: "awq" }),
        ),
        [about("acme/Ct-8B-w4a16")]: detail(
          [["model.safetensors", 5]],
          quantized({
            config_groups: { group_0: { weights: { num_bits: 4, type: "int" } } },
            format: "pack-quantized",
            quant_method: "compressed-tensors",
          }),
        ),
        [about("acme/Mixed-9B")]: detail([["model.safetensors", 9]], {
          safetensors: { parameters: { BF16: 9_000_000_000, F32: 5888 } },
        }),
        [about("acme/Exl-20B-3.0bpw")]: detail([["model.safetensors", 8]], quantized({})),
        [about("acme/Exl-20B-6.0bpw")]: detail([["model.safetensors", 15]], quantized({})),
        [about("acme/Low-20B-GGUF")]: detail([
          ["Low-20B-IQ1_M.gguf", 5],
          ["Low-20B-Q3_K_M.gguf", 9],
        ]),
        [about("acme/Mystery-20B")]: detail(
          [["model.safetensors", 10]],
          quantized({ quant_method: "custom" }),
        ),
        [about("acme/Nv-30B-NVFP4")]: detail(
          [["model.safetensors", 17]],
          quantized({ quant_method: "modelopt" }),
        ),
      },
    })
    expect(run.error).toBeUndefined()
    const rows = textOf(run.cards[0])
      .split("\n")
      .filter((line) => line.startsWith("| ["))
    expect(rows).toEqual([
      "| [acme/Awq-20B](https://huggingface.co/acme/Awq-20B) | AWQ int4 | 11.0 GiB | one Spark |",
      "| [acme/Ct-8B-w4a16](https://huggingface.co/acme/Ct-8B-w4a16) | int4 | 5.0 GiB | one Spark |",
      "| [acme/Exl-20B-6.0bpw](https://huggingface.co/acme/Exl-20B-6.0bpw) | 6.0 bpw | 15.0 GiB | one Spark |",
      "| [acme/Mixed-9B](https://huggingface.co/acme/Mixed-9B) | BF16 | 9.0 GiB | one Spark |",
      "| [acme/Nv-30B-NVFP4](https://huggingface.co/acme/Nv-30B-NVFP4) | NVFP4 | 17.0 GiB | one Spark |",
    ])
    expect(run.log).toBe(
      "2026-12-17T03:35:00Z acme/Mystery-20B: skipped, no bit count in its name or config\n",
    )
    expect(run.kept!.seen["acme/Mystery-20B"]).toBe("2026-12-17T03:35:00Z")
  })

  test("a model already seen is not read again, and a run with nothing new posts nothing", async () => {
    const run = await watch({
      answers: { [list("acme")]: [listed("acme/Old-7B", "text-generation")] },
    })
    expect(run.calls).toEqual([list("acme")])
    expect(run.cards).toEqual([])
    expect(run.kept).toEqual({ ...SEEN, at: "2026-12-17T03:35:00Z" })
  })

  test("a non-chat pipeline_tag is never sized, and an untagged model stays only with a text architecture", async () => {
    const run = await watch({
      answers: {
        [list("acme")]: [
          listed("acme/Depth-1B", "depth-estimation"),
          listed("acme/Plain-9B"),
          listed("acme/Vision-2B"),
        ],
        [about("acme/Plain-9B")]: detail([["model.safetensors", 9]], {
          config: { architectures: ["LlamaForCausalLM"] },
        }),
        [about("acme/Vision-2B")]: detail([["model.safetensors", 2]], {
          config: { architectures: ["ViTModel"] },
        }),
      },
    })
    expect(run.calls).toEqual([list("acme"), about("acme/Plain-9B"), about("acme/Vision-2B")])
    const text = textOf(run.cards[0])
    expect(text).toContain("acme/Plain-9B")
    expect(text).not.toContain("Vision-2B")
    expect(text).not.toContain("Depth-1B")
    expect(run.kept!.seen["acme/Depth-1B"]).toBe("2026-12-17T03:35:00Z")
  })

  test("a GitHub repo with a new commit makes a recipe row, one with none makes none, and an owner's repo pushed since the last run is read", async () => {
    const run = await watch({
      answers: {
        [list("acme")]: [],
        [commits("builder-x/recipes")]: [
          commit("Add a recipe for Fresh-30B\n\nlong body", "2026-12-16T09:15:00Z"),
        ],
        [commits("builder-y/quiet")]: [],
        [repos("cooker")]: [
          {
            created_at: "2026-01-01T00:00:00Z",
            full_name: "cooker/new-kit",
            pushed_at: "2026-12-16T11:00:00Z",
          },
          {
            created_at: "2026-01-01T00:00:00Z",
            full_name: "cooker/old-kit",
            pushed_at: "2026-12-10T11:00:00Z",
          },
        ],
        [commits("cooker/new-kit")]: [commit("Tune | batch size", "2026-12-16T11:00:00Z")],
      },
      sources: ["builder-x/recipes", "builder-y/quiet", "cooker"],
    })
    expect(run.error).toBeUndefined()
    expect(run.calls).not.toContain(commits("cooker/old-kit"))
    const text = textOf(run.cards[0])
    expect(text.split("\n")[0]).toBe("0 new models fit our Sparks, and 2 recipes changed.")
    expect(text).toContain(
      "| [builder-x/recipes](https://github.com/builder-x/recipes) | Add a recipe for Fresh-30B |",
    )
    expect(text).toContain(
      "| [cooker/new-kit](https://github.com/cooker/new-kit) | Tune \\| batch size |",
    )
    expect(text).not.toContain("builder-y/quiet")
    expect(text).not.toContain("| Model |")
  })

  test("a lab that fails to read is skipped for the day with one log line, and the rest still post", async () => {
    const run = await watch({
      answers: {
        [list("acme")]: [listed("acme/Small-20B", "text-generation")],
        [about("acme/Small-20B")]: detail([["model.safetensors", 20]]),
        [list("quantco")]: new Error("429 Too Many Requests"),
      },
      authors: ["acme", "quantco"],
    })
    expect(run.error).toBeUndefined()
    expect(run.log).toBe("2026-12-17T03:35:00Z quantco: skipped today, 429 Too Many Requests\n")
    expect(textOf(run.cards[0])).toContain("acme/Small-20B")
  })

  test("a failed size read skips its whole lab, so none of its models is marked seen", async () => {
    const run = await watch({
      answers: {
        [list("acme")]: [
          listed("acme/Small-20B", "text-generation"),
          listed("acme/Big-120B", "text-generation"),
        ],
        [about("acme/Small-20B")]: detail([["model.safetensors", 20]]),
        [about("acme/Big-120B")]: new Error("500 Internal Server Error"),
      },
    })
    expect(run.cards).toEqual([])
    expect(run.kept).toEqual({ ...SEEN, at: "2026-12-17T03:35:00Z" })
    expect(run.log).toBe("2026-12-17T03:35:00Z acme: skipped today, 500 Internal Server Error\n")
  })

  test("a lab new to the list is marked seen on its first read and posts nothing", async () => {
    const run = await watch({
      answers: {
        [list("acme")]: [],
        [list("newlab")]: [listed("newlab/Model-20B", "text-generation")],
      },
      authors: ["acme", "newlab"],
    })
    expect(run.calls).toEqual([list("acme"), list("newlab")])
    expect(run.cards).toEqual([])
    expect(run.kept!.labs).toEqual(["acme", "newlab", "quantco"])
    expect(run.kept!.seen["newlab/Model-20B"]).toBe("2026-12-17T03:35:00Z")
  })

  test("the card names the owner's zone as the dashboard does: New York by its abbreviation, Asia/Kolkata as IST", async () => {
    const answers = {
      [list("acme")]: [listed("acme/Small-20B", "text-generation")],
      [about("acme/Small-20B")]: detail([["model.safetensors", 20]]),
    }
    const york = await watch({ answers, zone: "America/New_York" })
    expect(york.error).toBeUndefined()
    expect(textOf(york.cards[0])).toContain("- 🕐 acme/Small-20B came out 16 Dec, 3:00 pm EST.")
    const kolkata = await watch({ answers, zone: "Asia/Kolkata" })
    expect(textOf(kolkata.cards[0])).toContain("- 🕐 acme/Small-20B came out 17 Dec, 1:30 am IST.")
  })

  test("the card's text", async () => {
    const run = await watch({
      answers: {
        [list("acme")]: [listed("acme/Small-20B", "text-generation")],
        [about("acme/Small-20B")]: detail([["model.safetensors", 20]]),
        [commits("builder-x/recipes")]: [
          commit("Add a recipe for Fresh-30B", "2026-12-16T09:15:00Z"),
        ],
      },
      sources: ["builder-x/recipes"],
    })
    expect(run.cards).toEqual([
      {
        from: managerOf(undefined, "ops"),
        kind: "update",
        preview: {
          outcome: "finding",
          scope: "factory",
          text: [
            "1 new model fits our Sparks, and 1 recipe changed.",
            "",
            "| Model | Build | Size | Fit |",
            "| --- | --- | --- | --- |",
            "| [acme/Small-20B](https://huggingface.co/acme/Small-20B) | BF16 | 20.0 GiB | one Spark |",
            "",
            "**New Spark recipes**",
            "",
            "| Recipe | Newest commit | Date |",
            "| --- | --- | --- |",
            "| [builder-x/recipes](https://github.com/builder-x/recipes) | Add a recipe for Fresh-30B | 16 Dec, 9:15 am UTC |",
            "",
            "- 🕐 acme/Small-20B came out 16 Dec, 8:00 pm UTC.",
            "- 📨 The Planner weighs each one before any bench.",
          ].join("\n"),
        },
        title: "New local models that fit",
      },
    ])
  })

  test("a failed post keeps the seen file and logs nothing, so the next run sends the same card and the card is left unchanged", async () => {
    const answers = {
      [list("acme")]: [listed("acme/Small-20B", "text-generation")],
      [about("acme/Small-20B")]: detail([["model.safetensors", 20]]),
      [list("quantco")]: new Error("429 Too Many Requests"),
    }
    const authors = ["acme", "quantco"]
    const failed = await watch({
      answers,
      asked: { code: 1, out: "ask: the database is down" },
      authors,
    })
    expect(failed.error).toBeInstanceOf(Error)
    expect(failed.kept).toEqual(SEEN)
    expect(failed.log).toBe("")
    const again = await watch({ answers, authors, now: new Date("2026-12-17T03:40:00Z") })
    expect(again.error).toBeUndefined()
    expect(again.cards).toEqual(failed.cards)
    expect(again.log).toBe("2026-12-17T03:40:00Z quantco: skipped today, 429 Too Many Requests\n")
  })

  const acme = { [list("acme")]: [] }

  test("a newer class on Anthropic's page tells the dispatcher once, with its prices, and changes no setting", async () => {
    const run = await watch({ answers: acme, page: PAGE })
    expect(run.error).toBeUndefined()
    expect(run.lines).toEqual([
      [
        "dispatcher",
        "model-watch: Anthropic lists claude-sonnet-5-6, newer than the sonnet we run (claude-sonnet-5-5): input $2 / MTok, output $10 / MTok. No setting changed.",
      ],
    ])
    expect(run.cards).toEqual([])
    // the beat finds the line again by itself, so a failed send is not also kept to resend
    expect(run.agains).toEqual([true])
    expect(run.kept!.told).toEqual(["claude-sonnet-5-6"])
    const reordered = PAGE.split("\n").reverse().join("\n")
    for (const page of [PAGE, reordered]) {
      const next = await watch({
        answers: acme,
        now: new Date("2026-12-18T03:35:00Z"),
        page,
        state: run.kept,
      })
      expect(next.lines).toEqual([])
      expect(next.kept!.told).toEqual(["claude-sonnet-5-6"])
    }
  })

  test("the first run tells a newer class too", async () => {
    const run = await watch({ answers: acme, page: PAGE, state: null })
    expect(run.lines).toHaveLength(1)
  })

  test("a line that did not reach the dispatcher is told again the next day", async () => {
    const run = await watch({ answers: acme, page: PAGE, sent: false })
    expect(run.kept!.told).toBeUndefined()
    const next = await watch({
      answers: acme,
      now: new Date("2026-12-18T03:35:00Z"),
      page: PAGE,
      state: run.kept,
    })
    expect(next.lines).toHaveLength(1)
  })

  test("newest is by version number, so 5-10 beats 5-9 whatever the page's order", async () => {
    const run = await watch({
      answers: acme,
      page: "`claude-sonnet-5-10` `claude-sonnet-5-9` `claude-opus-4-8`",
    })
    expect(run.lines).toEqual([
      [
        "dispatcher",
        "model-watch: Anthropic lists claude-sonnet-5-10, newer than the sonnet we run (claude-sonnet-5-5). No setting changed.",
      ],
    ])
  })

  test("a class of the setting that the page does not list sends no line for it", async () => {
    const run = await watch({ answers: acme, page: "`claude-sonnet-5-6`" })
    expect(run.error).toBeUndefined()
    expect(run.lines.map(([, text]) => text.split(",")[0])).toEqual([
      "model-watch: Anthropic lists claude-sonnet-5-6",
    ])
  })

  test("the ids compared are the setting's: the newest of each class, older ones beside it", async () => {
    const run = await watch({
      answers: acme,
      models: ["claude-sonnet-5-6", "claude-sonnet-5-5"],
      page: PAGE,
    })
    expect(run.lines).toEqual([])
  })

  test("settings that do not read send nothing and log one line", async () => {
    const run = await watch({ answers: acme, page: PAGE, policy: "{ not json" })
    expect(run.lines).toEqual([])
    expect(run.log).toContain("Anthropic's models page: skipped today, ")
    expect(run.log.trim().split("\n")).toHaveLength(1)
  })

  test("a log that cannot be written still keeps what was told", async () => {
    const run = await watch({ answers: acme, noLog: true, page: PAGE, sources: ["x/down"] })
    expect(run.error).toBeInstanceOf(Error)
    expect(run.kept!.told).toEqual(["claude-sonnet-5-6"])
  })

  test("another class, a dated copy of an id we run and an older version send nothing", async () => {
    const run = await watch({
      answers: acme,
      page: "`claude-mythos-9-0` `claude-haiku-5-5-20261001` `claude-opus-4-9` `claude-sonnet-4-20250514`",
    })
    expect(run.error).toBeUndefined()
    expect(run.lines).toEqual([])
  })

  test("a page that does not answer, or lists no model, sends nothing and logs one line", async () => {
    const down = await watch({ answers: acme, page: new Error("503 Service Unavailable") })
    expect(down.lines).toEqual([])
    expect(down.log).toBe(
      "2026-12-17T03:35:00Z Anthropic's models page: skipped today, 503 Service Unavailable\n",
    )
    const empty = await watch({ answers: acme, page: "<html>moved</html>" })
    expect(empty.lines).toEqual([])
    expect(empty.log).toBe(
      "2026-12-17T03:35:00Z Anthropic's models page: skipped today, no model listed\n",
    )
  })
})
