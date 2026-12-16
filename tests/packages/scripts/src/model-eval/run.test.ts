import { afterAll, describe, expect, test } from "bun:test"
import { createHash } from "node:crypto"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { modelEval } from "../../../../../packages/scripts/src/model-eval/run"

const root = mkdtempSync(join(tmpdir(), "model-eval-run-"))
afterAll(() => rmSync(root, { force: true, recursive: true }))

const config = {
  box: "made-up-box",
  engine: { image: "made-up-image" },
  gate: { load5Max: 1, memSlackPct: 5, recheckMinutes: 15, waitMinutes: 120 },
  llamaBenchy: { bin: "llama-benchy", commit: "made-up" },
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
  }, 30_000)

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
})
