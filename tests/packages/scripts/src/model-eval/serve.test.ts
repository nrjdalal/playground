import { describe, expect, test } from "bun:test"

import type { Lease } from "../../../../../packages/scripts/src/leases/table"
import {
  giveBack,
  takeAll,
  type LeaseDeps,
} from "../../../../../packages/scripts/src/model-eval/lease"
import {
  buildArgv,
  parseServe,
  serve,
  stopArgv,
  type ServeConfig,
  type ServeDeps,
  type ServeLeases,
} from "../../../../../packages/scripts/src/model-eval/serve"
import { tableLeases } from "./lease-table"

type Deps = ServeDeps

// The lease calls a serve test records, each one the words it was called with.
const leaseCalls = () => {
  const said: string[][] = []
  const calls: ServeLeases = {
    giveBack: async (resources) => void said.push(["giveBack", ...(resources ?? ["all"])]),
    keep: () => true,
    take: async (resources) => {
      said.push(["take", ...resources])
      return { clash: null, taken: resources }
    },
  }
  return { calls, said }
}

// The table fake as the serve's own leases, so its take, its give back and its keep are the real table's.
const serveLeases = (deps: LeaseDeps): ServeLeases => ({
  giveBack: (resources) => giveBack(deps, resources),
  keep: () => true,
  take: (resources) => takeAll(deps, resources),
})

const deps = (): { deps: Deps; ran: string[][]; said: string[][] } => {
  const ran: string[][] = []
  const { calls, said } = leaseCalls()
  return {
    deps: {
      box: {
        metrics: async () => null,
        read: async (path: string) =>
          path === "/proc/meminfo" ? "MemAvailable:  8000000 kB\nMemTotal:  16000000 kB\n" : "",
        run: async (argv: string[], _timeoutMs?: number) => {
          ran.push(argv)
          return { code: 0, out: "abcdef0123456789" }
        },
      },
      fetch: async () => ({ ok: true, status: 200 }),
      hostname: "testbox",
      leases: calls,
      machine: "testbox",
      now: () => new Date("2026-12-19T18:00:00Z"),
      say: () => {},
      sleep: async () => {},
    } as unknown as Deps,
    ran,
    said,
  }
}

const startOptions = {
  box: "testbox",
  extra: [],
  image: "i",
  minutes: 720,
  name: "trial",
  needGib: 0,
  port: 8000,
  repo: "me/gpt",
  revision: "rev",
  server: {},
  stop: false,
}

const stopOptions = { ...startOptions, box: "", minutes: 720, repo: "", stop: true }

const NOW = new Date("2026-12-22T08:00:00Z")

const row = (over: Partial<Lease>): Lease => ({
  from: NOW.toISOString(),
  holder: "model-eval:old",
  mode: "exclusive",
  reason: "a served model-eval container",
  resource: "gpu:testbox",
  until: "2027-01-01T00:00:00.000Z",
  ...over,
})

describe("stopArgv", () => {
  test("removes the container by its name alone, no image or port", () => {
    expect(stopArgv("trial")).toEqual(["docker", "rm", "-f", "-v", "model-eval-trial"])
  })
})

describe("parseServe", () => {
  const config: ServeConfig = {
    box: "testbox",
    engine: { image: "my/hf:vllm@sha256:abc" },
    server: { "--kv-cache-dtype": "fp8" },
  }
  const options = (args: string[], cfg: ServeConfig | null) => {
    const parsed = parseServe(args, cfg)
    if ("error" in parsed) throw new Error(parsed.error)
    return parsed.options
  }

  test("--need-gib parses, and the config's box, image and server land in the options", () => {
    expect(
      options(["trial", "--repo", "me/gpt", "--revision", "abc", "--need-gib", "8"], config),
    ).toMatchObject({
      box: "testbox",
      image: "my/hf:vllm@sha256:abc",
      name: "trial",
      needGib: 8,
      port: 8000,
      repo: "me/gpt",
      revision: "abc",
      server: { "--kv-cache-dtype": "fp8" },
      stop: false,
    })
  })

  test("a --need-gib that is not a whole number is refused", () => {
    expect(
      parseServe(["trial", "--need-gib", "24.5", "--repo", "r", "--revision", "v"], config),
    ).toMatchObject({
      error: "--need-gib 24.5 is not a whole number, 0 or more",
    })
  })

  test("--image overrides the config's image", () => {
    expect(
      options(["trial", "--repo", "r", "--revision", "v", "--image", "img:1"], config).image,
    ).toBe("img:1")
  })

  test("a stray positional before -- is refused", () => {
    expect(parseServe(["trial", "oops", "--repo", "r", "--revision", "v"], config)).toMatchObject({
      error: "serve takes one name, not 2",
    })
  })

  test("a bad name is refused by its own word", () => {
    expect(parseServe(["Bad Name", "--repo", "r", "--revision", "v"], config)).toMatchObject({
      error: "name Bad Name is not a model folder name",
    })
  })

  test("the stop form needs no config", () => {
    expect(options(["--stop", "trial"], null)).toMatchObject({ name: "trial", stop: true })
  })

  test("--config after the name parses, in any position", () => {
    expect(
      options(["trial", "--repo", "r", "--revision", "v", "--config", "v1"], config).name,
    ).toBe("trial")
  })

  test("extras after -- ride in extra, and a missing --repo is refused", () => {
    expect(
      options(["trial", "--repo", "r", "--revision", "v", "--", "--quantization", "fp8"], config)
        .extra,
    ).toEqual(["--quantization", "fp8"])
    expect(parseServe(["trial", "--revision", "v"], config)).toMatchObject({
      error: expect.stringContaining("--repo"),
    })
  })

  test("an extra naming a flag the config pins is refused, in both spellings", () => {
    expect(
      parseServe(
        ["trial", "--repo", "r", "--revision", "v", "--", "--kv-cache-dtype", "fp8"],
        config,
      ),
    ).toMatchObject({ error: "the config pins --kv-cache-dtype, so serve refuses it after --" })
    expect(
      parseServe(["trial", "--repo", "r", "--revision", "v", "--", "--kv-cache-dtype=fp8"], config),
    ).toMatchObject({ error: "the config pins --kv-cache-dtype, so serve refuses it after --" })
  })

  test("an extra naming --model is refused, in both spellings", () => {
    expect(
      parseServe(["trial", "--repo", "r", "--revision", "v", "--", "--model", "x"], config),
    ).toMatchObject({ error: "serve sets --model itself, so serve refuses it after --" })
    expect(
      parseServe(["trial", "--repo", "r", "--revision", "v", "--", "--model=x"], config),
    ).toMatchObject({ error: "serve sets --model itself, so serve refuses it after --" })
  })

  test("an extra naming --port is refused, in both spellings", () => {
    expect(
      parseServe(["trial", "--repo", "r", "--revision", "v", "--", "--port", "9999"], config),
    ).toMatchObject({ error: "serve sets --port itself, so serve refuses it after --" })
    expect(
      parseServe(["trial", "--repo", "r", "--revision", "v", "--", "--port=9999"], config),
    ).toMatchObject({ error: "serve sets --port itself, so serve refuses it after --" })
  })

  test("an extra naming --revision is refused, in both spellings", () => {
    expect(
      parseServe(["trial", "--repo", "r", "--revision", "v", "--", "--revision", "w"], config),
    ).toMatchObject({ error: "serve sets --revision itself, so serve refuses it after --" })
    expect(
      parseServe(["trial", "--repo", "r", "--revision", "v", "--", "--revision=w"], config),
    ).toMatchObject({ error: "serve sets --revision itself, so serve refuses it after --" })
  })

  test("--for sets the lease window in the form leases take --for takes, 12 hours by default", () => {
    expect(options(["trial", "--repo", "r", "--revision", "v"], config).minutes).toBe(720)
    expect(
      options(["trial", "--repo", "r", "--revision", "v", "--for", "4h"], config).minutes,
    ).toBe(240)
    expect(
      options(["trial", "--repo", "r", "--revision", "v", "--for", "90m"], config).minutes,
    ).toBe(90)
  })

  test("a --for that is no window is refused", () => {
    expect(
      parseServe(["trial", "--repo", "r", "--revision", "v", "--for", "2d"], config),
    ).toMatchObject({
      error: "--for 2d takes a count of minutes or hours above 0, such as 90m or 4h",
    })
  })
})

describe("buildArgv", () => {
  const opts = (over: Partial<Parameters<typeof buildArgv>[0]>) =>
    buildArgv({
      extra: [],
      hfHost: "/home/box/models/hf",
      image: "my/hf:vllm-0.6.6",
      name: "trial",
      port: 8000,
      repo: "me/gpt",
      revision: "abc123",
      server: { "--gpu-memory-utilization": "0.7", "--enable-prefix-caching": true },
      ...over,
    })

  test("pins the image, names the container and the model, and serves on loopback", () => {
    expect(opts({ extra: ["--quantization", "fp8"] })).toEqual([
      "docker",
      "run",
      "-d",
      "-p",
      "127.0.0.1:8000:8000",
      "--name",
      "model-eval-trial",
      "--gpus",
      "all",
      "--ipc",
      "host",
      "-v",
      "/home/box/models/hf:/models/hf:ro",
      "-e",
      "HF_HOME=/models/hf",
      "-e",
      "HF_MODULES_CACHE=/tmp/hf_modules_cache",
      "--entrypoint",
      "vllm",
      "my/hf:vllm-0.6.6",
      "serve",
      "--model",
      "me/gpt",
      "--quantization",
      "fp8",
      "--revision",
      "abc123",
      "--gpu-memory-utilization",
      "0.7",
      "--enable-prefix-caching",
      "--port",
      "8000",
    ])
  })

  test("a bare flag stays bare and a value flag keeps its value", () => {
    const argv = opts({ server: { "--kv-cache-dtype": true } })
    expect(argv).toContain("--kv-cache-dtype")
    expect(argv[argv.indexOf("--kv-cache-dtype") + 1]).toBe("--port")
  })

  test("extra flags after -- ride after --model, ahead of the pinned values", () => {
    const argv = opts({ extra: ["--quantization", "fp8"] })
    expect(argv.slice(-2)).toEqual(["--port", "8000"])
    expect(argv.indexOf("--quantization")).toBeGreaterThan(argv.indexOf("--model"))
    expect(argv.indexOf("--quantization")).toBeLessThan(argv.indexOf("--revision"))
  })

  test("the GPU, the read-only HF cache and the writable module cache go into the argv", () => {
    const argv = opts({})
    expect(argv[argv.indexOf("--gpus") + 1]).toBe("all")
    expect(argv[argv.indexOf("--ipc") + 1]).toBe("host")
    expect(argv[argv.indexOf("-v") + 1]).toBe("/home/box/models/hf:/models/hf:ro")
    expect(argv).toContain("HF_HOME=/models/hf")
    expect(argv).toContain("HF_MODULES_CACHE=/tmp/hf_modules_cache")
  })
})

describe("serve stop", () => {
  test("removes the container by its name alone and reports it", async () => {
    const { deps: d, ran, said } = deps()
    const result = await serve(stopOptions, d)
    expect(ran[0]).toEqual(["docker", "rm", "-f", "-v", "model-eval-trial"])
    expect(said).toEqual([["giveBack", "all"]])
    expect(result).toEqual({ code: 0, line: "trial is stopped: model-eval-trial removed" })
  })

  test("a failed removal is refused with its line and leaves the leases standing", async () => {
    const { deps: d, ran, said } = deps()
    const b = {
      ...d.box,
      run: async (argv: string[]) => {
        ran.push(argv)
        return { code: 1, out: "no such container: model-eval-trial\n" }
      },
    }
    const result = await serve(stopOptions, { ...d, box: b })
    expect(result.code).toBe(1)
    expect(result.line).toContain("no such container")
    expect(ran[0]).toEqual(["docker", "rm", "-f", "-v", "model-eval-trial"])
    expect(said).toEqual([])
  })

  test("a stop whose give back fails refuses, and says its rows stand", async () => {
    const { deps: d } = deps()
    const result = await serve(stopOptions, {
      ...d,
      leases: { ...d.leases, giveBack: async () => "the lease table would not release" },
    })
    expect(result.code).toBe(1)
    expect(result.line).toContain("model-eval-trial removed, but its leases stand")
  })
})

describe("serve start", () => {
  const memory = (available: number) =>
    `MemAvailable: ${Math.round(available * 1024 * 1024)} kB\nMemTotal: 16000000 kB\n`

  test("takes the box's gpu and the server's sessions, and no cpu, before it runs docker", async () => {
    const { deps: d, ran, said } = deps()
    const result = await serve(startOptions, d)
    expect(said).toEqual([["take", "gpu:testbox", "model:testbox:8000"]])
    expect(ran[0]).toEqual(["docker", "pull", "i"])
    expect(result.code).toBe(0)
  })

  test("a dotted box names the machine's short name, so an eval run holds the same rows", async () => {
    const { deps: d, said } = deps()
    const result = await serve(
      { ...startOptions, box: "testbox.example.com" },
      { ...d, hostname: "testbox.example.com", machine: "testbox" },
    )
    expect(said).toEqual([["take", "gpu:testbox", "model:testbox:8000"]])
    expect(result.code).toBe(0)
  })

  test("a refused lease names the holder and its end time, and runs no docker command", async () => {
    const { deps: d, ran } = deps()
    const { deps: lease } = await tableLeases([row({})])
    const result = await serve(startOptions, { ...d, leases: serveLeases(lease) })
    expect(result.code).toBe(1)
    expect(result.line).toContain("gpu:testbox is held: model-eval:old")
    expect(result.line).toContain("until 2027-01-01T00:00:00.000Z")
    expect(ran.length).toBe(0)
  })

  test("a take that fails with no word refuses the start, and runs no docker command", async () => {
    const { deps: d, ran } = deps()
    const silent: LeaseDeps = {
      holder: "model-eval:trial",
      kept: [],
      minutes: 720,
      now: () => NOW.getTime(),
      reason: "a model-eval run",
      run: async (argv) => (argv.includes("take") ? { code: 1, out: "" } : { code: 0, out: "" }),
    }
    const result = await serve(startOptions, { ...d, leases: serveLeases(silent) })
    expect(result.code).toBe(1)
    expect(result.line).toContain("gpu:testbox could not be taken")
    expect(ran.length).toBe(0)
  })

  test("a row a forgotten start left ends at its end time, so a second start takes the gpu", async () => {
    const { deps: d, ran } = deps()
    const { deps: lease } = await tableLeases([row({ until: "2026-12-22T07:00:00.000Z" })])
    const result = await serve(startOptions, { ...d, leases: serveLeases(lease) })
    expect(result.code).toBe(0)
    expect(ran[0]).toEqual(["docker", "pull", "i"])
  })

  test("refuses to start when MemAvailable is below --need-gib", async () => {
    const { deps: d, ran, said } = deps()
    const box = {
      ...d.box,
      read: async (path: string) => (path === "/proc/meminfo" ? memory(1.5) : ""),
    }
    const result = await serve({ ...startOptions, needGib: 8 }, { ...d, box })
    expect(result.code).toBe(1)
    expect(result.line).toContain("below the --need-gib of 8")
    expect(ran.length).toBe(0)
    expect(said).toEqual([
      ["take", "gpu:testbox", "model:testbox:8000"],
      ["giveBack", "gpu:testbox", "model:testbox:8000"],
    ])
  })

  test("refuses to start when MemAvailable could not be read and --need-gib is set", async () => {
    const { deps: d, ran } = deps()
    const box = { ...d.box, read: async () => "" }
    const result = await serve({ ...startOptions, needGib: 8 }, { ...d, box })
    expect(result.code).toBe(1)
    expect(result.line).toContain("could not be read")
    expect(ran.length).toBe(0)
  })

  test("refuses a box other than the config's", async () => {
    const { deps: d, ran, said } = deps()
    const result = await serve(startOptions, { ...d, hostname: "otherbox" })
    expect(result.code).toBe(1)
    expect(result.line).toContain("config names testbox as its box, not otherbox")
    expect(ran.length).toBe(0)
    expect(said).toEqual([])
  })

  test("refuses when the image will not pull, runs nothing else, and gives its leases back", async () => {
    const { deps: d, ran, said } = deps()
    const box = {
      ...d.box,
      run: async (argv: string[]) => {
        ran.push(argv)
        return { code: 1, out: "manifest unknown\n" }
      },
    }
    const result = await serve(startOptions, { ...d, box })
    expect(result.code).toBe(1)
    expect(result.line).toContain("docker pull i failed")
    expect(ran.length).toBe(1)
    expect(said).toEqual([
      ["take", "gpu:testbox", "model:testbox:8000"],
      ["giveBack", "gpu:testbox", "model:testbox:8000"],
    ])
  })

  test("a throw before the container can exist gives its leases back and stands", async () => {
    const { deps: d, ran, said } = deps()
    const box = {
      ...d.box,
      run: async (): Promise<{ code: number; out: string }> => {
        throw new Error("docker is not running")
      },
    }
    await expect(serve(startOptions, { ...d, box })).rejects.toThrow("docker is not running")
    expect(ran.length).toBe(0)
    expect(said).toEqual([
      ["take", "gpu:testbox", "model:testbox:8000"],
      ["giveBack", "gpu:testbox", "model:testbox:8000"],
    ])
  })

  test("a start a signal stopped runs no docker run, so no container holds a box with its rows given back", async () => {
    const { deps: d, ran, said } = deps()
    const leases = { ...d.leases, keep: () => false }
    const result = await serve(startOptions, { ...d, leases })
    expect(result.code).toBe(1)
    expect(result.line).toContain("the start was stopped while it ran")
    expect(ran.filter((argv) => argv[0] === "docker" && argv[1] === "run").length).toBe(0)
    expect(said).toEqual([
      ["take", "gpu:testbox", "model:testbox:8000"],
      ["giveBack", "gpu:testbox", "model:testbox:8000"],
    ])
  })

  test("a failed docker run gives back what it took", async () => {
    const { deps: d, said } = deps()
    const box = {
      ...d.box,
      run: async (argv: string[]) => {
        if (argv[1] === "run") return { code: 1, out: "no such image\n" }
        return { code: 0, out: "" }
      },
    }
    const result = await serve(startOptions, { ...d, box })
    expect(result.code).toBe(1)
    expect(result.line).toContain("docker run failed")
    expect(said).toEqual([
      ["take", "gpu:testbox", "model:testbox:8000"],
      ["giveBack", "gpu:testbox", "model:testbox:8000"],
    ])
  })

  test("a refused connection is not ready yet, so the poll goes on", async () => {
    const { deps: d } = deps()
    let calls = 0
    const fetchStub = (async (): Promise<Response> => {
      if (calls++ < 2) throw new Error("ECONNREFUSED")
      return { ok: true, status: 200 } as Response
    }) as unknown as typeof fetch
    const result = await serve(startOptions, { ...d, fetch: fetchStub })
    expect(result.code).toBe(0)
    expect(result.line).toBe("trial is serving model-eval-trial on 127.0.0.1:8000")
  })

  test("the wait runs out, the logs are read first, and the line says the last one", async () => {
    const { deps: d, ran, said } = deps()
    let ticks = 0
    const now = () => new Date(Date.parse("2026-12-19T18:00:00Z") + ticks++ * 6 * 60_000)
    const fetchStub = (async (): Promise<Response> => {
      throw new Error("ECONNREFUSED")
    }) as unknown as typeof fetch
    const result = await serve(startOptions, { ...d, fetch: fetchStub, now })
    expect(result.code).toBe(1)
    expect(result.line).toContain(
      "within 10 min, and its last log line was abcdef0123456789, so it was removed",
    )
    expect(ran.at(-2)).toEqual(["sh", "-c", "docker logs --tail 5 model-eval-trial 2>&1"])
    expect(ran.at(-1)).toEqual(["docker", "rm", "-f", "-v", "model-eval-trial"])
    expect(said.at(-1)).toEqual(["giveBack", "gpu:testbox", "model:testbox:8000"])
  })

  test("a container with no logs leaves the line without a reason", async () => {
    const { deps: d } = deps()
    let ticks = 0
    const now = () => new Date(Date.parse("2026-12-19T18:00:00Z") + ticks++ * 6 * 60_000)
    const fetchStub = (async (): Promise<Response> => {
      throw new Error("ECONNREFUSED")
    }) as unknown as typeof fetch
    const box = { ...d.box, run: async () => ({ code: 0, out: "" }) }
    const result = await serve(startOptions, { ...d, box, fetch: fetchStub, now })
    expect(result.code).toBe(1)
    expect(result.line).toContain("within 10 min, so it was removed")
  })

  test("a container the removal could not take keeps its leases, so the box stays held", async () => {
    const { deps: d, said } = deps()
    let ticks = 0
    const now = () => new Date(Date.parse("2026-12-19T18:00:00Z") + ticks++ * 6 * 60_000)
    const fetchStub = (async (): Promise<Response> => {
      throw new Error("ECONNREFUSED")
    }) as unknown as typeof fetch
    const box = {
      ...d.box,
      run: async (argv: string[]) =>
        argv[1] === "rm" ? { code: 1, out: "no such container\n" } : { code: 0, out: "" },
    }
    const result = await serve(startOptions, { ...d, box, fetch: fetchStub, now })
    expect(result.code).toBe(1)
    expect(result.line).toContain("and is still there")
    expect(said).toEqual([["take", "gpu:testbox", "model:testbox:8000"]])
  })
})
