import { describe, expect, test } from "bun:test"

import { line } from "../../../../../packages/scripts/src/playground/doctor"
import { peerChecks } from "../../../../../packages/scripts/src/playground/peer-check"
import type { PeerRun } from "../../../../../packages/scripts/src/playground/peer-sync"

const PEERS = [{ name: "spark-b", target: "you@10.0.0.2" }]
const NEEDS = { claudeEmails: ["acct-one"], keychainService: "claude-seat", reviewers: true }

// Every remote call passes but the ones whose remote words, after the ssh target, start with the given words.
const failing =
  (start: string): PeerRun =>
  async (argv) => {
    const remote = argv.slice(argv.findIndex((word) => word.includes("@")) + 1).join(" ")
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
    ["~/.bun/bin/security", "peer spark-b claude token acct-one", "playground accounts add"],
    ["gh auth status", "peer spark-b github login", "gh auth login"],
    ["git config --get-all", "peer spark-b github login", "gh auth setup-git"],
    ["git config user.name", "peer spark-b git identity", "user.email"],
    ["git config user.email", "peer spark-b git identity", "user.email"],
    ["test -s", "peer spark-b login extension", "ext init"],
    ["env GH_CONFIG_DIR", "peer spark-b reviewer github login", "gh-reviewer"],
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
    const read = seen.find((argv) => argv.includes("~/.bun/bin/security"))!
    expect(read.slice(-5)).toEqual(["find-generic-password", "-s", "claude-seat", "-a", "acct-one"])
    expect(read).not.toContain("-w")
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
