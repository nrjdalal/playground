import { describe, expect, test } from "bun:test"

import { HARNESSES, pinText, readPin } from "../../../../packages/settings/src/harnesses"

describe("a backend pin", () => {
  test("reads in the shape spawn.sh writes it, each harness then each of its backends", () => {
    for (const harness of HARNESSES)
      for (const backend of harness.backends)
        expect(readPin(`${pinText(harness.id, backend)}\n`)).toEqual({
          backend,
          harness: harness.id,
        })
  })

  test("reads the local model's pin as Claude Code on local", () => {
    expect(readPin("claude-code local\n")).toEqual({ backend: "local", harness: "claude-code" })
  })

  test("#3894 reads a local pin that names its port, spawn.sh's --server, as Claude Code on local on that port", () => {
    expect(readPin("claude-code local 18001\n") as unknown).toEqual({
      backend: "local",
      harness: "claude-code",
      port: 18001,
    })
  })

  test("reads a pin written before the harness split, its backend alone, as Claude Code", () => {
    expect(readPin("glm\n")).toEqual({ backend: "glm", harness: "claude-code" })
    expect(readPin("claude")).toEqual({ backend: "claude", harness: "claude-code" })
  })

  test.each([
    "",
    "gpt",
    "openai",
    "codex claude",
    "claude-code gpt",
    "claude-code glm extra",
    "claude-code glm 18001",
    "claude-code local port",
    "claude-code local 18001 extra",
    "local 18001",
  ])("reads %p as no pin", (text) => {
    expect(readPin(text)).toBeNull()
  })
})
