import { afterEach, beforeEach, describe, expect, test } from "bun:test"

import { memOf } from "../../../../../packages/scripts/src/local-model/model"
import {
  buildArgv,
  mountsReadOnly,
  serve,
  stopArgv,
  type ServeDeps,
} from "../../../../../packages/scripts/src/model-eval/serve"

type Deps = ServeDeps

const deps = (): { deps: Deps; ran: string[][] } => {
  const ran: string[][] = []
  return {
    deps: {
      box: {
        metrics: async () => null,
        read: async (path: string) =>
          path === "/proc/meminfo"
            ? "MemAvailable:  8000000 kB\nMemTotal:  16000000 kB\n"
            : path === "/proc/mounts"
              ? "/dev/sda1 /tmp ext4 rw,relatime\n"
              : "",
        run: async (argv: string[], _timeoutMs?: number) => {
          ran.push(argv)
          return { code: 0, out: "abcdef0123456789" }
        },
      },
      fetch: async () => ({ ok: true, status: 200 }),
      now: () => new Date("2026-12-19T18:00:00Z"),
      say: () => {},
      sleep: async () => {},
    } as unknown as Deps,
    ran,
  }
}

let hadHfHome = false
let hfHome: string | undefined

beforeEach(() => {
  hadHfHome = process.env.HF_HOME !== undefined
  hfHome = process.env.HF_HOME
  delete process.env.HF_HOME
})

afterEach(() => {
  if (hadHfHome) process.env.HF_HOME = hfHome
})

describe("stopArgv", () => {
  test("removes the container by its name alone, no image or port", () => {
    expect(stopArgv("trial")).toEqual(["docker", "rm", "-f", "-v", "model-eval-trial"])
  })
})

describe("buildArgv", () => {
  const opts = (over: Partial<Parameters<typeof buildArgv>[0]>) =>
    buildArgv({
      extra: [],
      hfModulesCache: null,
      image: "my/hf:vllm-0.6.6",
      name: "trial",
      port: 8000,
      revision: "abc123",
      repo: "me/gpt",
      server: { "--gpu-memory-utilization": "0.7", "--enable-prefix-caching": true },
      ...over,
    })

  test("pins the image, names the container and the model, and serves on loopback", () => {
    expect(opts({})).toEqual([
      "docker",
      "run",
      "-d",
      "-p",
      "127.0.0.1:8000:8000",
      "--name",
      "model-eval-trial",
      "--entrypoint",
      "vllm",
      "my/hf:vllm-0.6.6",
      "serve",
      "--model",
      "me/gpt",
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
    expect(argv.slice(argv.indexOf("--kv-cache-dtype") + 1, 2).join(" ")).not.toContain("dtype")
  })

  test("extra flags after -- ride on the end, straight to vllm serve", () => {
    const argv = opts({ extra: ["--quantization", "fp8"] })
    expect(argv.slice(-2)).toEqual(["--quantization", "fp8"])
    expect(argv.indexOf("--quantization") > argv.indexOf("--port")).toBe(true)
  })

  test("the cache flag is injected ahead of the image", () => {
    const argv = buildArgv({
      extra: [],
      hfModulesCache: "/tmp/hf_modules_cache",
      image: "img",
      name: "n",
      port: 1,
      revision: "r",
      repo: "repo",
      server: {},
    })
    expect(argv).toEqual([
      "docker",
      "run",
      "-d",
      "-p",
      "127.0.0.1:1:1",
      "--name",
      "model-eval-n",
      "--entrypoint",
      "vllm",
      "-e",
      "HF_MODULES_CACHE=/tmp/hf_modules_cache",
      "img",
      "serve",
      "--model",
      "repo",
      "--revision",
      "r",
      "--port",
      "1",
    ])
  })
})

describe("mountsReadOnly", () => {
  test("a read-only mount under the path returns true", () => {
    expect(
      mountsReadOnly("/dev/sda1 /opt hfs rw,atime\n/dev/sda1 /opt/hf hfs ro,atime\n", "/opt/hf"),
    ).toBe(true)
  })

  test("a writable mount, or a path it does not cover, returns false", () => {
    expect(mountsReadOnly("/dev/sda1 /opt hfs rw,atime\n", "/opt/hf")).toBe(false)
    expect(mountsReadOnly("/dev/sda1 /opt hfs ro,atime\n", "/other/hf")).toBe(false)
  })
})

describe("serve stop", () => {
  test("removes the container by its name alone and reports it", async () => {
    const { deps: d, ran } = deps()
    const result = await serve(
      {
        extra: [],
        image: "i",
        name: "trial",
        needGib: 0,
        port: 8000,
        repo: "r",
        revision: "rev",
        server: {},
        stop: true,
      },
      d,
    )
    expect(ran[0]).toEqual(["docker", "rm", "-f", "-v", "model-eval-trial"])
    expect(result).toEqual({ code: 0, line: "trial is stopped: model-eval-trial removed" })
  })

  test("a failed removal is refused with its line", async () => {
    const { deps: d, ran } = deps()
    const b = {
      ...d.box,
      run: async () => {
        ran.push(["docker", "rm", "-f", "-v", "x"])
        return { code: 1, out: "no such container: model-eval-trial\n" }
      },
    }
    const result = await serve(
      {
        extra: [],
        image: "i",
        name: "trial",
        needGib: 0,
        port: 8000,
        repo: "r",
        revision: "rev",
        server: {},
        stop: true,
      },
      { ...d, box: b },
    )
    expect(result.code).toBe(1)
    expect(result.line).toContain("no such container")
  })
})

describe("serve start", () => {
  const memory = (available: number) =>
    `MemAvailable: ${Math.round(available * 1024 * 1024)} kB\nMemTotal: 16000000 kB\n`

  test("starts the container and reports it running once /v1/models answers", async () => {
    const { deps: d, ran } = deps()
    const result = await serve(
      {
        extra: [],
        image: "i",
        name: "trial",
        needGib: 0,
        port: 8000,
        repo: "me/gpt",
        revision: "rev",
        server: {},
        stop: false,
      },
      d,
    )
    expect(ran[0]![0]).toBe("docker")
    expect(ran[0]).toContain("model-eval-trial")
    expect(result).toEqual({
      code: 0,
      line: "trial is serving model-eval-trial on 127.0.0.1:8000",
    })
  })

  test("refuses to start when MemAvailable is below --need-gib", async () => {
    const { deps: d, ran } = deps()
    const box = {
      ...d.box,
      read: async (path: string) =>
        path === "/proc/meminfo" ? memory(1.5) : "/dev/sda1 /tmp hfs rw\n",
    }
    const result = await serve(
      {
        extra: [],
        image: "i",
        name: "trial",
        needGib: 8,
        port: 8000,
        repo: "r",
        revision: "rev",
        server: {},
        stop: false,
      },
      { ...d, box },
    )
    expect(result.code).toBe(1)
    expect(result.line).toContain("below the --need-gib of 8")
    expect(ran.length).toBe(0)
  })

  test("writes modules to /tmp when the HF_HOME mount is read-only", async () => {
    const { deps: d, ran } = deps()
    process.env.HF_HOME = "/opt/hf"
    const box = {
      ...d.box,
      read: async (path: string) =>
        path === "/proc/meminfo" ? memory(64) : "/dev/sda1 /opt hfs rw\n/dev/sda1 /opt/hf hfs ro\n",
    }
    const result = await serve(
      {
        extra: [],
        image: "i",
        name: "trial",
        needGib: 0,
        port: 8000,
        repo: "r",
        revision: "rev",
        server: {},
        stop: false,
      },
      { ...d, box },
    )
    expect(result.code).toBe(0)
    expect(ran[0]).toContain("-e")
    expect(ran[0]).toContain("HF_MODULES_CACHE=/tmp/hf_modules_cache")
  })
})

describe("memOf", () => {
  test("parses MemAvailable and MemTotal in GiB", () => {
    expect(memOf("MemAvailable:  8000000 kB\nMemTotal:  16000000 kB\n")).toEqual({
      available: 7.62939453125,
      total: 15.2587890625,
    })
  })
})
