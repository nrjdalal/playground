import { afterAll, describe, expect, test } from "bun:test"
import { createHash } from "node:crypto"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { modelEval } from "../../../../../packages/scripts/src/model-eval/run"
import {
  speedFiles,
  toolsFiles,
  writeSet,
} from "../../../../../packages/scripts/src/model-eval/sets"

const root = mkdtempSync(join(tmpdir(), "model-eval-run-"))
afterAll(() => rmSync(root, { force: true, recursive: true }))

const config = {
  box: "made-up-box",
  engine: { image: "made-up@sha256:abc" },
  gate: { load5Max: 1, memSlackPct: 5, recheckMinutes: 15, waitMinutes: 120 },
  llamaBenchy: { bin: "llama-benchy", commit: "e9be344578cec17745066b220798b80a0d2686d3" },
  noisyAbove: 2,
  retries: 3,
  server: { "--served-model-name": "local" },
  speed: { cells: [], depths: [], outputLen: 1, pp: 1, runs: 1, settleSeconds: 0, tg: 1 },
  throwOut: { loadBench: 0.5, loadOver: 2, loadSeconds: 10, throttleMask: "0xE8" },
  tools: { concurrency: 1, maxSteps: 5, maxTokens: 64, passes: 2, requestSeconds: 5 },
}
mkdirSync(join(root, "config/runner"), { recursive: true })
writeFileSync(join(root, "config/runner/v1.json"), JSON.stringify(config))
const setDir = join(root, "sets/tools/v1")
mkdirSync(setDir, { recursive: true })
const files = {
  "items.jsonl": `${JSON.stringify({
    bucket: "simple",
    expect: [{ args: { file_path: ["/repo/a.ts"] }, name: "Read" }],
    id: "simple-1",
    messages: [{ content: "Read /repo/a.ts", role: "user" }],
  })}\n`,
  "tools.json": JSON.stringify([
    {
      name: "Read",
      parameters: {
        properties: { file_path: { type: "string" } },
        required: ["file_path"],
        type: "object",
      },
    },
  ]),
}
for (const [name, text] of Object.entries(files)) writeFileSync(join(setDir, name), text)
writeFileSync(
  join(setDir, "manifest.json"),
  JSON.stringify({
    files: Object.fromEntries(
      Object.entries(files).map(([name, text]) => [
        name,
        createHash("sha256").update(text).digest("hex"),
      ]),
    ),
  }),
)

const speedDir = join(root, "sets/speed/v1")
mkdirSync(speedDir, { recursive: true })
writeFileSync(join(speedDir, "manifest.json"), JSON.stringify({ files: {} }))

const INSPECT = [
  {
    Args: ["serve", "made-up/model-1", "--served-model-name", "local"],
    Config: { Env: [], Image: "made-up-image" },
    Image: "sha256:img",
    Mounts: [],
    Name: "/fake-vllm",
  },
]

// A box whose engine shows one foreign request on the first sample it is read for, so the first pass is thrown out.
const fakeBox = () => {
  let foreignOnce = true
  let metricsReads = 0
  return {
    metrics: async () => {
      metricsReads++
      // the gate's read comes first in each pass, then the sampler's
      const running = foreignOnce && metricsReads === 2 ? 3 : 0
      if (running) foreignOnce = false
      return `vllm:num_requests_running ${running}\nvllm:num_requests_waiting 0\n`
    },
    read: async (path: string) =>
      path === "/proc/loadavg"
        ? "0.20 0.30 0.30 1/100 1"
        : "MemTotal: 125000000 kB\nMemAvailable: 60000000 kB\n",
    run: async (argv: string[]) => {
      const line = argv.join(" ")
      if (line.startsWith("docker ps"))
        return { code: 0, out: "fake-vllm\t127.0.0.1:18001->8000/tcp\n" }
      if (line.startsWith("docker inspect")) return { code: 0, out: JSON.stringify(INSPECT) }
      if (line.startsWith("docker image")) return { code: 0, out: '["made-up@sha256:abc"]' }
      if (line.startsWith("docker top")) return { code: 0, out: "PID\n4242\n" }
      if (line.includes("--query-compute-apps")) return { code: 0, out: "4242\n" }
      if (argv[0] === "nvidia-smi") return { code: 0, out: "2500, 60, 0x0\n" }
      if (line === "llama-benchy --version")
        return { code: 0, out: "llama-benchy 0.4.1.dev3+gdeadbee\n" }
      return { code: 0, out: "" }
    },
  }
}

const fakeFetch = (async (url: string | URL | Request) => {
  if (String(url).endsWith("/version")) return Response.json({ version: "0.35.0" })
  return Response.json({
    choices: [
      {
        message: {
          content: null,
          tool_calls: [
            { function: { arguments: '{"file_path":"/repo/a.ts"}', name: "Read" }, id: "c1" },
          ],
        },
      },
    ],
  })
}) as typeof fetch

// deps for a run that is refused before it reads the box's state
const quietDeps = (box: ReturnType<typeof fakeBox>) => ({
  box,
  bun: "1.0.0",
  fetch: fakeFetch,
  hostname: "made-up-box",
  mkdir: async () => {},
  now: () => new Date(),
  readHost: async () => null,
  repoSha: "0",
  say: () => {},
  sleep: async () => {},
  user: "1000:1000",
  write: async () => {},
})
const options = (suites: ("speed" | "tools")[]) => ({
  endpoint: "http://127.0.0.1:18001",
  name: "model-1",
  root,
  setPins: {},
  suites,
})

describe("modelEval", () => {
  test("a tools run reruns its thrown-out pass and writes one row with every field", async () => {
    const written: Record<string, string> = {}
    const said: string[] = []
    const result = await modelEval(
      {
        endpoint: "http://127.0.0.1:18001",
        name: "model-1",
        root,
        setPins: {},
        suites: ["tools"],
      },
      {
        box: fakeBox(),
        bun: "1.0.0",
        fetch: fakeFetch,
        hostname: "made-up-box",
        mkdir: async () => {},
        now: () => new Date("2026-12-18T18:30:00.000Z"),
        readHost: async (path) => {
          try {
            return readFileSync(path, "utf8")
          } catch {
            return null
          }
        },
        repoSha: "0123456789abcdef",
        say: (line) => said.push(line),
        sleep: async () => {},
        user: "1000:1000",
        write: async (path, text) => {
          written[path] = text
        },
      },
    )
    expect(result.code).toBe(0)
    expect(said.join("\n")).toContain("foreign request")
    expect(result.row).toMatchObject({
      config: expect.stringMatching(/^runner\/v1@/),
      engine: { repo: "made-up/model-1", vllm: "0.35.0" },
      flags: [],
      nThrown: 1,
      nValid: 2,
      repoSha: "0123456789abcdef",
      sets: { tools: expect.stringMatching(/^v1@/) },
      tools: { counts: { pass: 2 }, items: 1, passAll: 1 },
    })
    expect(result.row?.gateBefore?.load5).toBe(0.3)
    expect(written[join(root, "results.md")]).toContain("| model-1 |")
    expect(written[join(root, "results.md")]).toContain("pass^2")
  }, 30_000)

  test("an endpoint that keeps failing ends each tools item as infra, apart from the model's own outcomes", async () => {
    const down = (async (url: string | URL | Request) =>
      String(url).endsWith("/version")
        ? Response.json({ version: "0.35.0" })
        : new Response("", { status: 503 })) as typeof fetch
    const result = await modelEval(options(["tools"]), {
      ...quietDeps(fakeBox()),
      fetch: down,
      readHost: async (path) => {
        try {
          return readFileSync(path, "utf8")
        } catch {
          return null
        }
      },
    })
    expect(result.code).toBe(0)
    expect(result.row?.tools?.counts).toEqual({ infra: 2 })
  }, 30_000)

  test("a failed docker inspect and an unreadable /version each refuse with a line", async () => {
    const box = fakeBox()
    const noInspect = {
      ...box,
      run: async (argv: string[]) =>
        argv.join(" ").startsWith("docker inspect")
          ? { code: 1, out: "Error: No such object: fake-vllm" }
          : box.run(argv),
    }
    const inspectRefused = await modelEval(options(["tools"]), quietDeps(noInspect))
    expect(inspectRefused.code).toBe(1)
    expect(inspectRefused.line).toContain("docker inspect")
    const noVersion = (async () => {
      throw new Error("connection refused")
    }) as unknown as typeof fetch
    const versionRefused = await modelEval(options(["tools"]), {
      ...quietDeps(fakeBox()),
      fetch: noVersion,
    })
    expect(versionRefused.code).toBe(1)
    expect(versionRefused.line).toContain("/version")
  })

  test("a refused run makes no run folder", async () => {
    const box = fakeBox()
    const benchy = {
      ...box,
      run: async (argv: string[]) =>
        argv.join(" ") === "llama-benchy --version"
          ? { code: 0, out: "llama-benchy 0.4.1.dev3+ge9be344\n" }
          : box.run(argv),
    }
    const made: string[] = []
    const result = await modelEval(options(["speed"]), {
      ...quietDeps(benchy),
      mkdir: async (path) => void made.push(path),
    })
    expect(result.line).toContain("HF_HOME")
    expect(made).toEqual([])
  })

  test("a box that stays busy stops the run with no row", async () => {
    const box = fakeBox()
    const busy = {
      ...box,
      read: async (path: string) => (path === "/proc/loadavg" ? "3 3 3 1/1 1" : box.read(path)),
    }
    let at = Date.parse("2026-12-18T18:30:00.000Z")
    const written: string[] = []
    const result = await modelEval(
      { endpoint: "http://127.0.0.1:18001", name: "model-1", root, setPins: {}, suites: ["tools"] },
      {
        box: busy,
        bun: "1.0.0",
        fetch: fakeFetch,
        hostname: "made-up-box",
        mkdir: async () => {},
        now: () => new Date(at),
        readHost: async () => null,
        repoSha: "0",
        say: () => {},
        sleep: async (ms) => {
          at += ms
        },
        user: "1000:1000",
        write: async (path) => {
          written.push(path)
        },
      },
    )
    expect(result.code).toBe(1)
    expect(result.line).toContain("load5 3")
    expect(written).toEqual([])
  })

  test("another box than the config's is refused before any read", async () => {
    const result = await modelEval(
      { endpoint: "http://127.0.0.1:18001", name: "model-1", root, setPins: {}, suites: ["tools"] },
      {
        box: fakeBox(),
        bun: "1.0.0",
        fetch: fakeFetch,
        hostname: "other-box",
        mkdir: async () => {},
        now: () => new Date(),
        readHost: async () => null,
        repoSha: "0",
        say: () => {},
        sleep: async () => {},
        user: "1000:1000",
        write: async () => {},
      },
    )
    expect(result).toMatchObject({ code: 1 })
    expect(result.line).toContain("made-up-box")
  })

  test("a server on another image than the config's digest is refused", async () => {
    const box = fakeBox()
    const other = {
      ...box,
      run: async (argv: string[]) =>
        argv.join(" ").startsWith("docker image")
          ? { code: 0, out: '["made-up@sha256:def"]' }
          : box.run(argv),
    }
    const result = await modelEval(options(["tools"]), quietDeps(other))
    expect(result.code).toBe(1)
    expect(result.line).toContain("made-up@sha256:def")
    expect(result.line).toContain("sha256:abc")
  })

  test("a llama-benchy built from another commit refuses the speed suite", async () => {
    const result = await modelEval(options(["speed"]), quietDeps(fakeBox()))
    expect(result.code).toBe(1)
    expect(result.line).toContain("e9be344")
    expect(result.line).toContain("deadbee")
  })
})

describe("modelEval on sets the builder writes", () => {
  test("reads both built sets, counts a cell's missing figure as failed, and marks the cell unstable", async () => {
    const built = mkdtempSync(join(tmpdir(), "model-eval-built-"))
    try {
      mkdirSync(join(built, "config/runner"), { recursive: true })
      writeFileSync(
        join(built, "config/runner/v1.json"),
        JSON.stringify({
          ...config,
          retries: 1,
          speed: { ...config.speed, cells: [{ c: 1, n: 2 }], runs: 1 },
        }),
      )
      const sources = [{ path: "made-up.ts", text: "export const madeUp = 1\n".repeat(20) }]
      const shape = { bookChars: 100, chars: 40, outputTokens: 8, prompts: 2, runs: 2 }
      await writeSet(built, "speed", speedFiles(sources, shape), { sha: "0".repeat(40) })
      await writeSet(
        built,
        "tools",
        await toolsFiles({
          items: [JSON.parse(files["items.jsonl"])],
          tools: JSON.parse(files["tools.json"]),
        }),
        { sha: "0".repeat(40) },
      )
      const box = fakeBox()
      const ran: string[][] = []
      const served = {
        ...box,
        run: async (argv: string[]) => {
          ran.push(argv)
          const line = argv.join(" ")
          if (line.startsWith("docker inspect"))
            return {
              code: 0,
              out: JSON.stringify([
                {
                  ...INSPECT[0],
                  Config: { Env: ["HF_HOME=/models/hf"], Image: "made-up-image" },
                  Mounts: [{ Destination: "/models/hf", Source: join(built, "hf") }],
                },
              ]),
            }
          if (line === "llama-benchy --version")
            return { code: 0, out: "llama-benchy 0.4.1.dev3+ge9be344\n" }
          return box.run(argv)
        },
      }
      const written: Record<string, string> = {}
      const result = await modelEval(
        {
          endpoint: "http://127.0.0.1:18001",
          name: "model-1",
          root: built,
          setPins: {},
          suites: ["speed", "tools"],
        },
        {
          ...quietDeps(served),
          readHost: async (path) => {
            // the bench's result with its figures missing, as a bench that changed its keys writes it
            if (/\/A-c1-r\d-t\d\.json$/.test(path))
              return JSON.stringify({ completed: 2, failed: 0, num_prompts: 2 })
            if (/\/B-(cold|cached)-r\d-t\d\.json$/.test(path))
              return JSON.stringify({ benchmarks: [] })
            try {
              return readFileSync(path, "utf8")
            } catch {
              return null
            }
          },
          write: async (path, text) => {
            written[path] = text
          },
        },
      )
      expect(result.code).toBe(0)
      expect(result.row?.sets).toEqual({
        speed: expect.stringMatching(/^v1@/),
        tools: expect.stringMatching(/^v1@/),
      })
      expect(result.row?.flags).toContain("A c1 unstable")
      expect(result.row?.speed?.["A c1"]).toBeUndefined()
      expect(result.row?.tools?.items).toBe(1)
      const datasets = ran
        .filter((argv) => argv.includes("bench"))
        .map((argv) => argv[argv.indexOf("--dataset-path") + 1])
      expect(new Set(datasets)).toEqual(
        new Set([
          "/evals/sets/speed/v1/decode-2k-r0.jsonl",
          "/evals/sets/speed/v1/decode-2k-r1.jsonl",
        ]),
      )
      expect(Object.keys(written).some((path) => path.endsWith("/samples-A-c1-r1-t0.json"))).toBe(
        true,
      )
    } finally {
      rmSync(built, { force: true, recursive: true })
    }
  }, 30_000)

  test("a llama-benchy that fell back to gpt2 and exits 0 fails its cell, naming the tokenizer", async () => {
    const built = mkdtempSync(join(tmpdir(), "model-eval-gpt2-"))
    try {
      mkdirSync(join(built, "config/runner"), { recursive: true })
      writeFileSync(
        join(built, "config/runner/v1.json"),
        JSON.stringify({ ...config, speed: { ...config.speed, cells: [], runs: 2 } }),
      )
      const sources = [{ path: "made-up.ts", text: "export const madeUp = 1\n".repeat(20) }]
      const shape = { bookChars: 100, chars: 40, outputTokens: 8, prompts: 2, runs: 2 }
      await writeSet(built, "speed", speedFiles(sources, shape), { sha: "0".repeat(40) })
      const refs = join(built, "hf/hub/models--made-up--model-1/refs")
      mkdirSync(refs, { recursive: true })
      writeFileSync(join(refs, "main"), "1".repeat(40))
      const box = fakeBox()
      let benches = 0
      const served = {
        ...box,
        run: async (argv: string[]) => {
          const line = argv.join(" ")
          if (line.startsWith("docker inspect"))
            return {
              code: 0,
              out: JSON.stringify([
                {
                  ...INSPECT[0],
                  Config: { Env: ["HF_HOME=/models/hf"], Image: "made-up-image" },
                  Mounts: [{ Destination: "/models/hf", Source: join(built, "hf") }],
                },
              ]),
            }
          if (line === "llama-benchy --version")
            return { code: 0, out: "llama-benchy 0.4.1.dev3+ge9be344\n" }
          if (argv[0] === "llama-benchy") {
            benches++
            // the lines llama-benchy prints at the pinned e9be344, from src/llama_benchy/corpus.py's _get_tokenizer
            return {
              code: 0,
              out: "Error loading tokenizer 'x': no file (lightweight tokenizer error: none)\nFalling back to 'gpt2' tokenizer as approximation.\n",
            }
          }
          return box.run(argv)
        },
      }
      const said: string[] = []
      const result = await modelEval(
        {
          endpoint: "http://127.0.0.1:18001",
          name: "model-1",
          root: built,
          setPins: {},
          suites: ["speed"],
        },
        {
          ...quietDeps(served),
          readHost: async (path) => {
            if (/\/B-(cold|cached)-r\d-t\d\.json$/.test(path))
              return JSON.stringify({ benchmarks: [] })
            try {
              return readFileSync(path, "utf8")
            } catch {
              return null
            }
          },
          say: (line: string) => said.push(line),
        },
      )
      expect(result.row?.flags).toEqual(["B cold no tokenizer", "B cached no tokenizer"])
      expect(result.row?.speed).toEqual({})
      expect(benches).toBe(2)
      expect(said.join("\n")).toContain(`${join(built, "hf")}/hub/models--made-up--model-1`)
    } finally {
      rmSync(built, { force: true, recursive: true })
    }
  }, 30_000)
})
