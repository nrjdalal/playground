import { appendFile, mkdir } from "node:fs/promises"
import { dirname, join } from "node:path"

import { managerOf } from "@packages/config/kinds"
import { modelSettings, readPolicy, readPolicyOrDefaults, ruleSettings } from "@packages/settings"

import { ownerTime } from "../../../../api/hono/src/lib/dashboard/ask-clock"
import { writeAtomic } from "../write-atomic"
import type { Context } from "./tick"

// The Hugging Face accounts watched, A to Z ignoring case; a change is a one-line PR.
export const HF_AUTHORS = [
  "allenai",
  "atakans",
  "baidu",
  "bartowski",
  "cfkydev",
  "dealignai",
  "deepseek-ai",
  "google",
  "ibm-granite",
  "inclusionAI",
  "kindlingai",
  "local-inference-lab",
  "Mia-AiLab",
  "microsoft",
  "MiniMaxAI",
  "mistralai",
  "moonshotai",
  "nvidia",
  "openai",
  "openbmb",
  "ornith-ai",
  "p-e-w",
  "Pilcothink",
  "Qwen",
  "RadixArk",
  "RedHatAI",
  "tencent",
  "TensorFold",
  "thinkingmachines",
  "turboderp",
  "unsloth",
  "XiaomiMiMo",
  "zai-org",
]

// The GitHub Spark recipe sources watched, A to Z ignoring case: `owner/repo` reads that repo's commits, a bare `owner` its repos pushed since the last run.
export const GH_SOURCES = [
  "ashhart/TensorFold",
  "bidual/awesome-dgx-spark",
  "bjarkebolding/spark-vllm-docker-help",
  "dedene",
  "Djordje-Stojanovic/dgx-spark-inferencetune",
  "eugr/spark-vllm-docker",
  "knapcio/Inkling-2-Mini-1x-DGX-Spark",
  "MiaAI-Lab",
  "myllmbox",
  "spark-arena",
]

// Anthropic's public models page in markdown: no key and no sign-in.
export const MODELS_PAGE = "https://platform.claude.com/docs/en/models/overview.md"

// The fit budgets in GiB: one Spark's 48 GiB share less 8 GiB for the KV cache, and the pair dedicated.
export const ONE_SPARK_GIB = 40
export const BOTH_SPARKS_GIB = 200

// The fewest bits a quant build may have to count: a 1- to 3-bit quant fits sooner than anyone would run it.
export const QUANT_FLOOR = 4

export const TITLE = "New local models that fit"

const CHAT_TAGS = new Set(["image-text-to-text", "text-generation"])
const TEXT_ARCH = /For(CausalLM|ConditionalGeneration)$/
const WEIGHTS = /\.(safetensors|gguf)$/
const SHARD = /-\d+-of-\d+(?=\.)/
const GIB = 2 ** 30

// One JSON read; the network's own error or a non-2xx throws.
export type Get = (url: string) => Promise<unknown>

export type Watch = {
  authors?: string[]
  get?: Get
  readPage?: () => Promise<string>
  sources?: string[]
}

type Kept = {
  at: string
  labs: string[]
  seen: Record<string, string>
  shown?: string[]
  told?: string[]
}

type Listed = { createdAt?: string; id: string; pipeline_tag?: string }

type Detail = {
  cardData?: { base_model?: string | string[] }
  config?: {
    architectures?: string[]
    quantization_config?: {
      bits?: number
      config_groups?: Record<string, { weights?: { num_bits?: number; type?: string } }>
      format?: string
      quant_algo?: string
      quant_method?: string
    }
  }
  safetensors?: { parameters?: Record<string, number> }
  siblings?: { rfilename: string; size?: number }[]
}

type Build = { base: string; build: string; createdAt?: string; gib: number; id: string }

type Recipe = { date: string; repo: string; subject: string }

// Each read waits 1.1 s first, so a day's reads stay well inside HF's and GitHub's anonymous limits.
const httpGet: Get = async (url) => {
  await Bun.sleep(1100)
  const res = await fetch(url, {
    headers: { accept: "application/json", "user-agent": "playground-model-watch" },
    signal: AbortSignal.timeout(30_000),
  })
  if (!res.ok) throw new Error(`${res.status} ${res.statusText}`.trim())
  return res.json()
}

const httpPage = async (): Promise<string> => {
  const res = await fetch(MODELS_PAGE, {
    headers: { "user-agent": "playground-model-watch" },
    signal: AbortSignal.timeout(30_000),
  })
  if (!res.ok) throw new Error(`${res.status} ${res.statusText}`.trim())
  return res.text()
}

type Claude = { family: string; id: string; major: number; minor: number }

// A Claude model id, its class then its version; a dated copy reads as the same id.
const CLAUDE_ID = /\bclaude-(fable|haiku|opus|sonnet)-(\d{1,2})(?:-(\d{1,2}))?(?:-\d{8})?(?![\d-])/g

const claudeIds = (text: string): Claude[] =>
  [...text.matchAll(CLAUDE_ID)].map(([, family, major, minor]) => ({
    family: family!,
    id: `claude-${family}-${major}${minor ? `-${minor}` : ""}`,
    major: Number(major),
    minor: Number(minor ?? 0),
  }))

const byVersion = (a: Claude, b: Claude) => a.major - b.major || a.minor - b.minor

// The page's "All models" row of a model, its last two cells the input and output price, "" when the page gives none.
const priceOf = (page: string, { family, major, minor }: Claude): string => {
  const name = `Claude ${family[0]!.toUpperCase()}${family.slice(1)} ${major}${minor ? `.${minor}` : ""}`
  const row = page
    .split("\n")
    .find((line) => new RegExp(`^\\| \\[?${name.replace(".", "\\.")}(?![.\\d])`).test(line))
  const [input, output] =
    row
      ?.split("|")
      .slice(1, -1)
      .slice(-2)
      .map((c) => c.trim()) ?? []
  return input?.startsWith("$") || input?.startsWith("From $")
    ? `: input ${input}, output ${output}`
    : ""
}

// Each class of models.claude whose newest id on the page is newer than the newest one there, but not yet told.
const newerClaude = (page: string, running: string[], told: Set<string>) => {
  const listed = claudeIds(page)
  if (!listed.length) throw new Error("no model listed")
  const run = running.flatMap(claudeIds)
  return [...new Set(run.map((m) => m.family))].sort().flatMap((family) => {
    const newest = (ids: Claude[]) =>
      ids
        .filter((m) => m.family === family)
        .sort(byVersion)
        .at(-1)
    const ours = newest(run)!
    const theirs = newest(listed)
    return theirs && byVersion(theirs, ours) > 0 && !told.has(theirs.id) ? [{ ours, theirs }] : []
  })
}

const arrayOf = <T>(value: unknown, what: string): T[] => {
  if (!Array.isArray(value)) throw new Error(`${what} is not a list`)
  return value as T[]
}

const iso = (at: Date) => at.toISOString().replace(/\.\d{3}Z$/, "Z")

// The last 03:30 UTC at or before now, the watch's daily minute.
const dueOf = (now: Date): number => {
  const due = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 3, 30)
  return due > now.getTime() ? due - 86_400_000 : due
}

type Quant = { bits: number; name: string }

// A GGUF file's quant (Q4_K_M, UD-IQ2_XXS, MXFP4_MOE, BF16), its bits the digit after Q, MXFP or F.
const GGUF_QUANT =
  /(?<=^|[-_.])(?:UD-)?(?:I?Q(\d)(?:_[A-Z0-9]+)*|MXFP(4)(?:_MOE)?|B?F(16|32))(?=[-_.]|$)/i

// A safetensors repo's quant by a name in its id or quantization_config, A to Z.
const NAMED: [RegExp, string, number][] = [
  [/FP8|F8_E4M3/i, "FP8", 8],
  [/MXFP4/i, "MXFP4", 4],
  [/NVFP4/i, "NVFP4", 4],
]

const ggufQuant = (name: string): Quant | null => {
  const m = GGUF_QUANT.exec(name.replace(SHARD, "").replace(WEIGHTS, ""))
  return m ? { bits: Number(m[1] ?? m[2] ?? m[3]), name: m[0] } : null
}

// A safetensors repo's quant: a named format in its id or config, an EXL build's bpw, AWQ's or GPTQ's int bits, compressed-tensors' fewest group bits, else an unquantized repo's dtype holding the most parameters; null when none of them says.
const safetensorsQuant = (id: string, detail: Detail): Quant | null => {
  const q = detail.config?.quantization_config
  const words = [id, q?.quant_method, q?.quant_algo, q?.format].filter(Boolean).join(" ")
  for (const [pattern, name, bits] of NAMED) if (pattern.test(words)) return { bits, name }
  const bpw = /(\d+(?:\.\d+)?)\s*bpw/i.exec(words)
  if (bpw) return { bits: Number(bpw[1]), name: `${bpw[1]} bpw` }
  const method = (q?.quant_method ?? "").toUpperCase()
  if (q?.bits)
    return {
      bits: q.bits,
      name: /AWQ|GPTQ/.test(method) ? `${method} int${q.bits}` : `${method} ${q.bits} bpw`,
    }
  const groups = Object.values(q?.config_groups ?? {}).flatMap(({ weights }) =>
    weights?.num_bits ? [weights] : [],
  )
  const [fewest] = groups.sort((a, b) => a.num_bits! - b.num_bits!)
  if (fewest)
    return {
      bits: fewest.num_bits!,
      name: `${fewest.type === "float" ? "FP" : "int"}${fewest.num_bits}`,
    }
  if (q) return null
  const [dtype] = Object.entries(detail.safetensors?.parameters ?? {}).sort((a, b) => b[1] - a[1])
  return dtype && /^(BF16|F16|F32)$/.test(dtype[0])
    ? { bits: Number(dtype[0].replace(/\D/g, "")), name: dtype[0] }
    : null
}

// A repo's smallest build of QUANT_FLOOR bits or more, named by its quant: a build is its weight files with the shard suffix dropped, so a GGUF repo of ten quants reads as its smallest quant at the floor; mmproj files are left out. Unread when a weight file's quant cannot be read and no build counts; null when it has no build at the floor.
const buildOf = (id: string, detail: Detail): { gib: number; name: string } | "unread" | null => {
  const builds = new Map<string, { bytes: number; name: string }>()
  let unread = false
  for (const file of detail.siblings ?? []) {
    const path = file.rfilename
    const name = path.split("/").at(-1)!
    if (!WEIGHTS.test(name) || name.startsWith("mmproj")) continue
    const quant = name.endsWith(".gguf") ? ggufQuant(name) : safetensorsQuant(id, detail)
    if (!quant) unread = true
    if (!quant || quant.bits < QUANT_FLOOR) continue
    const key = path.replace(SHARD, "")
    const build = builds.get(key) ?? { bytes: 0, name: quant.name }
    builds.set(key, { ...build, bytes: build.bytes + (file.size ?? 0) })
  }
  const [smallest] = [...builds.values()].sort((a, b) => a.bytes - b.bytes)
  if (smallest && smallest.bytes > 0) return { gib: smallest.bytes / GIB, name: smallest.name }
  return unread ? "unread" : null
}

// The model a quant build stands for, its cardData.base_model; a repo with no GGUF file and no quantization_config, a fine-tune included, stands for itself.
const baseOf = (model: Listed, detail: Detail): string => {
  const quant =
    detail.config?.quantization_config !== undefined ||
    (detail.siblings ?? []).some((file) => file.rfilename.endsWith(".gguf"))
  const base = quant ? detail.cardData?.base_model : undefined
  return (Array.isArray(base) ? base[0] : base) ?? model.id
}

// One lab's models not seen yet, and each chat or untagged text model among them sized, for a lab read before; any failed read throws, so the lab is skipped whole.
const readLab = async (get: Get, author: string, seen: Kept["seen"], primed: boolean) => {
  const url = `https://huggingface.co/api/models?author=${author}&sort=createdAt&direction=-1&limit=50`
  const fresh = arrayOf<Listed>(await get(url), "the model list").filter((m) => !(m.id in seen))
  const builds: Build[] = []
  const unread: string[] = []
  if (primed)
    for (const model of fresh) {
      if (model.pipeline_tag && !CHAT_TAGS.has(model.pipeline_tag)) continue
      const detail = (await get(
        `https://huggingface.co/api/models/${model.id}?blobs=true`,
      )) as Detail
      const arch = detail.config?.architectures ?? []
      if (!model.pipeline_tag && !arch.some((a) => TEXT_ARCH.test(a))) continue
      const build = buildOf(model.id, detail)
      if (build === "unread") unread.push(model.id)
      else if (build)
        builds.push({
          base: baseOf(model, detail),
          build: build.name,
          createdAt: model.createdAt,
          gib: build.gib,
          id: model.id,
        })
    }
  return { builds, fresh, unread }
}

// The newest commit since the last run on each moved source, an owner's repos pushed or created since then read one by one.
const readSource = async (get: Get, source: string, since: string): Promise<Recipe[]> => {
  const repos = source.includes("/")
    ? [source]
    : arrayOf<{ created_at?: string; full_name: string; pushed_at?: string }>(
        await get(`https://api.github.com/users/${source}/repos?sort=pushed&per_page=10`),
        "the repo list",
      )
        .filter((r) => [r.pushed_at, r.created_at].some((at) => at && at > since))
        .map((r) => r.full_name)
  const recipes: Recipe[] = []
  for (const repo of repos) {
    const [newest] = arrayOf<{ commit: { committer?: { date?: string }; message: string } }>(
      await get(`https://api.github.com/repos/${repo}/commits?since=${since}&per_page=10`),
      "the commit list",
    )
    if (newest)
      recipes.push({
        date: newest.commit.committer?.date ?? since,
        repo,
        subject: newest.commit.message.split("\n")[0]!,
      })
  }
  return recipes
}

// A moment as the owner reads it, its day in their zone before the dashboard's clock and zone name: `16 Dec, 8:00 pm IST`.
const cardTime = (at: string, zone: string): string => {
  const moment = new Date(at)
  const day = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", timeZone: zone })
  return `${day.format(moment)}, ${ownerTime(moment, zone)}`
}

const cell = (text: string) => text.replaceAll("|", "\\|")

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`

// The card's text: the fitting models' table, the moved recipes' table, and when each model came out.
const cardText = (rows: Build[], recipes: Recipe[], zone: string): string => {
  const head = `${count(rows.length, "new model fits", "new models fit")} our Sparks, and ${count(recipes.length, "recipe", "recipes")} changed.`
  const models = rows.length
    ? [
        "",
        "| Model | Build | Size | Fit |",
        "| --- | --- | --- | --- |",
        ...rows.map(
          (r) =>
            `| [${r.id}](https://huggingface.co/${r.id}) | ${r.build} | ${r.gib.toFixed(1)} GiB | ${r.gib <= ONE_SPARK_GIB ? "one Spark" : "both"} |`,
        ),
      ]
    : []
  const moved = recipes.length
    ? [
        "",
        "**New Spark recipes**",
        "",
        "| Recipe | Newest commit | Date |",
        "| --- | --- | --- |",
        ...recipes.map(
          (r) =>
            `| [${r.repo}](https://github.com/${r.repo}) | ${cell(r.subject)} | ${cardTime(r.date, zone)} |`,
        ),
      ]
    : []
  const notes = [
    ...rows.flatMap((r) =>
      r.createdAt ? [`- 🕐 ${r.id} came out ${cardTime(r.createdAt, zone)}.`] : [],
    ),
    "- 📨 The Planner weighs each one before any bench.",
  ]
  return [head, ...models, ...moved, "", ...notes].join("\n")
}

// model-watch: once a day, on the first beat after 03:30 UTC, reads each watched lab's newest models on Hugging Face and each Spark recipe source on GitHub, with no token and no model call, and posts one Inbox update, edited in place by its title, when a new model fits one Spark or both or a recipe moved. The seen file (model-watch.json in the data folder) keeps each model's first-seen time, the labs read once, the base models a card has shown and the last run; a lab's first read marks its models seen and posts nothing; a failed read skips that lab or source for the day with one line in ops/log/model-watch.log once the card is out; it then reads Anthropic's models page and sends the dispatcher one line for each class of models.claude with a newer id there, once ever (told); a failed post leaves the seen file, so the next beat tries again.
export const modelWatch =
  ({
    authors = HF_AUTHORS,
    get = httpGet,
    readPage = httpPage,
    sources = GH_SOURCES,
  }: Watch = {}) =>
  async (ctx: Context): Promise<void> => {
    const data = dirname(ctx.ops)
    const path = join(data, "model-watch.json")
    const kept = (await Bun.file(path)
      .json()
      .catch(() => null)) as Kept | null
    if (kept && Date.parse(kept.at) >= dueOf(ctx.now)) return
    const now = iso(ctx.now)
    const seen = { ...kept?.seen }
    const labs = new Set(kept?.labs)
    const shown = new Set(kept?.shown)
    const skipped: string[] = []
    const builds: Build[] = []
    for (const author of authors) {
      try {
        const lab = await readLab(get, author, seen, labs.has(author))
        for (const model of lab.fresh) seen[model.id] = now
        builds.push(...lab.builds)
        labs.add(author)
        for (const id of lab.unread)
          skipped.push(`${id}: skipped, no bit count in its name or config`)
      } catch (error) {
        skipped.push(`${author}: skipped today, ${(error as Error).message}`)
      }
    }
    const recipes: Recipe[] = []
    if (kept)
      for (const source of sources) {
        try {
          recipes.push(...(await readSource(get, source, kept.at)))
        } catch (error) {
          skipped.push(`${source}: skipped today, ${(error as Error).message}`)
        }
      }
    const smallest = new Map<string, Build>()
    for (const build of builds) {
      if (shown.has(build.base) || build.gib > BOTH_SPARKS_GIB) continue
      const best = smallest.get(build.base)
      if (!best || build.gib < best.gib) smallest.set(build.base, build)
    }
    const rows = [...smallest.values()].sort((a, b) => a.id.localeCompare(b.id))
    if (rows.length || recipes.length) {
      const read = await readPolicy(data)
      const zone = ruleSettings.get(
        read.settings ?? { schemaVersion: 1 as const, values: {} },
        "clock.ownerZone",
      )
      const roster = (await Bun.file(join(data, "roster.json"))
        .json()
        .catch(() => null)) as { agents?: unknown } | null
      const card = {
        from: managerOf(roster?.agents, "ops"),
        kind: "update",
        preview: { outcome: "finding", scope: "factory", text: cardText(rows, recipes, zone) },
        title: TITLE,
      }
      const posted = await ctx.run(
        ["bun", "run", "--silent", "--cwd", ctx.repo, "ask", "new"],
        120_000,
        JSON.stringify(card),
      )
      if (posted.code !== 0)
        throw new Error(`bun run ask new: ${posted.out.trim().split("\n").at(-1)}`)
      for (const row of rows) shown.add(row.base)
    }
    const told = new Set(kept?.told)
    try {
      const page = await readPage()
      // settings that do not read name no id to compare with, so the watch says nothing rather than compare with the defaults
      const { refusal, settings } = readPolicyOrDefaults(data)
      if (refusal !== undefined) throw new Error(refusal)
      const running = modelSettings.get(settings!, "models.claude")
      for (const { ours, theirs } of newerClaude(page, running, told)) {
        const line = `model-watch: Anthropic lists ${theirs.id}, newer than the ${theirs.family} we run (${ours.id})${priceOf(page, theirs)}. No setting changed.`
        if (await ctx.send("dispatcher", line, true)) told.add(theirs.id)
      }
    } catch (error) {
      skipped.push(`Anthropic's models page: skipped today, ${(error as Error).message}`)
    }
    await writeAtomic(
      path,
      JSON.stringify({
        at: now,
        labs: [...labs].sort(),
        seen,
        shown: [...shown].sort(),
        told: told.size ? [...told].sort() : undefined,
      }),
    )
    if (skipped.length) {
      await mkdir(join(ctx.ops, "log"), { recursive: true })
      await appendFile(
        join(ctx.ops, "log", "model-watch.log"),
        skipped.map((line) => `${now} ${line}\n`).join(""),
      )
    }
  }
