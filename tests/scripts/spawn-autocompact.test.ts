import { describe, expect, setDefaultTimeout, test } from "bun:test"

import { execLine, launchAfterRm, placing, root, spawn } from "./spawn-fake"

// Every case runs spawn.sh, which starts fake processes and waits on them; one took 19.9s on the loaded runner box, so each gets twice that.
setDefaultTimeout(40_000)

const worker = ["worker", "worker-brave-otter", "b.md"]
const checker = (role: string) => ["column", role, `${role}-x`, "worker-x", "w1:p2", "r.md"]

describe("--autocompact sets one session's compact window", () => {
  test.each([
    { args: worker, label: "a worker" },
    { args: [...checker("reviewer"), "--pr", "1"], label: "a reviewer" },
    { args: [...checker("tester"), "--pr", "1"], label: "a tester" },
  ])("$label starts with it, and without it keeps the factory's window", async ({ args }) => {
    const given = await spawn([...args, "--autocompact", "200k"], [])
    expect(given.code, given.err).toBe(0)
    expect(launchAfterRm(given)).toContain(" --autocompact 200k ")
    const plain = await spawn([...args], [])
    expect(plain.code, plain.err).toBe(0)
    expect(launchAfterRm(plain)).not.toContain("--autocompact")
  })

  test("a worker's resume record leaves it out, so a restore can read the record", async () => {
    const r = await spawn([...worker, "--autocompact", "200k"], [])
    expect(r.code, r.err).toBe(0)
    const record = execLine(r, "worker-brave-otter")
    expect(record).toContain("exec spawn.sh resume worker-brave-otter ")
    expect(record).not.toContain("--autocompact")
  })

  test("a worker's resume takes it", async () => {
    const r = await spawn(
      ["resume", "worker-brave-otter", root, "--autocompact", "200000"],
      [],
      {},
      undefined,
      { backend: "claude", name: "worker-brave-otter" },
    )
    expect(r.code, r.err).toBe(0)
    expect(launchAfterRm(r)).toContain(" --autocompact 200000 ")
  })

  test("a manager's start carries none", async () => {
    const r = await spawn(["manager", "builder", "b.md"], [])
    expect(r.code, r.err).toBe(0)
    expect(launchAfterRm(r)).not.toContain("--autocompact")
  })

  test.each([
    {
      args: ["manager", "builder", "b.md", "--autocompact", "200k"],
      label: "a manager's start",
      says: "--autocompact is for a worker, a reviewer or a tester, not a lead",
    },
    {
      args: [...worker, "--backend", "local", "--autocompact", "200k"],
      label: "a local session",
      says: "a session on a local model takes no --autocompact",
    },
    {
      args: [...worker, "--autocompact", "99k"],
      label: "a size under Claude Code's 100k",
      says: "--autocompact takes",
    },
    {
      args: [...worker, "--autocompact", "auto"],
      label: "a word",
      says: "--autocompact takes",
    },
    {
      args: [...worker, "--autocompact", "200k", "--autocompact", "300k"],
      label: "a second one",
      says: "--autocompact takes",
    },
    {
      args: ["close", "worker-brave-otter", "--autocompact", "200k"],
      label: "a close",
      says: "close takes a session's name",
    },
  ])("$label is refused before herdr runs", async ({ args, says }) => {
    const r = await spawn([...args], [])
    expect(r.code).not.toBe(0)
    expect(placing(r)).toEqual([])
    expect(r.err).toContain(says)
  })
})
