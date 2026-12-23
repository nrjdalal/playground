import { afterAll, describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { line, peerOf } from "../../../../../packages/scripts/src/playground/doctor"
import { peerChecks, peerLines } from "../../../../../packages/scripts/src/playground/peer-check"
import type { PeerRun } from "../../../../../packages/scripts/src/playground/peer-sync"

const PEERS = [{ name: "spark-b", target: "you@10.0.0.2" }]
const NEEDS = { claudeEmails: ["acct-one"], keychainService: "claude-seat", reviewers: true }

const LAUNCH = 'env PATH="$HOME/.bun/bin:$PATH" '

// Every remote call passes but the ones whose remote words, after the ssh target, start with the given words.
const failing =
  (start: string): PeerRun =>
  async (argv) => {
    const remote = argv
      .slice(argv.findIndex((word) => word.includes("@")) + 1)
      .join(" ")
      .replace(LAUNCH, "")
    return { code: remote.startsWith(start) ? 1 : 0, out: "" }
  }

const NAMES = [
  "peer spark-b claude token acct-one",
  "peer spark-b github login",
  "peer spark-b git identity",
  "peer spark-b login extension",
  "peer spark-b reviewer github login",
]

const statuses = async (run: PeerRun, needs = NEEDS) =>
  Object.fromEntries((await peerChecks(PEERS, undefined, needs, run)).map((c) => [c.name, c]))

describe("peerChecks", () => {
  test("a peer holding every need reads one ok line for each", async () => {
    const got = await peerChecks(PEERS, undefined, NEEDS, failing("none"))
    expect(got.map((c) => c.name)).toEqual(NAMES)
    expect(got.every((c) => c.status === "ok")).toBe(true)
  })

  test.each([
    ["security", "peer spark-b claude token acct-one", "playground accounts add"],
    ["gh auth status", "peer spark-b github login", "gh auth login"],
    ["git config --get-all", "peer spark-b github login", "gh auth setup-git"],
    ["git config user.name", "peer spark-b git identity", "user.email"],
    ["git config user.email", "peer spark-b git identity", "user.email"],
    ["test -s", "peer spark-b login extension", "playground owner-run ext-init --on spark-b"],
    ["env GH_CONFIG_DIR", "peer spark-b reviewer github login", "gh auth login --insecure-storage"],
  ])(
    "a peer failing %s reads MISSING on its own line alone, with its fix",
    async (start, name, fix) => {
      const got = await statuses(failing(start))
      for (const [key, check] of Object.entries(got))
        expect(check.status).toBe(key === name ? "MISSING" : "ok")
      expect(got[name]?.detail).toContain(fix)
      expect(line(got[name]!)).toStartWith("MISSING")
    },
  )

  test("the claude token read names the service and the account, and never asks for the secret", async () => {
    const seen: string[][] = []
    await peerChecks(PEERS, undefined, NEEDS, async (argv) => {
      seen.push(argv)
      return { code: 0, out: "" }
    })
    const read = seen.find((argv) => argv.includes("security"))!
    expect(read.slice(-5)).toEqual(["find-generic-password", "-s", "claude-seat", "-a", "acct-one"])
    expect(read).not.toContain("-w")
  })

  test("every remote read runs under the launch PATH, and the reviewer's config folder is spelled with $HOME, since only bash expands a ~ after =", async () => {
    const seen: string[][] = []
    await peerChecks(PEERS, undefined, NEEDS, async (argv) => {
      seen.push(argv.slice(argv.indexOf("you@10.0.0.2") + 1))
      return { code: 0, out: "" }
    })
    const reads = seen.filter((words) => words[0] !== "true")
    expect(reads.length).toBeGreaterThan(5)
    for (const words of reads)
      expect(words.slice(0, 2)).toEqual(["env", 'PATH="$HOME/.bun/bin:$PATH"'])
    expect(reads.map((words) => words[3])).toContain(
      'GH_CONFIG_DIR="$HOME"/.playground/gh-reviewer',
    )
  })

  test("a machine with no reviewer login set has no reviewer line, and one with no Claude account no token line", async () => {
    const got = await peerChecks(
      PEERS,
      undefined,
      { claudeEmails: [], keychainService: "claude-seat", reviewers: false },
      failing("none"),
    )
    expect(got.map((c) => c.name)).toEqual([
      "peer spark-b github login",
      "peer spark-b git identity",
      "peer spark-b login extension",
    ])
  })

  test("a peer ssh cannot reach reads one MISSING line, and the other peer is still read", async () => {
    const run: PeerRun = async (argv) =>
      argv.includes("you@10.0.0.2")
        ? { code: 255, out: "ssh: connect to host 10.0.0.2 port 22: Connection timed out\n" }
        : { code: 0, out: "" }
    const got = await peerChecks(
      [...PEERS, { name: "spark-c", target: "me@10.0.0.3" }],
      undefined,
      NEEDS,
      run,
    )
    expect(got[0]).toEqual({
      detail:
        "fix: reach it by ssh as you@10.0.0.2 (ssh: connect to host 10.0.0.2 port 22: Connection timed out)",
      name: "peer spark-b",
      status: "MISSING",
    })
    expect(got).toHaveLength(6)
  })
})

const MACHINE_ONLY = {
  detail: "this machine only: PLAYGROUND_PEERS in .env adds a machine to sum",
  name: "machines",
  status: "ok" as const,
}

describe("peerLines", () => {
  test("names the machines the System page sums: this one alone, or this one and each peer", async () => {
    const data = folder()
    expect(await peerLines(folder(), data, ok)).toEqual([MACHINE_ONLY])
    const got = await peerLines(folder("PLAYGROUND_PEERS=spark-b=you@10.0.0.2\n"), data, ok)
    expect(got[0]).toEqual({ detail: "sums this machine, spark-b", name: "machines", status: "ok" })
  })

  const dirs: string[] = []
  afterAll(() => dirs.forEach((dir) => rmSync(dir, { force: true, recursive: true })))
  const folder = (env?: string) => {
    const dir = mkdtempSync(join(tmpdir(), "peer-lines-"))
    dirs.push(dir)
    if (env !== undefined) writeFileSync(join(dir, ".env"), env)
    return dir
  }
  const ok: PeerRun = async () => ({ code: 0, out: "" })

  test("reads the peers from the folder it is given", async () => {
    const desk = folder("PLAYGROUND_PEERS=spark-b=you@10.0.0.2\n")
    const main = folder()
    const data = folder()
    const names = (await peerLines(desk, data, ok)).map((c) => c.name)
    expect(names).toContain("peer spark-b github login")
    expect(await peerLines(main, data, ok)).toEqual([MACHINE_ONLY])
  })

  test("a PLAYGROUND_PEERS that does not read is one MISSING line, never no line", async () => {
    const got = await peerLines(folder("PLAYGROUND_PEERS=spark-b\n"), folder(), ok)
    expect(got).toHaveLength(1)
    expect(got[0]).toMatchObject({ name: "peer check", status: "MISSING" })
    expect(got[0]?.detail).toContain("PLAYGROUND_PEERS does not read")
  })

  test("a policy.json the settings refuse is one MISSING line naming why", async () => {
    const data = folder()
    mkdirSync(join(data, "extensions"), { recursive: true })
    writeFileSync(join(data, "extensions", "policy.json"), "{ not json")
    const got = await peerLines(folder("PLAYGROUND_PEERS=spark-b=you@10.0.0.2\n"), data, ok)
    expect(got).toHaveLength(1)
    expect(got[0]).toMatchObject({ name: "peer check", status: "MISSING" })
    expect(got[0]?.detail).toContain("policy.json")
  })

  test("doctor's peer read takes the peers from the Dashboard checkout the lookup names, when the repo it was given holds no .env", async () => {
    const desk = folder("PLAYGROUND_PEERS=spark-b=you@10.0.0.2\n")
    const main = folder()
    const data = folder()
    const got = await peerOf(main, data, () => desk, ok)
    expect(got.map((c) => c.name)).toContain("peer spark-b github login")
    expect(await peerOf(main, data, () => null, ok)).toEqual([MACHINE_ONLY])
  })
})
