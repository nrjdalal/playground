import { describe, expect, test } from "bun:test"

import { argOf, engineOf, serverDrift } from "../../../../../packages/scripts/src/model-eval/row"

// a container's args as `docker inspect` reads them off the vllm image: the serve subcommand, the model, then flags
const ARGS = [
  "serve",
  "made-up/model-1",
  "--served-model-name",
  "local",
  "--chat-template",
  "/models/model/template.jinja",
  "--gpu-memory-utilization",
  "0.5",
  "--enable-prefix-caching",
  "--override-generation-config",
  '{"top_p":0.95,"temperature":1.0}',
  "--speculative-config",
  '{"method":"mtp","num_speculative_tokens":2}',
]

describe("argOf", () => {
  test("reads --flag value, --flag=value and a bare flag", () => {
    expect(argOf(ARGS, "--served-model-name")).toBe("local")
    expect(argOf(["--max-model-len=131072"], "--max-model-len")).toBe("131072")
    expect(argOf(ARGS, "--enable-prefix-caching")).toBe(true)
    expect(argOf(ARGS, "--kv-cache-dtype")).toBeUndefined()
  })
})

describe("serverDrift", () => {
  test("a pinned value that differs, a number included, and a missing flag are each named", () => {
    expect(
      serverDrift(ARGS, {
        "--enable-chunked-prefill": true,
        "--gpu-memory-utilization": "0.7",
        "--served-model-name": "local",
      }),
    ).toEqual([
      "--enable-chunked-prefill is not set, config wants true",
      "--gpu-memory-utilization is 0.5, config wants 0.7",
    ])
  })

  test("a JSON value matches whatever order its keys are in", () => {
    expect(
      serverDrift(ARGS, {
        "--enable-prefix-caching": true,
        "--override-generation-config": '{"temperature":1.0,"top_p":0.95}',
      }),
    ).toEqual([])
  })
})

describe("engineOf", () => {
  test("the model's repo follows the serve subcommand, and its revision, template and draft read through the mounts", async () => {
    const files: Record<string, string> = {
      "/host/hf/hub/models--made-up--model-1/refs/main":
        "0123456789abcdef0123456789abcdef01234567\n",
      "/host/model/template.jinja": "{{ messages }}",
    }
    const engine = await engineOf(
      {
        Args: ARGS,
        Config: { Env: ["HF_HOME=/models/hf"], Image: "vllm/vllm-openai:v0.35.0" },
        Image: "sha256:img",
        Mounts: [
          { Destination: "/models/hf", Source: "/host/hf" },
          { Destination: "/models/model", Source: "/host/model" },
        ],
        Name: "/local-vllm",
      },
      ["vllm/vllm-openai@sha256:abc"],
      "0.35.0",
      async (path) => files[path] ?? null,
    )
    expect(engine).toMatchObject({
      container: "local-vllm",
      draft: "mtp x2",
      hfHome: "/host/hf",
      imageDigest: "vllm/vllm-openai@sha256:abc",
      repo: "made-up/model-1",
      revision: "0123456789abcdef0123456789abcdef01234567",
    })
    expect(engine.chatTemplate).toStartWith("sha256:")
  })

  test("a container started with --revision records the revision the server runs, not refs/main", async () => {
    const files: Record<string, string> = {
      "/host/hf/hub/models--org--m/refs/main": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\n",
    }
    const engine = await engineOf(
      {
        Args: [
          "serve",
          "org/m",
          "--revision",
          "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
          "--port",
          "8000",
        ],
        Config: { Env: ["HF_HOME=/models/hf"], Image: "vllm/vllm-openai:v0.35.0" },
        Image: "sha256:img",
        Mounts: [{ Destination: "/models/hf", Source: "/host/hf" }],
        Name: "/local-vllm",
      },
      [],
      "0.35.0",
      async (path) => files[path] ?? null,
    )
    expect(engine.revision).toBe("bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb")
  })

  test("a container with no --revision still records refs/main", async () => {
    const files: Record<string, string> = {
      "/host/hf/hub/models--org--m/refs/main": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\n",
    }
    const engine = await engineOf(
      {
        Args: ["serve", "org/m", "--port", "8000"],
        Config: { Env: ["HF_HOME=/models/hf"], Image: "vllm/vllm-openai:v0.35.0" },
        Image: "sha256:img",
        Mounts: [{ Destination: "/models/hf", Source: "/host/hf" }],
        Name: "/local-vllm",
      },
      [],
      "0.35.0",
      async (path) => files[path] ?? null,
    )
    expect(engine.revision).toBe("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa")
  })

  const inspectOf = (args: string[]) => ({
    Args: args,
    Config: { Env: ["HF_HOME=/models/hf"], Image: "vllm/vllm-openai:v0.35.0" },
    Image: "sha256:img",
    Mounts: [{ Destination: "/models/hf", Source: "/host/hf" }],
    Name: "/local-vllm",
  })

  test("a branch name started with --revision is read through the cache's refs/<name>", async () => {
    const files: Record<string, string> = {
      "/host/hf/hub/models--org--m/refs/main": `${"a".repeat(40)}\n`,
      "/host/hf/hub/models--org--m/refs/dev": `${"c".repeat(40)}\n`,
    }
    const engine = await engineOf(
      inspectOf(["serve", "org/m", "--revision", "dev"]),
      [],
      "0.35.0",
      async (path) => files[path] ?? null,
    )
    expect(engine.revision).toBe("c".repeat(40))
  })

  test("a branch name with no ref in the cache records unknown, never the name", async () => {
    const engine = await engineOf(
      inspectOf(["serve", "org/m", "--revision", "main"]),
      [],
      "0.35.0",
      async () => null,
    )
    expect(engine.revision).toBe("unknown")
  })

  test("a ref that holds no commit sha records unknown", async () => {
    const engine = await engineOf(
      inspectOf(["serve", "org/m", "--revision", "dev"]),
      [],
      "0.35.0",
      async () => "not-a-sha\n",
    )
    expect(engine.revision).toBe("unknown")
  })
})
