import { describe, expect, setDefaultTimeout, test } from "bun:test"
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"

import { fake, placing, root, spawn } from "./spawn-fake"

// Every case runs spawn.sh, which starts fake processes and waits on them, some of them twice.
setDefaultTimeout(80_000)

const REPO = "acme/widget"
const OVER =
  "spawn.sh refuses t4n7vx-worker: 25 open pull requests, the cap is 25. Merge or close some first."
const ID = "a7e37f18-1fa1-4cb2-a26e-4ff414fd4b27"

// gh lists FAKE_OPEN_PRS, else fails as a signed-out gh does, and logs each call.
fake(
  "gh",
  `printf '%s\\n' "$*" >> "$HOME/gh.calls"
case "$*" in *"repos/${REPO}/pulls?"*) [ -z "$FAKE_OPEN_PRS" ] || { echo "$FAKE_OPEN_PRS"; exit 0; } ;; esac
echo "gh: To get started with GitHub CLI, please run: gh auth login" >&2
exit 4`,
)

const pulls = (n: number) =>
  Array.from({ length: n }, (_, i) => ({ base: "canary", head: `PG-${i + 1}-x`, number: i + 1 }))
const env = (open: object[] | undefined, extra: Record<string, string> = {}) => ({
  ...(open && { FAKE_OPEN_PRS: JSON.stringify(open) }),
  SETTINGS_JSON: JSON.stringify({ "factory.repo": REPO }),
  ...extra,
})
const WORKER = { name: "b9dqhp-worker", role: "worker", status: "working", task: "t" }
const worker = ["worker", "t4n7vx-worker", "b.md"]
const start = (
  args: string[],
  open: object[] | undefined,
  extra: Record<string, string> = {},
  setup?: (home: string) => void,
) => spawn(args, [], env(open, extra), undefined, undefined, setup)
const listCalls = (home: string) => {
  const log = join(home, "gh.calls")
  return existsSync(log)
    ? readFileSync(log, "utf8")
        .split("\n")
        .filter((line) => line.includes("/pulls?"))
    : []
}

const window = (home: string) => writeFileSync(join(home, ".playground", "priority.json"), "{}")

describe("new build work waits while gates.openPrCap pull requests or more are open", () => {
  test("a worker start at the cap is refused before a pane opens, naming the count and the cap", async () => {
    const r = await start(worker, pulls(25))
    expect(r.err).toContain(OVER)
    expect(r.code).not.toBe(0)
    expect(placing(r)).toEqual([])
    expect(existsSync(join(r.home, ".playground", "ops", "capacity.jsonl"))).toBe(false)
  })

  test("a worker start under the cap passes", async () => {
    const r = await start(worker, pulls(24))
    expect(r.err).toBe("")
    expect(r.code).toBe(0)
  })

  test.each([
    ["resume", ["resume", "t4n7vx-worker", root, ID, "--backend", "claude"]],
    [
      "reviewer",
      ["column", "reviewer", "t4n7vx-reviewer", "b9dqhp-worker", "w1:p2", "b.md", "--pr", "1"],
    ],
    [
      "tester",
      ["column", "tester", "t4n7vx-tester", "b9dqhp-worker", "w1:p2", "b.md", "--pr", "1"],
    ],
    ["runner", ["runner", "t4n7vx-runner", "b.md"]],
  ])("a %s passes, and lists nothing", async (_, args) => {
    const r = await start(args, pulls(25), { ROSTER_JSON: JSON.stringify({ agents: [WORKER] }) })
    expect(r.err).toBe("")
    expect(r.code).toBe(0)
    expect(listCalls(r.home)).toEqual([])
  })

  test("a worker that only reads passes, and lists nothing", async () => {
    const r = await start([...worker, "--reads-only"], pulls(25))
    expect(r.code).toBe(0)
    expect(listCalls(r.home)).toEqual([])
  })

  test("a worker whose roster row names an open pull request takes it over, and one naming a merged one waits", async () => {
    const row = (pr: number) =>
      JSON.stringify({
        agents: [
          {
            name: "t4n7vx-worker",
            pr: `https://github.com/${REPO}/pull/${pr}`,
            role: "worker",
            status: "ended",
            task: "t",
          },
        ],
      })
    const open = await start(worker, pulls(25), { ROSTER_JSON: row(3) })
    expect(open.err).toBe("")
    expect(open.code).toBe(0)
    const merged = await start(worker, pulls(25), { ROSTER_JSON: row(99) })
    expect(merged.err).toContain(OVER)
  })

  test("with factory.repo unset, as on a fresh install, nothing is listed and the start goes on", async () => {
    const r = await start(worker, pulls(25), { SETTINGS_JSON: "{}" })
    expect(r.err).toBe("")
    expect(r.code).toBe(0)
    expect(listCalls(r.home)).toEqual([])
  })

  test("a worker in a guarded org's checkout passes, and lists nothing", async () => {
    const r = await start(
      [...worker, "--in", "{home}/acme"],
      pulls(25),
      {
        SETTINGS_JSON: JSON.stringify({ "ext.links": { acme: ["acme"] }, "factory.repo": REPO }),
      },
      (home) => mkdirSync(join(home, "acme")),
    )
    expect(r.err).toBe("")
    expect(r.code).toBe(0)
    expect(listCalls(r.home)).toEqual([])
  })

  test("a pull request with its own line on the held list leaves the count, and a hold on every one leaves none out", async () => {
    const holding = (held: Record<string, string>) => (home: string) => {
      mkdirSync(join(home, ".playground", "ops", "report"), { recursive: true })
      writeFileSync(
        join(home, ".playground", "ops", "report", "held-prs.json"),
        JSON.stringify({ held }),
      )
    }
    const own = await start(worker, pulls(25), {}, holding({ [`${REPO}#3`]: "waits for a yes" }))
    expect(own.err).toBe("")
    expect(own.code).toBe(0)
    const all = await start(worker, pulls(25), {}, holding({ "*": "a ship" }))
    expect(all.err).toContain(OVER)
  })

  test("a --priority start, as a repair of a red canary is, passes and says so", async () => {
    const r = await start([...worker, "--priority"], pulls(25), {}, window)
    expect(r.code).toBe(0)
    expect(r.out).toContain(
      "spawn.sh: t4n7vx-worker skips the open pull requests cap, as a priority start on priority.json",
    )
    expect(listCalls(r.home)).toEqual([])
  })

  test("a count that cannot be read refuses the start and says why, and a --priority start still passes", async () => {
    const r = await start(worker, undefined)
    expect(r.err).toContain(
      "spawn.sh refuses t4n7vx-worker: it could not count the open pull requests, so no new build work starts: gh: To get started with GitHub CLI, please run: gh auth login. Fix that read and start it again; a --priority start still passes.",
    )
    expect(r.code).not.toBe(0)
    expect(placing(r)).toEqual([])
    const priority = await start([...worker, "--priority"], undefined, {}, window)
    expect(priority.err).toBe("")
    expect(priority.code).toBe(0)
  })

  test("a second start inside 5 minutes makes no call", async () => {
    const first = await start(worker, pulls(25))
    expect(listCalls(first.home)).toHaveLength(1)
    const kept = readFileSync(join(first.home, ".playground", "ops", "open-prs.json"), "utf8")
    const second = await start(worker, undefined, {}, (home) =>
      writeFileSync(join(home, ".playground", "ops", "open-prs.json"), kept),
    )
    expect(second.err).toContain(OVER)
    expect(listCalls(second.home)).toEqual([])
  })

  test("a takeover of a pull request opened after the list was kept passes, on one new call", async () => {
    const kept = JSON.stringify({ at: new Date().toISOString(), pulls: pulls(25), repo: REPO })
    const row = {
      name: "t4n7vx-worker",
      pr: `https://github.com/${REPO}/pull/26`,
      role: "worker",
      status: "ended",
      task: "t",
    }
    const r = await start(
      worker,
      pulls(26),
      { ROSTER_JSON: JSON.stringify({ agents: [row] }) },
      (home) => {
        mkdirSync(join(home, ".playground", "ops"), { recursive: true })
        writeFileSync(join(home, ".playground", "ops", "open-prs.json"), kept)
      },
    )
    expect(r.err).toBe("")
    expect(r.code).toBe(0)
    expect(listCalls(r.home)).toHaveLength(1)
  })
})
