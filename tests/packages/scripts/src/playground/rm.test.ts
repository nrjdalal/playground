import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import {
  chmodSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { basename, dirname, join } from "node:path"

import { approvedWords } from "../../../../../api/hono/src/lib/dashboard/approved-words"
import { CARVE_OUTS, LIMITS, listTrash } from "../../../../../packages/safe-delete/src"
import { GH_HANGS } from "../../../../../packages/scripts/src/gh-read"
import { APPROVALS, type CardItem } from "../../../../../packages/scripts/src/ops-tick/unused-card"
import {
  clonesOf,
  processesOf,
  RM_USAGE,
  type PrState,
  prStateOf,
  removePath,
  type RmDeps,
  rmArgs,
  rmDeps,
  rmPeerBytesCommand,
  rmPeerCommand,
  runRm,
  WAIT_MAX_MS,
} from "../../../../../packages/scripts/src/playground/rm"
import { runRmPeerMove } from "../../../../../packages/scripts/src/playground/rm-peer"
import { takeLock } from "../../../../../packages/scripts/src/playground/spawn"
import type { InboxItem } from "../../../../../packages/scripts/src/pr-merge/inbox-card"

test("rm takes one path, or --worktree's with an optional --discard and --pr, with an optional reason", () => {
  expect(rmArgs(["old"])).toEqual({
    discard: false,
    path: "old",
    reason: "playground rm",
    worktree: false,
  })
  expect(rmArgs(["--worktree", "wt", "--reason", "merged"])).toEqual({
    discard: false,
    path: "wt",
    reason: "merged",
    worktree: true,
  })
  expect(rmArgs(["--worktree", "wt", "--discard"])).toEqual({
    discard: true,
    path: "wt",
    reason: "playground rm",
    worktree: true,
  })
  expect(rmArgs(["--worktree", "wt", "--pr", "https://github.com/o/r/pull/1"])).toEqual({
    discard: false,
    path: "wt",
    pr: "https://github.com/o/r/pull/1",
    reason: "playground rm",
    worktree: true,
  })
})

test("rm takes --worktree <path> with --peer <machine>, a peer's worktree removed from the roster's machine", () => {
  expect(rmArgs(["--worktree", "wt", "--peer", "spark-b"])).toEqual({
    discard: false,
    path: "wt",
    peer: "spark-b",
    reason: "playground rm",
    worktree: true,
  })
  expect(
    rmArgs(["--worktree", "wt", "--peer", "spark-b", "--discard", "--reason", "merged"]),
  ).toEqual({
    discard: true,
    path: "wt",
    peer: "spark-b",
    reason: "merged",
    worktree: true,
  })
})

test("rm takes <path> with --peer <machine>, a peer session's scratch folder removed from the roster's machine", () => {
  expect(rmArgs(["/d/scratch/a", "--peer", "spark-b", "--reason", "merged"])).toEqual({
    discard: false,
    path: "/d/scratch/a",
    peer: "spark-b",
    reason: "merged",
    worktree: false,
  })
})

test("rm takes a path with --card <id>, the card that approved its removal, and an optional --peer <machine>", () => {
  expect(rmArgs(["/m/x.gguf", "--card", "c1", "--reason", "nightly-clean"])).toEqual({
    card: "c1",
    discard: false,
    path: "/m/x.gguf",
    reason: "nightly-clean",
    worktree: false,
  })
  expect(rmArgs(["/m/x.gguf", "--card", "c1", "--peer", "spark-b"])).toEqual({
    card: "c1",
    discard: false,
    path: "/m/x.gguf",
    peer: "spark-b",
    reason: "playground rm",
    worktree: false,
  })
})

test("rm takes --approve <id> <path> with an optional --peer <machine> and --keep", () => {
  expect(rmArgs(["--approve", "c1", "/m/x.gguf"])).toEqual({
    approve: "c1",
    keep: false,
    path: "/m/x.gguf",
  })
  expect(rmArgs(["--approve", "c1", "/m/x.gguf", "--peer", "spark-b", "--keep"])).toEqual({
    approve: "c1",
    keep: true,
    path: "/m/x.gguf",
    peer: "spark-b",
  })
  for (const words of [
    ["--approve", "c1"],
    ["--approve", "c1", "--keep"],
    ["--approve", "c1", "/m/x.gguf", "--keep", "--keep"],
    ["--approve", "c1", "/m/x.gguf", "--peer"],
    ["--approve", "c1", "/m/x.gguf", "--reason", "x"],
  ])
    expect(rmArgs(words)).toEqual({ error: RM_USAGE })
})

test("rm takes --list or --restore <id> alone", () => {
  expect(rmArgs(["--list"])).toEqual({ list: true })
  expect(rmArgs(["--restore", "20261102T120000Z-s/1"])).toEqual({ restore: "20261102T120000Z-s/1" })
})

test.each([
  [[]],
  [["a", "b"]],
  [["--worktree"]],
  [["--force", "a"]],
  [["--list", "a"]],
  [["a", "--worktree", "b"]],
  [["a", "--discard"]],
  [["--worktree", "wt", "--discard", "--discard"]],
  [["--worktree", "wt", "--decision", "#i9"]],
  [["--worktree", "wt", "--discard", "--decision"]],
  [["--worktree", "wt", "--discard", "--decision", "#i9"]],
  [["a", "--pr", "https://github.com/o/r/pull/1"]],
  [["--worktree", "wt", "--pr"]],
  [["--worktree", "wt", "--card", "c1"]],
  [["a", "--card"]],
  [["--worktree", "wt", "--card", "c1", "--peer", "spark-b"]],
])("rm refuses %j with its usage", (words) => {
  expect(rmArgs(words)).toEqual({ error: RM_USAGE })
})

test("rm refuses a --reason alongside a --peer, since a far-end removal is the peer's own card", () => {
  expect(
    rmArgs(["/m/x.gguf", "--card", "c1", "--peer", "spark-b", "--reason", "nightly-clean"]),
  ).toEqual({ error: RM_USAGE })
  expect(
    rmArgs(["/m/x.gguf", "--card", "c1", "--peer", "spark-b", "--reason", "playground rm"]),
  ).toEqual({ error: RM_USAGE })
})

// Each machine's mkdtemp folder lies in the sandbox's TMPDIR, which goes whole when the run ends, so no hook of this file removes it under a test timeout a loaded Mac stretches (#3471).
const FILES = LIMITS.files

const git = (cwd: string, ...args: string[]) => {
  const run = Bun.spawnSync(["git", "-c", "user.email=t@t", "-c", "user.name=t", ...args], { cwd })
  if (run.exitCode !== 0) throw new Error(run.stderr.toString())
  return run.stdout.toString().trim()
}

const file = (path: string, text = "x"): void => {
  mkdirSync(join(path, ".."), { recursive: true })
  writeFileSync(path, text)
}

// A mkdtemp machine: HOME with its main checkout and data folder, and deps that record each notify line.
const machine = () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "rm-")))
  const home = join(root, "home")
  const main = join(home, "playground")
  const data = join(home, ".playground")
  mkdirSync(join(main, ".claude", "worktrees"), { recursive: true })
  mkdirSync(data, { recursive: true })
  writeFileSync(join(data, "roster.json"), JSON.stringify({ agents: [] }))
  const told: string[] = []
  const deps: RmDeps = {
    clones: () => [],
    procs: () => [],
    data,
    defaultBranch: () => null,
    home,
    liveBranch: () => "live/dashboard",
    main,
    merged: () => false,
    mergedHead: () => null,
    notify: (text) => void told.push(text),
    places: () => [],
    prState: async () => null,
    session: async () => "j6rjgy-worker",
  }
  return { deps, home, main, root, told }
}

// A mkdtemp machine for a list: a data folder with the ops manager's roster, the saved list holding one image, and the approvals file; the list id with its one item.
const listMachine = (session = "ops") => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "rm-card-")))
  const home = join(root, "home")
  const main = join(home, "playground")
  const data = join(home, ".playground")
  mkdirSync(join(data, "ops", "tick"), { recursive: true })
  mkdirSync(main, { recursive: true })
  const cardId = "11111111-2222-3333-4444-555555555555"
  const item = {
    bytes: 300 * 1024 * 1024,
    id: "sha256:abc",
    kind: "image",
    machine: "here",
    path: "docker image img:1",
  } satisfies CardItem
  const pick = { bytes: item.bytes, machine: item.machine, path: item.path }
  writeFileSync(
    join(data, "roster.json"),
    JSON.stringify({ agents: [{ kind: "ops", name: "ops" }] }),
  )
  writeFileSync(
    join(data, "ops", "tick", "nightly-clean.json"),
    JSON.stringify({ card: { at: "2026-11-18T00:00:00.000Z", id: cardId, items: [item] } }),
  )
  const told: string[] = []
  const deps: RmDeps = {
    clones: () => [],
    data,
    defaultBranch: () => null,
    home,
    liveBranch: () => "live/dashboard",
    machine: "here",
    main,
    merged: () => false,
    mergedHead: () => null,
    notify: (text) => void told.push(text),
    places: () => [],
    prState: async () => null,
    procs: () => [],
    session: async () => session,
  }
  const approvals = () =>
    readFileSync(join(data, "ops", "tick", APPROVALS), "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line))
  return { cardId, data, deps, item, main, pick, approvals }
}

test("rm --approve writes one approval line naming who approved, at the list's size, and rm --card then reads it from the approvals file", async () => {
  const { approvals, cardId, data, deps, item, main, pick } = listMachine()
  const { code, out } = await rmTold(["--approve", cardId, pick.path], deps)
  expect(code).toBe(0)
  expect(out.join("\n")).toContain(`on list ${cardId}, as ops`)
  const [line] = approvals()
  expect(line).toMatchObject({ ...pick, by: "ops", choice: "remove", list: cardId })
  expect(Date.parse(line.at)).toBeGreaterThan(Date.parse("2026-11-18T00:00:00.000Z"))
  const repo0 = process.env.PLAYGROUND_REPO
  const data0 = process.env.PLAYGROUND_DATA_DIR
  process.env.PLAYGROUND_REPO = main
  process.env.PLAYGROUND_DATA_DIR = data
  try {
    expect(await rmDeps(main).approvals!(cardId)).toEqual([item])
  } finally {
    if (repo0 === undefined) delete process.env.PLAYGROUND_REPO
    else process.env.PLAYGROUND_REPO = repo0
    if (data0 === undefined) delete process.env.PLAYGROUND_DATA_DIR
    else process.env.PLAYGROUND_DATA_DIR = data0
  }
  expect(await rmTold(["--approve", cardId, pick.path, "--keep"], deps)).toMatchObject({ code: 0 })
  expect(approvals().map((a) => a.choice)).toEqual(["remove", "keep"])
})

test.each<[string, string, string[], string]>([
  ["a worker", "j6rjgy-worker", [], "--approve is for ops, "],
  [
    "another list's id",
    "ops",
    ["66666666-7777-8888-9999-000000000000"],
    "is not the list nightly-clean saved",
  ],
  [
    "a path the list does not name",
    "ops",
    ["", "docker image other:1"],
    "names no docker image other:1 on here",
  ],
  [
    "the item on another machine",
    "ops",
    ["", "", "--peer", "spark-b"],
    "names no docker image img:1 on spark-b",
  ],
])("rm --approve refuses %s and writes no line", async (_, session, words, said) => {
  const { cardId, data, deps, pick } = listMachine(session)
  const [id = "", path = "", ...rest] = words
  const { code, err } = await rmTold(["--approve", id || cardId, path || pick.path, ...rest], deps)
  expect(code).toBe(1)
  expect(err.join("\n")).toContain(said)
  expect(existsSync(join(data, "ops", "tick", APPROVALS))).toBe(false)
})

// rm's own reader of the approvals (rmDeps's), run against a list machine's data folder.
const readerOf = async <T>(main: string, data: string, run: (deps: RmDeps) => Promise<T>) => {
  const repo0 = process.env.PLAYGROUND_REPO
  const data0 = process.env.PLAYGROUND_DATA_DIR
  process.env.PLAYGROUND_REPO = main
  process.env.PLAYGROUND_DATA_DIR = data
  try {
    return await run(rmDeps(main))
  } finally {
    if (repo0 === undefined) delete process.env.PLAYGROUND_REPO
    else process.env.PLAYGROUND_REPO = repo0
    if (data0 === undefined) delete process.env.PLAYGROUND_DATA_DIR
    else process.env.PLAYGROUND_DATA_DIR = data0
  }
}

// A list machine after the night that sent Ops a peer's approved weights on list A and saved list B (or, with no B, no new list): the approval line at `bytes`, and the --card A --peer run with a stub ssh.
const afterSave = async (opts: { bytes?: number; next?: boolean } = {}) => {
  const { cardId, data, deps, main } = listMachine()
  const weights = {
    bytes: 7,
    kind: "weights",
    machine: "spark-b",
    path: "/home/me/models/hf/hub/models--nvidia--Qwen-27B",
  } satisfies CardItem
  const sent = { at: "2026-11-17T03:00:00.000Z", id: cardId, items: [weights] }
  const next = {
    at: "2026-11-18T03:00:00.000Z",
    id: "66666666-7777-8888-9999-000000000000",
    items: [],
  }
  writeFileSync(
    join(data, "ops", "tick", "nightly-clean.json"),
    JSON.stringify({ ...(opts.next === false ? {} : { card: next }), sent }),
  )
  writeFileSync(
    join(data, "ops", "tick", APPROVALS),
    JSON.stringify({
      at: "2026-11-17T09:00:00.000Z",
      by: "ops",
      bytes: opts.bytes ?? weights.bytes,
      choice: "remove",
      list: cardId,
      machine: weights.machine,
      path: weights.path,
    }),
  )
  const { seen, peer } = peerRun({ code: 0, out: "Deleted the weights on the peer" })
  const ran = await readerOf(main, data, (real) =>
    rmTold([weights.path, "--card", cardId, "--peer", "spark-b"], {
      ...deps,
      approvals: real.approvals,
      peer,
    }),
  )
  return { cardId, deps, ran, seen, weights }
}

test.each([
  ["the next list's save", {}],
  ["a night that saved no new list", { next: false }],
])(
  "rm --card <id> --peer removes a peer's approved Remove after %s, at the size it was approved at (#3161)",
  async (_, opts) => {
    const { cardId, ran, seen, weights } = await afterSave(opts)
    expect(ran.code).toBe(0)
    expect(seen).toEqual([
      { machine: "spark-b", command: rmPeerCommand(weights.path, weights.bytes, cardId) },
    ])
  },
)

test("rm --card <id> --peer still refuses after the next save an approval at another size, and sends no ssh (#3161)", async () => {
  const { ran, seen } = await afterSave({ bytes: 8 })
  expect(ran.code).toBe(1)
  expect(ran.err.join("\n")).toContain("holds no approved Remove")
  expect(seen).toEqual([])
})

test("rm --approve refuses the list a peer's Remove was sent from once the next list is saved, and --card refuses an id neither list holds (#3161)", async () => {
  const { cardId, deps, weights } = await afterSave()
  const { code, err } = await rmTold(["--approve", cardId, weights.path, "--peer", "spark-b"], deps)
  expect(code).toBe(1)
  expect(err.join("\n")).toContain(`list ${cardId} is not the list nightly-clean saved`)
  const other = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee"
  expect(await readerOf(deps.main, deps.data, (real) => real.approvals!(other))).toBe(
    `list ${other} is not the list nightly-clean saved`,
  )
})

test("runRm moves a path, lists it and restores it, telling no one", async () => {
  const { deps, home, told } = machine()
  const path = join(home, "old.txt")
  writeFileSync(path, "x")
  expect(await runRm([path], deps)).toBe(0)
  expect(existsSync(path)).toBe(false)
  expect(await runRm(["--list"], deps)).toBe(0)
  const [batch] = readdirSync(join(deps.data, "trash"))
  expect(await runRm(["--restore", `${batch}/1`], deps)).toBe(0)
  expect(existsSync(path)).toBe(true)
  expect(told).toEqual([])
})

test("rm of a tree leaves its node_modules and web/next/.next out of the trash, keeps every other file, and the move and restore lines name the install", async () => {
  const { deps, home } = machine()
  const tree = join(home, "review-clone")
  file(join(tree, "node_modules", "left-pad", "index.js"))
  file(join(tree, "packages", "web", "node_modules", "react", "index.js"))
  file(join(tree, "web", "next", ".next", "build-manifest.json"))
  file(join(tree, "web", "next", ".next-cache", "y.js"))
  file(join(tree, "src", "index.ts"))
  const log = console.log
  const said: string[] = []
  console.log = (line: string) => void said.push(line)
  const code = await runRm([tree, "--reason", "scratch"], deps)
  expect(code).toBe(0)
  const trash = join(deps.data, "trash")
  const [batch] = readdirSync(trash)
  const item = join(trash, batch, "1", "review-clone")
  expect(existsSync(join(item, "node_modules"))).toBe(false)
  expect(existsSync(join(item, "packages", "web", "node_modules"))).toBe(false)
  expect(existsSync(join(item, "web", "next", ".next"))).toBe(false)
  expect(existsSync(join(item, "web", "next", ".next-cache", "y.js"))).toBe(true)
  expect(existsSync(join(item, "src", "index.ts"))).toBe(true)
  expect(said.join("\n")).toContain("bun install")
  expect(await runRm(["--restore", `${batch}/1`], deps)).toBe(0)
  console.log = log
  expect(existsSync(join(tree, "src", "index.ts"))).toBe(true)
  expect(existsSync(join(tree, "node_modules"))).toBe(false)
  expect(said.join("\n")).toContain("bun install")
})

test("a strip that stops partway still moves the tree, and the move line names it", async () => {
  const { deps, home } = machine()
  const tree = join(home, "review-clone")
  file(join(tree, "node_modules", "locked", "child.js"))
  file(join(tree, "node_modules", "ok", "child.js"))
  file(join(tree, "src", "index.ts"))
  chmodSync(join(tree, "node_modules", "locked"), 0o555)
  const log = console.log
  const said: string[] = []
  console.log = (line: string) => void said.push(line)
  expect(await runRm([tree, "--reason", "scratch"], deps)).toBe(0)
  console.log = log
  expect(said.join("\n")).toContain("the strip stopped")
  const trash = join(deps.data, "trash")
  const [batch] = readdirSync(trash)
  expect(existsSync(join(trash, batch, "1", "review-clone", "src", "index.ts"))).toBe(true)
  chmodSync(join(trash, batch, "1", "review-clone", "node_modules", "locked"), 0o755)
})

test("the restore of a batch the strip took rebuildables from names the install", async () => {
  const { deps, home } = machine()
  const trash = join(deps.data, "trash")
  const batch = "20261101T120000Z-xssrgq"
  file(join(trash, batch, "1", "review-clone", "node_modules", "left-pad", "index.js"))
  file(join(trash, batch, "1", "review-clone", "src", "index.ts"))
  writeFileSync(
    join(trash, batch, "manifest.jsonl"),
    `${JSON.stringify({
      at: "2026-11-01T12:00:00.000Z",
      files: 2,
      id: `${batch}/1`,
      path: join(home, "review-clone"),
      reason: "playground rm",
      session: "xssrgq",
      size: 20,
      stripped: 1,
    })}\n`,
  )
  const log = console.log
  const said: string[] = []
  console.log = (line: string) => void said.push(line)
  expect(await runRm(["--restore", `${batch}/1`], deps)).toBe(0)
  console.log = log
  expect(existsSync(join(home, "review-clone", "src", "index.ts"))).toBe(true)
  expect(said.join("\n")).toContain("bun install")
})

test("runRm tells the dispatcher once when a session hits the per-minute cap, however many tries it refuses", async () => {
  const { deps, home, told } = machine()
  const paths = Array.from({ length: 14 }, (_, i) => {
    const path = join(home, `old-${i}.txt`)
    writeFileSync(path, "x")
    return path
  })
  const codes: number[] = []
  for (const path of paths) codes.push(await runRm([path], deps))
  expect(codes).toEqual([0, 0, 0, ...Array(11).fill(1)])
  expect(told).toEqual([expect.stringContaining("j6rjgy-worker: refused a 4th removal")])
})

// #2995: a session clearing several paths counted its own removals, and a wrong count was refused and alerted the dispatcher.
describe("rm --wait", () => {
  // A machine on a stand-in clock that only a sleep moves on, its session's three moves for the minute made 10 s apart, and a path for the fourth.
  const spent = async () => {
    const made = machine()
    let at = Date.parse("2026-11-02T12:00:00Z")
    const slept: number[] = []
    const deps: RmDeps = {
      ...made.deps,
      now: () => new Date(at),
      sleep: async (ms) => {
        slept.push(ms)
        at += ms
      },
    }
    const path = (name: string) => {
      writeFileSync(join(made.home, name), "x")
      return join(made.home, name)
    }
    for (const name of ["one", "two", "three"]) {
      expect((await rmTold([path(name)], deps)).code).toBe(0)
      at += 10_000
    }
    return { ...made, deps, path, slept }
  }

  test("a fourth removal waits for the window and goes, saying how long, with no alert; without the flag it is refused with the seconds left", async () => {
    const { deps, path, slept, told } = await spent()
    const fourth = path("fourth")
    const refused = await rmTold([fourth], { ...deps, notify: () => {} })
    expect(refused.code).toBe(1)
    expect(refused.err.join("\n")).toContain("the next may go in 30 s")
    expect(existsSync(fourth)).toBe(true)
    const waited = await rmTold([fourth, "--wait"], deps)
    expect(waited.code).toBe(0)
    expect(waited.out[0]).toBe("playground: waiting 30 s for the per-minute cap")
    expect(waited.out[1]).toContain("Moved to the trash as ")
    expect(slept).toEqual([30_000])
    expect(told).toEqual([])
    expect(existsSync(fourth)).toBe(false)
  })

  test("a removal inside the cap goes with no sleep", async () => {
    const { deps, home } = machine()
    writeFileSync(join(home, "one"), "x")
    const sleep = async () => expect.unreachable("it slept")
    expect((await rmTold([join(home, "one"), "--wait"], { ...deps, sleep })).code).toBe(0)
  })

  test("every other refusal comes at once, with the cap spent: a protected path, one outside the worktrees folder, a held worktree and one over the tripwire", async () => {
    const { deps, home, main, slept } = await spent()
    const big = join(home, "big")
    mkdirSync(big)
    writeFileSync(join(big, "x"), "")
    truncateSync(join(big, "x"), 2 * 1024 ** 3 + 1)
    const held = join(main, ".claude", "worktrees", "review-7")
    mkdirSync(join(held, "web"), { recursive: true })
    const row = { name: "abc123-reviewer", pr: "https://github.com/o/r/pull/7", status: "working" }
    writeFileSync(join(deps.data, "roster.json"), JSON.stringify({ agents: [row] }))
    for (const [words, why] of [
      [[join(deps.data, "roster.json")], "is inside the protected"],
      [["--worktree", big], "--worktree takes a folder in"],
      [["--worktree", held], "is held by abc123-reviewer"],
      [[big], "past the tripwire"],
    ] as const) {
      const { code, err } = await rmTold([...words, "--wait"], deps)
      expect({ code, err: err.join("\n") }).toEqual({ code: 1, err: expect.stringContaining(why) })
    }
    expect(slept).toEqual([])
    expect(existsSync(big)).toBe(true)
    expect(existsSync(held)).toBe(true)
  })

  test("every check runs again after the sleep: a path swapped for a link to a protected folder meanwhile stays", async () => {
    const { deps, home, path } = await spent()
    const fourth = path("fourth")
    const key = join(home, ".ssh")
    mkdirSync(key)
    const sleep = async (ms: number) => {
      await deps.sleep!(ms)
      rmSync(fourth)
      symlinkSync(key, fourth)
    }
    const { code, err } = await rmTold([fourth, "--wait"], { ...deps, sleep })
    expect(code).toBe(1)
    expect(err.join("\n")).toContain("is protected")
    expect(existsSync(key)).toBe(true)
  })

  test("two calls that wait for one free slot take turns: the second waits for the next one, and never does a minute hold a fourth move", async () => {
    const { deps, path, told } = await spent()
    const paths = [path("fourth"), path("fifth"), path("sixth"), path("seventh")]
    // each sleeper wakes once the shared clock has reached its time, the earliest first, so several calls wait at once
    let at = deps.now!().getTime()
    const asleep: { until: number; wake: () => void }[] = []
    const sleep = (ms: number) =>
      new Promise<void>((wake) => void asleep.push({ until: at + ms, wake }))
    const calls = paths.map((p) =>
      runRm([p, "--wait"], { ...deps, now: () => new Date(at), sleep }),
    )
    let done = false
    const all = Promise.all(calls).finally(() => (done = true))
    while (!done) {
      await Bun.sleep(5)
      const next = asleep.sort((a, b) => a.until - b.until)[0]
      if (!next) continue
      at = Math.max(at, next.until)
      for (const one of asleep.splice(0).filter((s) => s.until > at || (s.wake(), false)))
        asleep.push(one)
    }
    expect(await all).toEqual([0, 0, 0, 0])
    const moved = listTrash(join(deps.data, "trash"))
      .map((entry) => Date.parse(entry.at))
      .sort((a, b) => a - b)
    expect(moved).toHaveLength(7)
    for (let i = 3; i < moved.length; i++)
      expect(moved[i]! - moved[i - 3]!).toBeGreaterThanOrEqual(60_000)
    expect(told).toEqual([])
  })

  test("a waiting call tries only once the session's other one has let its lock go, and is refused past the bound while that one keeps it", async () => {
    const { deps, home } = machine()
    const path = join(home, "one")
    writeFileSync(path, "x")
    const hold = () => {
      const lock = takeLock(join(deps.data, "trash"), ".wait-j6rjgy-worker.lock")
      if ("held" in lock) throw new Error("the lock was not free")
      return lock
    }
    const first = hold()
    const stood: boolean[] = []
    const sleep = async () => {
      stood.push(existsSync(path))
      first.release()
    }
    expect((await rmTold([path, "--wait"], { ...deps, sleep })).code).toBe(0)
    expect(stood).toEqual([true])
    writeFileSync(path, "x")
    const second = hold()
    let at = Date.parse("2026-11-02T12:00:00Z")
    const started = at
    const { code, err } = await rmTold([path, "--wait"], {
      ...deps,
      now: () => new Date(at),
      sleep: async (ms) => void (at += ms),
    })
    second.release()
    expect({ code, err: err.join("\n") }).toEqual({
      code: 1,
      err: expect.stringContaining(
        "another playground rm --wait of j6rjgy-worker is still running",
      ),
    })
    expect(at - started).toBeLessThanOrEqual(WAIT_MAX_MS)
    expect(existsSync(path)).toBe(true)
  })

  test("the wait is bounded: past it the call is refused and the path stays", async () => {
    const { deps, path } = await spent()
    const fourth = path("fourth")
    let at = deps.now!().getTime()
    const started = at
    // another call of the session's takes each slot the moment it opens
    let taken = 0
    const sleep = async (ms: number) => {
      at += ms
      const other = path(`other-${taken++}`)
      await runRm([other], { ...deps, now: () => new Date(at) })
    }
    const { code, err } = await rmTold([fourth, "--wait"], {
      ...deps,
      now: () => new Date(at),
      sleep,
    })
    expect(code).toBe(1)
    expect(err.join("\n")).toContain("refused a 4th removal")
    expect(at - started).toBeLessThanOrEqual(WAIT_MAX_MS)
    expect(existsSync(fourth)).toBe(true)
  })

  test("goes with a path or --worktree alone, never with --card, --peer, --stray or --list", () => {
    expect(rmArgs(["old", "--wait"])).toMatchObject({ path: "old", wait: true })
    expect(rmArgs(["--worktree", "wt", "--wait"])).toMatchObject({ wait: true, worktree: true })
    for (const words of [
      ["/m/x", "--card", "c1", "--wait"],
      ["--worktree", "wt", "--peer", "spark-b", "--wait"],
      ["--stray", "/m/x", "--wait"],
      ["--list", "--wait"],
      ["old", "--wait", "--wait"],
    ])
      expect(rmArgs(words)).toHaveProperty("error")
  })
})

// #3693: git and gh asked in a folder with no .git answer for the main checkout around it
test("--worktree takes a folder with no .git in .claude/worktrees, asking neither git nor GitHub about it, and restore puts it back", async () => {
  const { deps, main } = machine()
  git(main, "init", "-q", "-b", "canary")
  writeFileSync(join(main, "README.md"), "x")
  git(main, "add", "README.md")
  git(main, "commit", "-qm", "init")
  const bare = join(main, ".claude", "worktrees", "review-7")
  mkdirSync(join(bare, "web"), { recursive: true })
  writeFileSync(join(bare, "web", "page.tsx"), "x")
  const prState = async () => expect.unreachable("it read a PR")
  const plain = await rmTold([bare], deps)
  expect(plain.err.join("\n")).toContain("playground rm --worktree removes it")
  expect((await rmTold(["--worktree", bare, "--discard"], { ...deps, prState })).code).toBe(0)
  expect(existsSync(bare)).toBe(false)
  const [entry] = listTrash(join(deps.data, "trash"))
  expect(entry).not.toHaveProperty("bundle")
  expect(entry).not.toHaveProperty("git")
  expect((await rmTold(["--restore", entry!.id], deps)).code).toBe(0)
  expect(existsSync(join(bare, "web", "page.tsx"))).toBe(true)
})

test("an end clears its scratch folder of 4 subfolders and its scratchpad in one move each, under the per-minute cap", async () => {
  const { deps, home, told } = machine()
  const scratch = join(home, ".playground", "scratch", "j6rjgy-worker")
  const pad = join(home, ".playground", "scratchpad", "j6rjgy-worker")
  for (const sub of ["a", "b", "c", "d"]) {
    mkdirSync(join(scratch, sub), { recursive: true })
    writeFileSync(join(scratch, sub, "work.txt"), "x")
  }
  mkdirSync(pad, { recursive: true })
  writeFileSync(join(pad, "brief.md"), "x")
  expect([await runRm([scratch], deps), await runRm([pad], deps)]).toEqual([0, 0])
  expect(listTrash(join(deps.data, "trash")).map((entry) => entry.path)).toEqual([scratch, pad])
  expect(told).toEqual([])
})

test("runRm clears the caller's own scratch folder", async () => {
  const { deps, home } = machine()
  const scratch = join(home, ".playground", "scratch", "j6rjgy-worker")
  mkdirSync(join(scratch, "tmp"), { recursive: true })
  writeFileSync(join(scratch, "tmp", "work.txt"), "x")
  expect(await runRm([scratch], deps)).toBe(0)
  expect(existsSync(scratch)).toBe(false)
})

test("runRm refuses another live session's scratch folder", async () => {
  const { deps, home } = pads([{ name: "a4b5c6-worker", status: "working" }], "scratch")
  const other = join(home, ".playground", "scratch", "a4b5c6-worker")
  mkdirSync(other, { recursive: true })
  expect(await runRm([other], deps)).toBe(1)
  expect(existsSync(other)).toBe(true)
})

test("runRm refuses a .. escape out of the caller's own scratch folder into a live session's", async () => {
  const { deps, home } = pads([{ name: "a4b5c6-worker", status: "working" }], "scratch")
  const scratch = join(home, ".playground", "scratch", "j6rjgy-worker")
  const other = join(home, ".playground", "scratch", "a4b5c6-worker")
  mkdirSync(other, { recursive: true })
  expect(await runRm([`${scratch}/../a4b5c6-worker`], deps)).toBe(1)
  expect(existsSync(other)).toBe(true)
})

test("runRm refuses a symlink inside the caller's own scratch folder that points out of it", async () => {
  const { deps, home } = machine()
  const scratch = join(home, ".playground", "scratch", "j6rjgy-worker")
  mkdirSync(join(home, ".ssh"), { recursive: true })
  mkdirSync(scratch, { recursive: true })
  symlinkSync(join(home, ".ssh"), join(scratch, "keys"))
  expect(await runRm([join(scratch, "keys")], deps)).toBe(1)
  expect(existsSync(join(scratch, "keys"))).toBe(true)
})

// The machine's scratchpad, or its scratch folder, with a roster of the given rows.
const pads = (rows: { name: string; status: string }[], dir = "scratchpad") => {
  const m = machine()
  writeFileSync(join(m.deps.data, "roster.json"), JSON.stringify({ agents: rows }))
  return { ...m, pad: join(m.deps.data, dir) }
}

test("runRm clears a path in the caller's own scratchpad folder", async () => {
  const { deps, pad } = pads([{ name: "j6rjgy-worker", status: "working" }])
  mkdirSync(join(pad, "j6rjgy-worker", "1929"), { recursive: true })
  writeFileSync(join(pad, "j6rjgy-worker", "1929", "probe.log"), "x")
  expect(await runRm([join(pad, "j6rjgy-worker", "1929")], deps)).toBe(0)
  expect(existsSync(join(pad, "j6rjgy-worker", "1929"))).toBe(false)
  expect(existsSync(join(pad, "j6rjgy-worker"))).toBe(true)
})

test.each(["scratchpad", "scratch"])(
  "runRm clears the whole %s folder of a session the roster lists as finished, or lists not at all, and --restore brings it back",
  async (dir) => {
    const { deps, pad } = pads(
      [
        { name: "a4b5c6-reviewer", status: "ended" },
        { name: "d7e8f9-runner", status: "parked" },
      ],
      dir,
    )
    for (const name of ["a4b5c6-reviewer", "d7e8f9-runner", "q1w2e3"]) {
      mkdirSync(join(pad, name, "shots"), { recursive: true })
      writeFileSync(join(pad, name, "shots", "a.png"), "x")
      expect(await runRm([join(pad, name)], deps)).toBe(0)
      expect(existsSync(join(pad, name))).toBe(false)
    }
    expect(existsSync(pad)).toBe(true)
    const moved = listTrash(join(deps.data, "trash")).find(
      (entry) => entry.path === join(pad, "q1w2e3"),
    )!
    expect(await runRm(["--restore", moved.id], deps)).toBe(0)
    expect(existsSync(join(pad, "q1w2e3", "shots", "a.png"))).toBe(true)
  },
)

test.each(["scratchpad", "scratch"])(
  "runRm refuses a live session's %s folder, every path in it, and its bare id's folder while any of that id's rows is live, to any other session",
  async (dir) => {
    const { deps, pad, told } = pads(
      [
        { name: "j6rjgy-worker", status: "working" },
        { name: "a4b5c6-reviewer", status: "waiting" },
        { name: "h1j2k3-tester", status: "starting" },
        { name: "p4q5r6-worker", status: "ended" },
        { name: "p4q5r6-reviewer", status: "working" },
      ],
      dir,
    )
    for (const path of [
      join(pad, "a4b5c6-reviewer"),
      join(pad, "a4b5c6-reviewer", "r1.md"),
      join(pad, "h1j2k3-tester"),
      join(pad, "h1j2k3"),
      join(pad, "p4q5r6"),
    ]) {
      mkdirSync(join(pad, "a4b5c6-reviewer"), { recursive: true })
      mkdirSync(join(pad, "h1j2k3-tester"), { recursive: true })
      mkdirSync(join(pad, "h1j2k3"), { recursive: true })
      mkdirSync(join(pad, "p4q5r6"), { recursive: true })
      writeFileSync(join(pad, "a4b5c6-reviewer", "r1.md"), "x")
      expect(await runRm([path], deps)).toBe(1)
      expect(existsSync(path)).toBe(true)
    }
    expect(told.every((line) => line.includes("is inside the protected"))).toBe(true)
  },
)

test("the tripwire's file count is 5,000 outside the rows that lower it", () => {
  expect(FILES).toBe(5000)
})

// The tripwire's file count, lowered for these rows alone, so a folder past it holds 51 files rather than 5,001, whose writes and walks took one row past its 30 s at load5 21 to 35 (#3471); the rows outside keep 5,000 in the --worktree refusal's text
describe("past the tripwire's file count", () => {
  beforeAll(() => void (LIMITS.files = 50))
  afterAll(() => void (LIMITS.files = FILES))

  // A folder of one file more than the tripwire's count, spread over subfolders.
  const overCount = (dir: string) => {
    for (let i = 0; i <= LIMITS.files; i++) {
      const sub = join(dir, "clone", String(i % 50))
      if (i < 50) mkdirSync(sub, { recursive: true })
      writeFileSync(join(sub, String(i)), "x")
    }
  }

  test.each(["scratchpad", "scratch"])(
    "runRm clears an ended session's whole %s folder over the tripwire's file count, and --restore brings back every file",
    async (dir) => {
      const { deps, pad } = pads([{ name: "a4b5c6-worker", status: "ended" }], dir)
      const folder = join(pad, "a4b5c6-worker")
      overCount(folder)
      expect(await runRm([folder], deps)).toBe(0)
      expect(existsSync(folder)).toBe(false)
      const moved = listTrash(join(deps.data, "trash")).find((entry) => entry.path === folder)!
      expect(moved.files).toBe(LIMITS.files + 1)
      expect(await runRm(["--restore", moved.id], deps)).toBe(0)
      expect(
        readdirSync(folder, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()),
      ).toHaveLength(LIMITS.files + 1)
    },
  )

  // the file count does not apply to an ended session's whole folder, so its refusal names the byte cap alone
  test.each(["scratchpad", "scratch"])(
    "runRm refuses an ended session's whole %s folder over 2 GB, naming the 2 GB cap alone",
    async (dir) => {
      const { deps, pad, told } = pads([{ name: "a4b5c6-worker", status: "ended" }], dir)
      const folder = join(pad, "a4b5c6-worker")
      mkdirSync(folder, { recursive: true })
      writeFileSync(join(folder, "big.bin"), "")
      truncateSync(join(folder, "big.bin"), 2 * 1024 ** 3 + 1)
      expect(await runRm([folder], deps)).toBe(1)
      expect(existsSync(join(folder, "big.bin"))).toBe(true)
      expect(told.filter((line) => line.includes("past the tripwire"))).toEqual([
        expect.stringContaining(" holds over 2 GB, past the tripwire"),
      ])
    },
  )

  test("runRm keeps the tripwire's file count and its alert for a path inside an ended folder and any other path", async () => {
    for (const at of [
      (pad: string) => join(pad, "a4b5c6-worker", "1938"),
      (pad: string) => join(pad, "..", "..", "big"),
    ]) {
      const { deps, pad, told } = pads([
        { name: "j6rjgy-worker", status: "working" },
        { name: "a4b5c6-worker", status: "ended" },
      ])
      const path = at(pad)
      overCount(path)
      expect(await runRm([path], deps)).toBe(1)
      expect(existsSync(join(path, "clone", "0", "0"))).toBe(true)
      expect(told.some((line) => line.includes("past the tripwire"))).toBe(true)
    }
  })

  // a ship rehearsal in the caller's own scratchpad folder holds two clones, past the tripwire's file count under 2 GB
  test("runRm clears a folder inside the caller's own scratchpad folder past the tripwire's file count, refuses it past 2 GB, and refuses one inside another session's", async () => {
    const { deps, pad } = pads([
      { name: "j6rjgy-worker", status: "working" },
      { name: "a4b5c6-worker", status: "working" },
    ])
    const rehearsal = join(pad, "j6rjgy-worker", "ship-rehearsal")
    overCount(rehearsal)
    expect(await runRm([rehearsal], deps)).toBe(0)
    expect(existsSync(rehearsal)).toBe(false)
    expect(existsSync(join(pad, "j6rjgy-worker"))).toBe(true)
    expect(
      listTrash(join(deps.data, "trash")).find((entry) => entry.path === rehearsal)?.files,
    ).toBe(LIMITS.files + 1)
    const huge = join(pad, "j6rjgy-worker", "huge")
    mkdirSync(huge, { recursive: true })
    writeFileSync(join(huge, "big.bin"), "")
    truncateSync(join(huge, "big.bin"), 2 * 1024 ** 3 + 1)
    expect(await runRm([huge], deps)).toBe(1)
    expect(existsSync(join(huge, "big.bin"))).toBe(true)
    const theirs = join(pad, "a4b5c6-worker", "ship-rehearsal")
    overCount(theirs)
    expect(await runRm([theirs], deps)).toBe(1)
    expect(existsSync(join(theirs, "clone", "0", "0"))).toBe(true)
  })

  // #3412: an absolute PLAYGROUND_DATA_DIR away from HOME/.playground holds the session's own scratchpad
  test("runRm moves a folder in the caller's own scratchpad whole past the tripwire's file count, under a data folder away from HOME", async () => {
    const m = machine()
    const data = join(m.root, "data")
    mkdirSync(data, { recursive: true })
    writeFileSync(
      join(data, "roster.json"),
      JSON.stringify({ agents: [{ name: "j6rjgy-worker", status: "working" }] }),
    )
    const deps = { ...m.deps, data }
    const rehearsal = join(data, "scratchpad", "j6rjgy-worker", "ship-rehearsal")
    overCount(rehearsal)
    expect(await runRm([rehearsal], deps)).toBe(0)
    expect(existsSync(rehearsal)).toBe(false)
    expect(listTrash(join(data, "trash")).find((entry) => entry.path === rehearsal)?.files).toBe(
      LIMITS.files + 1,
    )
  })

  test("an end leaves its own scratch or scratchpad folder over the tripwire in place, with no move and no alert, its refusal naming who clears it", async () => {
    for (const dir of ["scratch", "scratchpad"]) {
      const { deps, told } = pads([{ name: "j6rjgy-worker", status: "working" }])
      const folder = join(deps.data, dir, "j6rjgy-worker")
      overCount(folder)
      const errors: string[] = []
      const error = console.error
      console.error = (line: string) => void errors.push(line)
      try {
        expect(await runRm([folder], deps)).toBe(1)
      } finally {
        console.error = error
      }
      expect(existsSync(join(folder, "clone", "0", "0"))).toBe(true)
      expect(listTrash(join(deps.data, "trash"))).toEqual([])
      expect(told).toEqual([])
      expect(errors.join("\n")).toContain("leave it in place whole, never split")
    }
  })

  // The own folder's plain refusal reaches nothing else: each path here, over the tripwire, keeps its alert.
  test("over the tripwire, another session's folder, a folder above the own one, the own folder as a symlink and that symlink's target still alert", async () => {
    const own = (data: string, dir: string) => join(data, dir, "j6rjgy-worker")
    const filled = (path: string, at = path) => {
      overCount(path)
      return at
    }
    const linked = (data: string, home: string, at: string) => {
      overCount(join(home, "big"))
      mkdirSync(join(data, "scratchpad"), { recursive: true })
      symlinkSync(join(home, "big"), own(data, "scratchpad"))
      return at
    }
    const cases: [string, (data: string, home: string) => string][] = [
      ["another session's scratch", (data) => filled(join(data, "scratch", "a4b5c6-worker"))],
      ["another session's scratchpad", (data) => filled(join(data, "scratchpad", "a4b5c6-worker"))],
      ["scratch/ itself", (data) => filled(own(data, "scratch"), join(data, "scratch"))],
      ["scratchpad/ itself", (data) => filled(own(data, "scratchpad"), join(data, "scratchpad"))],
      ["the own folder as a symlink", (data, home) => linked(data, home, own(data, "scratchpad"))],
      ["the own folder's symlink target", (data, home) => linked(data, home, join(home, "big"))],
    ]
    for (const [name, at] of cases) {
      const { deps, home, told } = pads([
        { name: "j6rjgy-worker", status: "working" },
        { name: "a4b5c6-worker", status: "working" },
      ])
      const path = at(deps.data, home)
      const error = console.error
      console.error = () => {}
      try {
        expect([name, await runRm([path], deps)]).toEqual([name, 1])
      } finally {
        console.error = error
      }
      expect([name, listTrash(join(deps.data, "trash"))]).toEqual([name, []])
      expect([name, told.length]).toEqual([name, 1])
    }
  })

  test("a symlink inside the own scratch folder to a folder over the tripwire moves alone, its target whole, with no alert", async () => {
    const { deps, home, told } = machine()
    const link = join(deps.data, "scratch", "j6rjgy-worker", "out")
    overCount(join(home, "big"))
    mkdirSync(dirname(link), { recursive: true })
    symlinkSync(join(home, "big"), link)
    expect(await runRm([link], deps)).toBe(0)
    expect(listTrash(join(deps.data, "trash")).map((entry) => entry.path)).toEqual([link])
    expect(existsSync(join(home, "big", "clone", "0", "0"))).toBe(true)
    expect(told).toEqual([])
  })
})

test.each(["scratchpad", "scratch"])(
  "--restore refuses a path inside an ended %s folder while a symlink stands at that folder or at a folder between",
  async (dir) => {
    const { deps, home, pad } = pads([], dir)
    mkdirSync(join(home, "kept"), { recursive: true })
    for (const [moved, link] of [
      [join(pad, "q1w2e3", "shots"), join(pad, "q1w2e3")],
      [join(pad, "z9x8c7", "a", "shots"), join(pad, "z9x8c7", "a")],
    ] as const) {
      mkdirSync(moved, { recursive: true })
      writeFileSync(join(moved, "a.png"), "x")
      expect(await runRm([moved], deps)).toBe(0)
      const entry = listTrash(join(deps.data, "trash")).find((e) => e.path === moved)!
      rmSync(link, { recursive: true })
      symlinkSync(join(home, "kept"), link)
      expect(await runRm(["--restore", entry.id], deps)).toBe(1)
      expect(existsSync(join(home, "kept", "shots"))).toBe(false)
    }
  },
)

test.each(["scratchpad", "scratch"])(
  "runRm refuses the %s folder itself, every other path in the data folder, an ended session's folder that is a symlink, and any of them while the roster cannot be read",
  async (dir) => {
    const { deps, home, pad } = pads([{ name: "a4b5c6-reviewer", status: "ended" }], dir)
    mkdirSync(join(pad, "a4b5c6-reviewer"), { recursive: true })
    mkdirSync(join(deps.data, "briefs"), { recursive: true })
    mkdirSync(join(home, "kept"), { recursive: true })
    symlinkSync(join(deps.data, "briefs"), join(pad, "x9y8z7-worker"))
    symlinkSync(join(home, "kept"), join(pad, "m5n6b7-worker"))
    for (const path of [
      pad,
      join(deps.data, "roster.json"),
      join(deps.data, "briefs"),
      join(pad, "x9y8z7-worker"),
      join(pad, "m5n6b7-worker"),
    ]) {
      expect(await runRm([path], deps)).toBe(1)
      expect(existsSync(path)).toBe(true)
    }
    writeFileSync(join(deps.data, "roster.json"), "{")
    expect(await runRm([join(pad, "a4b5c6-reviewer")], deps)).toBe(1)
    expect(existsSync(join(pad, "a4b5c6-reviewer"))).toBe(true)
  },
)

// a data folder a merged PR retired, such as the runner host's old run folder, goes whole to the trash on any machine
test("runRm removes a retired data folder whole and --restore brings it back, and refuses an unlisted top-level folder and a retired name that is a symlink", async () => {
  const { deps, home } = machine()
  const ci = join(deps.data, "ci")
  mkdirSync(join(ci, ".claude", "worktrees"), { recursive: true })
  writeFileSync(join(ci, "suite.sh"), "x")
  expect(await runRm([ci], deps)).toBe(0)
  expect(existsSync(ci)).toBe(false)
  const moved = listTrash(join(deps.data, "trash")).find((entry) => entry.path === ci)!
  expect(await runRm(["--restore", moved.id], deps)).toBe(0)
  expect(readFileSync(join(ci, "suite.sh"), "utf8")).toBe("x")
  const ops = join(deps.data, "ops")
  mkdirSync(ops, { recursive: true })
  expect(await runRm([ops], deps)).toBe(1)
  expect(existsSync(ops)).toBe(true)
  expect(await runRm([join(ci, "suite.sh")], deps)).toBe(1)
  expect(existsSync(join(ci, "suite.sh"))).toBe(true)
  rmSync(ci, { recursive: true })
  mkdirSync(join(home, "kept"), { recursive: true })
  symlinkSync(join(home, "kept"), ci)
  expect(await runRm([ci], deps)).toBe(1)
  expect(lstatSync(ci).isSymbolicLink()).toBe(true)
  expect(existsSync(join(home, "kept"))).toBe(true)
})

test("runRm tells the dispatcher of a protected path, and not of a missing one", async () => {
  const { deps, home, told } = machine()
  expect(await runRm([home], deps)).toBe(1)
  expect(told).toEqual([`j6rjgy-worker: ${home} is protected`])
  expect(await runRm([join(home, "gone")], deps)).toBe(1)
  expect(told.length).toBe(1)
  expect(await runRm(["a", "b"], deps)).toBe(2)
})

// A carve-out is its own script's alone: playground rm names none, so an entry in each carve-out's folder stays protected and nothing moves.
test.each(Object.entries(CARVE_OUTS))(
  "runRm takes no carve-out: an entry in %s's folder stays protected",
  async (_, carve) => {
    const { deps, told } = machine()
    const entry = join(deps.data, carve.folder, "entry")
    mkdirSync(entry, { recursive: true })
    expect(await runRm([entry], deps)).toBe(1)
    expect(existsSync(entry)).toBe(true)
    expect(told).toEqual([`j6rjgy-worker: ${entry} is inside the protected ${deps.data}`])
  },
)

test("runRm --worktree checks the holders, moves the worktree and prunes it from git", async () => {
  const { deps, main, root } = machine()
  git(root, "init", "--bare", "-q", join(root, "remote.git"))
  git(main, "init", "-q", "-b", "canary")
  writeFileSync(join(main, "README.md"), "x")
  git(main, "add", ".")
  git(main, "commit", "-qm", "init")
  git(main, "remote", "add", "origin", join(root, "remote.git"))
  git(main, "push", "-q", "origin", "canary")
  const wt = join(main, ".claude", "worktrees", "pg-1")
  git(main, "worktree", "add", "-q", "-b", "PG-1-thing", wt)
  git(wt, "push", "-q", "origin", "PG-1-thing")
  const held = { command: "zsh", cwd: wt, pid: 7, sockets: [] }
  expect(await runRm(["--worktree", wt], { ...deps, procs: () => [held] })).toBe(1)
  expect(existsSync(wt)).toBe(true)
  const url = "https://github.com/o/r/pull/1"
  const merging = { name: "abc123-worker", pr: url, status: "working" }
  writeFileSync(join(deps.data, "roster.json"), JSON.stringify({ agents: [merging] }))
  expect(await runRm(["--worktree", wt], deps)).toBe(1)
  expect(await runRm(["--worktree", wt, "--pr", `${url}0`], deps)).toBe(1)
  expect(existsSync(wt)).toBe(true)
  expect(await runRm(["--worktree", wt, "--pr", url], deps)).toBe(0)
  expect(existsSync(wt)).toBe(false)
  expect(git(main, "worktree", "list")).not.toContain("pg-1")
})

// A main checkout whose origin/canary sits at its head, and its worktree on PG-1-thing, for the live-row hold's cases.
const canaryRepo = () => {
  const { deps, main, root } = machine()
  git(root, "init", "--bare", "-q", join(root, "remote.git"))
  git(main, "init", "-q", "-b", "canary")
  writeFileSync(join(main, "README.md"), "x")
  git(main, "add", ".")
  git(main, "commit", "-qm", "init")
  git(main, "remote", "add", "origin", join(root, "remote.git"))
  git(main, "push", "-q", "origin", "canary")
  const wt = join(main, ".claude", "worktrees", "pg-1")
  git(main, "worktree", "add", "-q", "-b", "PG-1-thing", wt)
  return { deps, main, wt }
}

// PG-2017: a live row holds a worktree no more when it sits clean, detached, at a commit origin/canary holds; each broken condition keeps the hold. The row holds by the folder's name, since a detached tree reads no branch, and each case runs under --discard, so only the row's hold refuses.
const detach = (wt: string) => git(wt, "checkout", "-q", "--detach", "origin/canary")
const withRow = (deps: RmDeps, name = "pg-1") =>
  writeFileSync(
    join(deps.data, "roster.json"),
    JSON.stringify({ agents: [{ name, status: "working" }] }),
  )
test.each([
  [
    "frees a clean detached checkout at a commit origin/canary holds",
    (wt: string) => detach(wt),
    0,
  ],
  [
    "refuses a dirty one",
    (wt: string) => {
      detach(wt)
      writeFileSync(join(wt, "README.md"), "dirty")
    },
    1,
  ],
  [
    "refuses one with an untracked file",
    (wt: string) => {
      detach(wt)
      writeFileSync(join(wt, "extra.txt"), "x")
    },
    1,
  ],
  ["refuses one on a branch", () => {}, 1],
  [
    "refuses a clean detached one at a commit origin/canary lacks",
    (wt: string) => {
      detach(wt)
      writeFileSync(join(wt, "README.md"), "past")
      git(wt, "add", ".")
      git(wt, "commit", "-qm", "past")
    },
    1,
  ],
])("runRm --worktree %s under a live row", async (_, arm, code) => {
  const { deps, main, wt } = canaryRepo()
  arm(wt)
  withRow(deps)
  expect(await runRm(["--worktree", wt, "--discard"], deps)).toBe(code)
  expect(existsSync(wt)).toBe(code !== 0)
  if (code === 0) expect(git(main, "worktree", "list")).not.toContain("pg-1")
})

// #1348: --discard needs no decision, and keeps the commits no remote holds in a bundle in the trash first
test("runRm --worktree refuses a worktree with uncommitted work, naming --discard, which passes with no decision, keeping its commit no remote holds in a bundle that brings it back", async () => {
  const { deps, main, root } = machine()
  git(root, "init", "--bare", "-q", join(root, "remote.git"))
  git(main, "init", "-q", "-b", "canary")
  writeFileSync(join(main, "README.md"), "x")
  git(main, "add", ".")
  git(main, "commit", "-qm", "init")
  git(main, "remote", "add", "origin", join(root, "remote.git"))
  git(main, "push", "-q", "origin", "canary")
  const wt = join(main, ".claude", "worktrees", "pg-1")
  git(main, "worktree", "add", "-q", "-b", "PG-1-thing", wt)
  writeFileSync(join(wt, "done.txt"), "x")
  git(wt, "add", ".")
  git(wt, "commit", "-qm", "work no remote holds")
  const head = git(wt, "rev-parse", "HEAD")
  writeFileSync(join(wt, "wip.txt"), "x")
  const said: string[] = []
  const [error, log] = [console.error, console.log]
  console.error = (line: string) => void said.push(line)
  console.log = (line: string) => void said.push(line)
  try {
    expect(await runRm(["--worktree", wt], deps)).toBe(1)
    expect(said).toEqual([
      `playground: ${wt} holds 1 uncommitted change (wip.txt): playground rm --worktree ${wt} --discard removes it anyway, its commits no remote holds kept first in a git bundle beside it in the trash`,
    ])
    expect(existsSync(wt)).toBe(true)
    said.length = 0
    expect(await runRm(["--worktree", wt, "--discard"], deps)).toBe(0)
  } finally {
    console.error = error
    console.log = log
  }
  expect(existsSync(wt)).toBe(false)
  const [entry] = listTrash(join(deps.data, "trash"))
  const bundle = entry!.bundle!
  expect(bundle).toBe(
    join(dirname(realpathSync(join(deps.data, "trash", entry!.id))), "pg-1.bundle"),
  )
  expect(said.at(-1)).toContain(
    `; its commits no remote holds are kept in ${bundle}, which git -C ${main} fetch ${bundle} HEAD brings back`,
  )
  expect(readFileSync(join(dirname(bundle), "pg-1.shas"), "utf8")).toBe(`${head} HEAD\n`)
  git(main, "worktree", "prune")
  git(main, "branch", "-D", "PG-1-thing")
  git(main, "fetch", "-q", bundle, "HEAD:refs/heads/PG-1-thing")
  expect(git(main, "rev-parse", "PG-1-thing")).toBe(head)
})

// A main checkout on canary with worktree pg-1 holding one uncommitted file.
const dirtyWorktree = (main: string) => {
  git(main, "init", "-q", "-b", "canary")
  writeFileSync(join(main, "README.md"), "x")
  git(main, "add", ".")
  git(main, "commit", "-qm", "init")
  const wt = join(main, ".claude", "worktrees", "pg-1")
  git(main, "worktree", "add", "-q", "-b", "PG-1-thing", wt)
  writeFileSync(join(wt, "wip.txt"), "x")
  return { wt }
}

// runRm's exit and what it printed to stderr.
const discardBy = async (wt: string, deps: RmDeps) => {
  const said: string[] = []
  const error = console.error
  console.error = (line: string) => void said.push(line)
  try {
    return { code: await runRm(["--worktree", wt, "--discard"], deps), said }
  } finally {
    console.error = error
  }
}

// A session's --discard with the worktree's PR state stubbed, and each (path, pr) it was asked for.
const statedSession = (deps: RmDeps, state: PrState | null) => {
  const asked: [string, string | undefined][] = []
  const session: RmDeps = {
    ...deps,
    prState: async (path, pr) => (
      asked.push([path, pr]),
      state === null ? null : { head: git(path, "rev-parse", "HEAD"), number: 1, state }
    ),
  }
  return { asked, session }
}

// PG-1165: a merged or closed PR's worktree goes to the trash with no Inbox delete decision
test("a session's --discard passes with no --decision on a worktree whose PR merged or closed", async () => {
  for (const state of ["MERGED", "CLOSED"] as const) {
    const { deps, main } = machine()
    const { wt } = dirtyWorktree(main)
    const { asked, session } = statedSession(deps, state)
    expect(await discardBy(wt, session)).toEqual({ code: 0, said: [] })
    expect(existsSync(wt)).toBe(false)
    expect(asked).toEqual([[wt, undefined]])
  }
  const { deps, main } = machine()
  const { wt } = dirtyWorktree(main)
  const { asked, session } = statedSession(deps, "MERGED")
  const url = "https://github.com/o/r/pull/1"
  expect(await runRm(["--worktree", wt, "--discard", "--pr", url], session)).toBe(0)
  expect(asked).toEqual([[wt, url]])
})

// #1348: an open or missing PR's worktree goes with no decision too, its work kept in the trash
test("a session's --discard on an OPEN PR's worktree, or one whose PR state reads as none (no PR, or GitHub unreadable), passes with no decision", async () => {
  for (const state of ["OPEN", null] as const) {
    const { deps, main } = machine()
    const { wt } = dirtyWorktree(main)
    const { asked, session } = statedSession(deps, state)
    expect(await discardBy(wt, session)).toEqual({ code: 0, said: [] })
    expect(asked).toEqual([[wt, undefined]])
    expect(existsSync(wt)).toBe(false)
  }
})

// runRm's exit and each line it printed, with the worktree's PR stubbed as #<number> in that state at <head> (its own HEAD unless given; none for null), and a live roster row given
const heldRun = async (
  deps: RmDeps,
  words: string[],
  state: PrState | null,
  row: Record<string, string>,
  number = 1,
  head = git(words[1]!, "rev-parse", "HEAD"),
) => {
  writeFileSync(join(deps.data, "roster.json"), JSON.stringify({ agents: [row] }))
  const prState = async () => (state === null ? null : { head, number, state })
  const out: string[] = []
  const [error, log] = [console.error, console.log]
  console.error = (line: string) => void out.push(line)
  console.log = (line: string) => void out.push(line)
  try {
    const session = { ...deps, prState }
    return { code: await runRm(words, session), out }
  } finally {
    console.error = error
    console.log = log
  }
}

// PG-1419: a working row that kept a finished PR's branch no longer holds that PR's worktree
test("a worktree whose PR merged or closed passes a working roster row naming its branch, and says which PR freed it", async () => {
  for (const state of ["MERGED", "CLOSED"] as const) {
    const { deps, main } = machine()
    const { wt } = dirtyWorktree(main)
    const row = { branch: "PG-1-thing", name: "abc123-worker", status: "working" }
    const words = ["--worktree", wt, "--discard"]
    const { code, out } = await heldRun(deps, words, state, row, 7)
    expect({ code, said: out[0] }).toEqual({
      code: 0,
      said: `playground: ${wt} is freed by #7, which reads ${state}, past abc123-worker's roster row (working)`,
    })
    expect(existsSync(wt)).toBe(false)
  }
})

// PG-2498: a row holding the worktree by its own merged PR's number alone is the freed check's, which names the PR that freed it, so the merged-head read asks gh nothing for it
test("a worktree freed by its own merged PR, held by a row naming that PR alone, says which PR freed it and asks gh for no merged head", async () => {
  const { deps, main } = machine()
  const { wt } = dirtyWorktree(main)
  const asked: string[] = []
  const head = git(wt, "rev-parse", "HEAD")
  const merged: RmDeps = { ...deps, mergedHead: (_, u) => (asked.push(u), head) }
  const row = { name: "abc123-worker", pr: "https://github.com/o/r/pull/7", status: "working" }
  const { code, out } = await heldRun(merged, ["--worktree", wt, "--discard"], "MERGED", row, 7)
  expect({ asked, code, said: out[0] }).toEqual({
    asked: [],
    code: 0,
    said: `playground: ${wt} is freed by #7, which reads MERGED, past abc123-worker's roster row (working)`,
  })
})

// PG-1419: the freed removal goes through the 7-day trash like any other, and --restore brings the worktree back, the work --discard let go with it
test("a freed worktree's removal is restorable: --restore brings it back on its branch, at its commit, listed, its discarded work back as untracked", async () => {
  const { deps, main } = machine()
  const { wt } = dirtyWorktree(main)
  const sha = git(wt, "rev-parse", "HEAD")
  const row = { branch: "PG-1-thing", name: "abc123-worker", status: "working" }
  const words = ["--worktree", wt, "--discard"]
  const { out } = await heldRun(deps, words, "MERGED", row, 7)
  const [batch] = readdirSync(join(deps.data, "trash"))
  const id = `${batch}/1`
  expect(out[1]).toContain(`playground rm --restore ${id} brings it back`)
  expect(await runRm(["--restore", id], deps)).toBe(0)
  expect(gitSees(main, wt)).toEqual({
    branch: "PG-1-thing",
    head: sha,
    listed: true,
    status: "?? wip.txt",
  })
})

// PG-1419: commits past the merged PR's head keep the row's hold, so --discard cannot take unmerged work, and the run names them
test("a worktree with a commit past its merged PR's head stays held by a working row naming its branch, its commit named", async () => {
  const { deps, main } = machine()
  const { wt } = dirtyWorktree(main)
  writeFileSync(join(wt, "more.txt"), "x")
  git(wt, "add", ".")
  git(wt, "commit", "-qm", "more")
  const past = git(wt, "rev-parse", "HEAD~1")
  const row = { branch: "PG-1-thing", name: "abc123-worker", status: "working" }
  const words = ["--worktree", wt, "--discard"]
  const { code, out } = await heldRun(deps, words, "MERGED", row, 7, past)
  expect({ code, said: out[0] }).toEqual({
    code: 1,
    said: `playground: ${wt} is held by abc123-worker, which the roster lists as working, and its commits past merged PR #7's head stay: ${git(wt, "rev-parse", "--short", "HEAD")}`,
  })
  expect(existsSync(wt)).toBe(true)
})

test("a working roster row naming the branch still holds a worktree whose PR is open or reads as none (no PR, or GitHub unreadable)", async () => {
  for (const state of ["OPEN", null] as const) {
    const { deps, main } = machine()
    const { wt } = dirtyWorktree(main)
    const row = { branch: "PG-1-thing", name: "abc123-worker", status: "working" }
    const words = ["--worktree", wt, "--discard"]
    expect(await heldRun(deps, words, state, row)).toEqual({
      code: 1,
      out: [
        `playground: ${wt} is held by abc123-worker, which the roster lists as working, by its branch PG-1-thing`,
      ],
    })
    expect(existsSync(wt)).toBe(true)
  }
})

test("a review clone at a merged PR's head stays held by a live row that names it by another PR, its next one, which is open", async () => {
  const { deps, main } = machine()
  dirtyWorktree(main)
  const clone = join(main, ".claude", "worktrees", "review-8")
  git(main, "worktree", "add", "-q", "--detach", clone)
  const row = { name: "abc123-reviewer", pr: "https://github.com/o/r/pull/8", status: "working" }
  const words = ["--worktree", clone, "--discard", "--pr", "https://github.com/o/r/pull/7"]
  expect(await heldRun(deps, words, "MERGED", row, 7)).toEqual({
    code: 1,
    out: [
      `playground: ${clone} is held by abc123-reviewer, which the roster lists as working, by its PR ${row.pr}`,
    ],
  })
  expect(existsSync(clone)).toBe(true)
})

test("a worktree's PR state counts only when exactly one PR answers, as a branch used twice finds two, that PR is the worktree's own by branch or head, and its head is HEAD or an ancestor of it", () => {
  const holds = (sha: string) => sha === "head" || sha === "older"
  const at = { branch: "PG-1-thing", head: "head" }
  const pr = (headRefOid: string, state: PrState, headRefName = "PG-1-thing") => ({
    headRefName,
    headRefOid,
    number: 1,
    state,
  })
  expect(prStateOf([pr("head", "MERGED")], at, holds)).toEqual({
    head: "head",
    number: 1,
    state: "MERGED",
  })
  expect(prStateOf([pr("older", "CLOSED")], at, holds)).toEqual({
    head: "older",
    number: 1,
    state: "CLOSED",
  })
  expect(prStateOf([pr("other", "MERGED")], at, holds)).toBeNull()
  expect(prStateOf([pr("head", "MERGED"), pr("older", "OPEN")], at, holds)).toBeNull()
  // #1962: gh's clean answer of no PR reads as none, apart from a read gh could not make
  expect(prStateOf([], at, holds)).toBe("none")
  expect(prStateOf(null, at, holds)).toBeNull()
  // a stacked child: its parent's PR is another branch's, whose head is only an ancestor of HEAD
  expect(prStateOf([pr("older", "MERGED", "PG-0-parent")], at, holds)).toBeNull()
  // a review clone on its own review-<n> branch, or detached, counts by the exact head alone
  expect(prStateOf([pr("head", "MERGED", "PG-0-parent")], at, holds)).toEqual({
    head: "head",
    number: 1,
    state: "MERGED",
  })
  const detached = { branch: null, head: "head" }
  expect(prStateOf([pr("head", "MERGED")], detached, holds)).toEqual({
    head: "head",
    number: 1,
    state: "MERGED",
  })
  expect(prStateOf([pr("older", "MERGED")], detached, holds)).toBeNull()
})

// PG-1066: a folder outside the worktrees folder takes plain playground rm, which no --discard gate guards
test("a session's --worktree --discard on a folder outside the worktrees folder is refused naming playground rm", async () => {
  const { deps, home } = machine()
  const outside = join(home, "scratch", "old-site")
  mkdirSync(outside, { recursive: true })
  writeFileSync(join(outside, "index.html"), "x")
  const worktrees = join(deps.main, ".claude", "worktrees")
  const said: string[] = []
  const error = console.error
  console.error = (line: string) => void said.push(line)
  try {
    expect(await runRm(["--worktree", outside, "--discard"], deps)).toBe(1)
  } finally {
    console.error = error
  }
  expect(said).toEqual([
    `playground: --worktree takes a folder in ${worktrees} or a git worktree in another repo's .claude/worktrees, not ${outside}: playground rm ${outside} moves a folder outside it to the trash, with no --worktree or --discard, up to 5,000 files or 2 GB; leave a bigger tree in place for your lead's cleanup`,
  ])
  expect(existsSync(outside)).toBe(true)
  expect(await runRm([outside], deps)).toBe(0)
  expect(existsSync(outside)).toBe(false)
})

// Another repo in HOME, on main with a remote whose origin/HEAD names main, and its worktree <repo>/.claude/worktrees/app-1 on APP-1-thing, holding one commit not pushed and an installed node_modules.
const otherRepo = (root: string, home: string) => {
  const repo = join(home, "code", "app")
  git(root, "init", "--bare", "-q", join(root, "app.git"))
  mkdirSync(repo, { recursive: true })
  git(repo, "init", "-q", "-b", "main")
  file(join(repo, ".gitignore"), "node_modules\n")
  git(repo, "add", ".")
  git(repo, "commit", "-qm", "init")
  git(repo, "remote", "add", "origin", join(root, "app.git"))
  git(repo, "push", "-q", "origin", "main")
  git(repo, "remote", "set-head", "origin", "main")
  const worktrees = join(repo, ".claude", "worktrees")
  const wt = join(worktrees, "app-1")
  git(repo, "worktree", "add", "-q", "-b", "APP-1-thing", wt)
  file(join(wt, "work.txt"))
  git(wt, "add", ".")
  git(wt, "commit", "-qm", "work")
  file(join(wt, "node_modules", "dep", "index.js"))
  return { repo, worktrees, wt }
}

// runRm's exit, and what it printed to stderr.
const rmSaid = async (words: string[], deps: RmDeps) => {
  const said: string[] = []
  const error = console.error
  console.error = (line: string) => void said.push(line)
  try {
    return { code: await runRm(words, deps), said }
  } finally {
    console.error = error
  }
}

// PG-1942: a finished worktree of another repo, in that repo's own .claude/worktrees, goes as one of this checkout's does
test("--worktree takes another repo's worktree once its PR merged or closed: git in its own repo forgets it, its node_modules stays out of the trash, and --restore brings it back there", async () => {
  for (const state of ["MERGED", "CLOSED"] as const) {
    const { deps, home, root } = machine()
    const { repo, wt } = otherRepo(root, home)
    const head = git(wt, "rev-parse", "HEAD")
    const asked: string[] = []
    const finished: RmDeps = {
      ...deps,
      merged: (sha, at) => (asked.push(`merged ${at}`), state === "MERGED" && sha === head),
      prState: async (path) => (asked.push(`pr ${path}`), { head, number: 7, state }),
    }
    expect(await rmSaid([wt], finished)).toEqual({
      code: 1,
      said: [`playground: ${wt} is a worktree: playground rm --worktree removes it`],
    })
    const words = state === "MERGED" ? ["--worktree", wt] : ["--worktree", wt, "--discard"]
    expect(await rmSaid(words, finished)).toEqual({ code: 0, said: [] })
    expect(existsSync(wt)).toBe(false)
    expect(asked.every((line) => line.endsWith(` ${wt}`))).toBe(true)
    expect(asked).toContain(`pr ${wt}`)
    expect(git(repo, "worktree", "list", "--porcelain")).not.toContain(wt)
    const [entry] = listTrash(join(deps.data, "trash"))
    expect(entry).toMatchObject({ path: wt, stripped: 1 })
    expect(existsSync(join(deps.data, "trash", entry!.id, "app-1", "work.txt"))).toBe(true)
    expect(existsSync(join(deps.data, "trash", entry!.id, "app-1", "node_modules"))).toBe(false)
    expect(await runRm(["--restore", entry!.id], finished)).toBe(0)
    expect(git(wt, "symbolic-ref", "--short", "HEAD")).toBe("APP-1-thing")
    expect(git(wt, "rev-parse", "HEAD")).toBe(head)
    expect(git(repo, "worktree", "list", "--porcelain")).toContain(`worktree ${wt}\n`)
  }
})

test("--worktree refuses another repo's worktree with unpushed commits and an open PR as it refuses one here, and --discard takes it with no decision, its commit kept in a bundle", async () => {
  const { deps: base, home, root } = machine()
  const { repo, wt } = otherRepo(root, home)
  const head = git(wt, "rev-parse", "HEAD")
  const deps: RmDeps = { ...base, prState: async () => ({ head, number: 7, state: "OPEN" }) }
  const discard = `playground rm --worktree ${wt} --discard removes it anyway, its commits no remote holds kept first in a git bundle beside it in the trash`
  expect(await rmSaid(["--worktree", wt], deps)).toEqual({
    code: 1,
    said: [
      `playground: ${wt}'s HEAD holds work not landed on origin/main or on any remote branch (fetch origin if it merged or was pushed since): ${discard}`,
    ],
  })
  expect(existsSync(wt)).toBe(true)
  expect(await rmSaid(["--worktree", wt, "--discard"], deps)).toEqual({ code: 0, said: [] })
  expect(existsSync(wt)).toBe(false)
  expect(git(repo, "worktree", "list", "--porcelain")).not.toContain(wt)
  const [entry] = listTrash(join(deps.data, "trash"))
  git(repo, "branch", "-D", "APP-1-thing")
  git(repo, "fetch", "-q", entry!.bundle!, "HEAD:refs/heads/APP-1-thing")
  expect(git(repo, "rev-parse", "APP-1-thing")).toBe(head)
})

// The folder playground rm archives another repo's worktree in, by its repo, its folder and its HEAD, and the commit each of its patches' From line names.
const archiveOf = (data: string, repo: string, wt: string) =>
  join(
    data,
    "scratchpad",
    "archive",
    basename(repo),
    `${basename(wt)}-${git(wt, "rev-parse", "HEAD").slice(0, 7)}`,
  )
const patchesIn = (dir: string) =>
  readdirSync(dir).map((f) => /^From ([0-9a-f]+) /.exec(readFileSync(join(dir, f), "utf8"))?.[1])
const unlanded = (wt: string) => git(wt, "rev-list", "HEAD", "--not", "--remotes").split("\n")
// rm's PR read of otherRepo's worktree as rmDeps reads it, through prStateOf, from what gh lists: [] for no PR, null for a list gh could not read
const readPrs =
  (prs: Parameters<typeof prStateOf>[0]): RmDeps["prState"] =>
  async () =>
    prStateOf(prs, { branch: "APP-1-thing", head: "h" }, () => false)

// #1962
test("--worktree archives another repo's worktree with no PR and commits no remote holds under the data folder's scratchpad/archive, then takes it with no decision", async () => {
  const { deps, home, root } = machine()
  const { repo, wt } = otherRepo(root, home)
  file(join(wt, "more.txt"))
  git(wt, "add", ".")
  git(wt, "commit", "-qm", "more")
  const shas = unlanded(wt)
  expect(shas).toHaveLength(2)
  const archive = archiveOf(deps.data, repo, wt)
  const session = { ...deps, prState: readPrs([]) }
  expect(await rmSaid(["--worktree", wt], session)).toEqual({ code: 0, said: [] })
  expect(existsSync(wt)).toBe(false)
  expect(patchesIn(archive).sort()).toEqual([...shas].sort())
  expect(git(repo, "worktree", "list", "--porcelain")).not.toContain(wt)
  expect(listTrash(join(deps.data, "trash"))).toMatchObject([{ path: wt }])
})

// #1962
test("--worktree keeps another repo's worktree with no PR whose archive holds patches other than its commits no remote holds, naming why, and writes over no archive already there", async () => {
  const { deps, home, root } = machine()
  const { repo, wt } = otherRepo(root, home)
  const archive = archiveOf(deps.data, repo, wt)
  mkdirSync(archive, { recursive: true })
  writeFileSync(
    join(archive, "0001-other.patch"),
    `From ${"0".repeat(40)} Mon Sep 17 00:00:00 2001\n`,
  )
  const discard = `playground rm --worktree ${wt} --discard removes it anyway, its commits no remote holds kept first in a git bundle beside it in the trash`
  expect(await rmSaid(["--worktree", wt], { ...deps, prState: readPrs([]) })).toEqual({
    code: 1,
    said: [
      `playground: ${wt}'s HEAD holds work not landed on origin/main or on any remote branch (fetch origin if it merged or was pushed since), and its archive at ${archive} holds 1 patch, 0 of its 1 commit no remote holds: ${discard}`,
    ],
  })
  expect(existsSync(wt)).toBe(true)
  expect(readdirSync(archive)).toEqual(["0001-other.patch"])
})

// #2139: a remote that cannot be read keeps another repo's no-PR worktree, with no patch written, since an archive past no tip covers its whole history; once it reads, only the commits no remote holds are archived
test("--worktree keeps another repo's worktree with no PR while its remote cannot be read, writing no archive, and archives only its commits no remote holds once it reads", async () => {
  const { deps, home, root } = machine()
  const { repo, wt } = otherRepo(root, home)
  const session = { ...deps, prState: readPrs([]) }
  const discard = `playground rm --worktree ${wt} --discard removes it anyway, its commits no remote holds kept first in a git bundle beside it in the trash`
  git(repo, "remote", "set-url", "origin", join(root, "gone.git"))
  expect(await rmSaid(["--worktree", wt], session)).toEqual({
    code: 1,
    said: [
      `playground: ${wt}'s HEAD holds work not landed on origin/main or on any remote branch (fetch origin if it merged or was pushed since), and its remote origin could not be read, so its work stays until it answers: ${discard}`,
    ],
  })
  expect(existsSync(wt)).toBe(true)
  expect(existsSync(join(deps.data, "scratchpad"))).toBe(false)
  git(repo, "remote", "set-url", "origin", join(root, "app.git"))
  const shas = unlanded(wt)
  expect(shas).toHaveLength(1)
  const archive = archiveOf(deps.data, repo, wt)
  expect(await rmSaid(["--worktree", wt], session)).toEqual({ code: 0, said: [] })
  expect(existsSync(wt)).toBe(false)
  expect(patchesIn(archive)).toEqual(shas)
})

// #2139's control: --discard with a remote that cannot be read still bundles every commit and removes the tree, writing no archive
test("--worktree --discard takes another repo's worktree with no PR while its remote cannot be read, its commits in a bundle and no archive written", async () => {
  const { deps, home, root } = machine()
  const { repo, wt } = otherRepo(root, home)
  const head = git(wt, "rev-parse", "HEAD")
  git(repo, "remote", "set-url", "origin", join(root, "gone.git"))
  expect(await rmSaid(["--worktree", wt, "--discard"], { ...deps, prState: readPrs([]) })).toEqual({
    code: 0,
    said: [],
  })
  expect(existsSync(wt)).toBe(false)
  expect(existsSync(join(deps.data, "scratchpad"))).toBe(false)
  const [entry] = listTrash(join(deps.data, "trash"))
  git(repo, "branch", "-D", "APP-1-thing")
  git(repo, "fetch", "-q", entry!.bundle!, "HEAD:refs/heads/APP-1-thing")
  expect(git(repo, "rev-parse", "APP-1-thing")).toBe(head)
})

// #1962: the archive route runs only on gh's clean answer of no PR; a read gh could not make, two PRs answering, or one that is not the worktree's own keep canary's refusal
test.each([
  ["a PR read gh could not make", null],
  [
    "two PRs answering",
    [
      { headRefName: "APP-1-thing", headRefOid: "a", number: 1, state: "OPEN" as const },
      { headRefName: "APP-1-thing", headRefOid: "b", number: 2, state: "CLOSED" as const },
    ],
  ],
  [
    "a PR whose head is not HEAD or an ancestor of it",
    [{ headRefName: "APP-1-thing", headRefOid: "f".repeat(40), number: 1, state: "OPEN" as const }],
  ],
])(
  "--worktree refuses another repo's worktree with commits no remote holds on %s, writing no archive",
  async (_, prs) => {
    const { deps, home, root } = machine()
    const { wt } = otherRepo(root, home)
    const discard = `playground rm --worktree ${wt} --discard removes it anyway, its commits no remote holds kept first in a git bundle beside it in the trash`
    expect(await rmSaid(["--worktree", wt], { ...deps, prState: readPrs(prs) })).toEqual({
      code: 1,
      said: [
        `playground: ${wt}'s HEAD holds work not landed on origin/main or on any remote branch (fetch origin if it merged or was pushed since): ${discard}`,
      ],
    })
    expect(existsSync(wt)).toBe(true)
    expect(existsSync(join(deps.data, "scratchpad"))).toBe(false)
  },
)

// #1962's controls: a live session's tree and one holding an untracked file, in another repo, and this checkout's own worktree, each with a commit no remote holds and no PR, are refused as before, with no archive written
test("--worktree refuses, with no PR and a commit no remote holds, a live session's tree and an untracked file's in another repo, and this checkout's own worktree, writing no archive", async () => {
  const { deps: base, home, main, root } = machine()
  const deps = { ...base, prState: readPrs([]) }
  const { repo, wt } = otherRepo(root, home)
  const held = { command: "zsh", cwd: wt, pid: 7, sockets: [] }
  expect(await rmSaid(["--worktree", wt], { ...deps, procs: () => [held] })).toEqual({
    code: 1,
    said: [`playground: ${wt} is held by pid 7 (zsh) working in ${wt}`],
  })
  file(join(wt, "wip.ts"))
  expect((await rmSaid(["--worktree", wt], deps)).said[0]).toStartWith(
    `playground: ${wt} holds 1 uncommitted change (wip.ts): `,
  )
  expect(existsSync(wt)).toBe(true)
  git(main, "init", "-q", "-b", "canary")
  file(join(main, "README.md"))
  git(main, "add", ".")
  git(main, "commit", "-qm", "init")
  const own = join(main, ".claude", "worktrees", "pg-1")
  git(main, "worktree", "add", "-q", "-b", "PG-1-thing", own)
  file(join(own, "work.txt"))
  git(own, "add", ".")
  git(own, "commit", "-qm", "work")
  expect((await rmSaid(["--worktree", own], deps)).said[0]).toStartWith(
    `playground: ${own}'s HEAD holds work not landed on origin/canary or on any remote branch (fetch origin if it merged or was pushed since): `,
  )
  expect(existsSync(own)).toBe(true)
  expect(existsSync(join(deps.data, "scratchpad"))).toBe(false)
  expect(repo).not.toBe(main)
})

// runRm's exit, and what it printed to stdout and to stderr.
const rmTold = async (words: string[], deps: RmDeps) => {
  const err: string[] = []
  const out: string[] = []
  const { error, log } = console
  console.error = (line: string) => void err.push(line)
  console.log = (line: string) => void out.push(line)
  try {
    return { code: await runRm(words, deps), err, out }
  } finally {
    console.error = error
    console.log = log
  }
}

// #2122: another repo's worktree is measured against its own default branch, and goes once a remote branch holds every commit HEAD holds, where this checkout's measure origin/canary alone
const openPr =
  (wt: string): RmDeps["prState"] =>
  async () => ({ head: git(wt, "rev-parse", "HEAD"), number: 7, state: "OPEN" })
// otherRepo's work squash-merged into its main and pushed, so the worktree's commit is on no remote while its files read the same on origin/main
const landOnMain = (repo: string) => {
  file(join(repo, "work.txt"))
  git(repo, "add", "work.txt")
  git(repo, "commit", "-qm", "work (#7)")
  git(repo, "push", "-q", "origin", "main")
}
// the lines of rm's own, not its move line
const notes = (out: string[]) => out.filter((line) => line.startsWith("playground: "))

test.each([
  [
    "whose HEAD sits on origin/main",
    (_repo: string, wt: string) => git(wt, "reset", "-q", "--hard", "origin/main"),
  ],
  ["whose commit's work landed on origin/main by a squash", (repo: string) => landOnMain(repo)],
])(
  "--worktree takes a clean worktree of another repo with no canary %s, with an open PR",
  async (_, setup) => {
    const { deps, home, root } = machine()
    const { repo, wt } = otherRepo(root, home)
    setup(repo, wt)
    const told = await rmTold(["--worktree", wt], { ...deps, prState: openPr(wt) })
    expect({ ...told, out: notes(told.out) }).toEqual({ code: 0, err: [], out: [] })
    expect(existsSync(wt)).toBe(false)
    expect(git(repo, "worktree", "list", "--porcelain")).not.toContain(wt)
  },
)

test("--worktree reads another repo's default branch from gh when origin/HEAD names none, and names the unread default branch when gh cannot either", async () => {
  const { deps, home, root } = machine()
  const { repo, wt } = otherRepo(root, home)
  git(repo, "remote", "set-head", "origin", "-d")
  landOnMain(repo)
  const asked: string[] = []
  const unread: RmDeps = {
    ...deps,
    defaultBranch: (at) => (asked.push(at), null),
    prState: openPr(wt),
  }
  const discard = `playground rm --worktree ${wt} --discard removes it anyway, its commits no remote holds kept first in a git bundle beside it in the trash`
  expect(await rmTold(["--worktree", wt], unread)).toEqual({
    code: 1,
    err: [
      `playground: ${wt}'s HEAD holds work not landed on its repo's default branch, which neither origin/HEAD nor gh names, or on any remote branch (fetch origin if it merged or was pushed since): ${discard}`,
    ],
    out: [],
  })
  expect(asked).toEqual([wt])
  const read: RmDeps = { ...deps, defaultBranch: () => "main", prState: openPr(wt) }
  const told = await rmTold(["--worktree", wt], read)
  expect({ ...told, out: notes(told.out) }).toEqual({ code: 0, err: [], out: [] })
  expect(existsSync(wt)).toBe(false)
})

test.each([
  ["an open PR", openPr],
  ["no PR", () => readPrs([])],
])(
  "--worktree takes another repo's worktree whose commits are all on a remote branch, with %s, and names that branch",
  async (_, pr) => {
    const { deps, home, root } = machine()
    const { repo, wt } = otherRepo(root, home)
    git(wt, "push", "-q", "origin", "APP-1-thing")
    const told = await rmTold(["--worktree", wt], { ...deps, prState: pr(wt) })
    expect({ ...told, out: notes(told.out) }).toEqual({
      code: 0,
      err: [],
      out: [
        `playground: ${wt}'s commits are all on origin/APP-1-thing, which the remote still holds, so no work is lost`,
      ],
    })
    expect(existsSync(wt)).toBe(false)
    expect(git(repo, "worktree", "list", "--porcelain")).not.toContain(wt)
    expect(existsSync(join(deps.data, "scratchpad"))).toBe(false)
  },
)

// a remote-tracking ref is the remote's branch as last fetched, so each is read again from the remote itself: a branch deleted or moved there since, a remote that cannot be read, and a commit past the pushed branch keep the refusal
test.each([
  [
    "a branch the remote has deleted since",
    (root: string) => git(root, "--git-dir", join(root, "app.git"), "branch", "-D", "APP-1-thing"),
  ],
  [
    "a branch the remote has moved off HEAD since",
    (root: string) =>
      git(root, "--git-dir", join(root, "app.git"), "update-ref", "refs/heads/APP-1-thing", "main"),
  ],
  [
    "a remote that cannot be read",
    (root: string, repo: string) =>
      git(repo, "remote", "set-url", "origin", join(root, "gone.git")),
  ],
  [
    "a commit past the pushed branch",
    (_root: string, _repo: string, wt: string) => {
      file(join(wt, "more.txt"))
      git(wt, "add", ".")
      git(wt, "commit", "-qm", "more")
    },
  ],
])(
  "--worktree refuses another repo's worktree whose remote-tracking branch holds its commits on %s, with an open PR",
  async (_, after) => {
    const { deps, home, root } = machine()
    const { repo, wt } = otherRepo(root, home)
    git(wt, "push", "-q", "origin", "APP-1-thing")
    after(root, repo, wt)
    expect(git(wt, "rev-parse", "--verify", "-q", "refs/remotes/origin/APP-1-thing")).not.toBe("")
    const discard = `playground rm --worktree ${wt} --discard removes it anyway, its commits no remote holds kept first in a git bundle beside it in the trash`
    expect(await rmTold(["--worktree", wt], { ...deps, prState: openPr(wt) })).toEqual({
      code: 1,
      err: [
        `playground: ${wt}'s HEAD holds work not landed on origin/main or on any remote branch (fetch origin if it merged or was pushed since): ${discard}`,
      ],
      out: [],
    })
    expect(existsSync(wt)).toBe(true)
  },
)

// #2344: this checkout's own worktree, its commit pushed as PG-1-thing to a bare origin and not on canary, as a stood-down PR's tree sits
const ownPushed = () => {
  const m = machine()
  git(m.root, "init", "--bare", "-q", join(m.root, "remote.git"))
  git(m.main, "init", "-q", "-b", "canary")
  file(join(m.main, "README.md"))
  git(m.main, "add", ".")
  git(m.main, "commit", "-qm", "init")
  git(m.main, "remote", "add", "origin", join(m.root, "remote.git"))
  git(m.main, "push", "-q", "origin", "canary")
  const own = join(m.main, ".claude", "worktrees", "pg-1")
  git(m.main, "worktree", "add", "-q", "-b", "PG-1-thing", own)
  file(join(own, "work.txt"))
  git(own, "add", ".")
  git(own, "commit", "-qm", "work")
  git(own, "push", "-q", "origin", "PG-1-thing")
  const discard = `playground rm --worktree ${own} --discard removes it anyway, its commits no remote holds kept first in a git bundle beside it in the trash`
  return { ...m, discard, own }
}

// #2498: #2484's review clone stayed "held by gkbbch-worker" after #2484 merged, since the worker's row still named it as its pr; a row's hold by a PR that reads merged no longer counts, as SESSIONS.md's End says, while one on an open PR still keeps the clone
test("--worktree takes a review clone a live row holds only by a PR that has merged, and keeps it while that PR is open", async () => {
  const { deps, main, own } = ownPushed()
  const clone = join(main, ".claude", "worktrees", "review-2484")
  git(main, "worktree", "add", "-q", "--detach", clone, git(own, "rev-parse", "HEAD"))
  writeFileSync(
    join(deps.data, "roster.json"),
    JSON.stringify({
      agents: [
        {
          branch: "PG-2475-other",
          name: "gkbbch-worker",
          pr: "https://github.com/o/r/pull/2484",
          status: "working",
        },
      ],
    }),
  )
  const held = {
    code: 1,
    err: [
      `playground: ${clone} is held by gkbbch-worker, which the roster lists as working, by its PR https://github.com/o/r/pull/2484`,
    ],
    out: [],
  }
  const asked: string[] = []
  const open: RmDeps = { ...deps, mergedHead: (_, u) => (asked.push(u), null) }
  expect(await rmTold(["--worktree", clone], open)).toEqual(held)
  expect(asked).toEqual(["https://github.com/o/r/pull/2484"])
  const absent: RmDeps = { ...deps, mergedHead: () => "0".repeat(40) }
  expect(await rmTold(["--worktree", clone], absent)).toEqual(held)
  const head = git(clone, "rev-parse", "HEAD")
  const merged: RmDeps = {
    ...deps,
    mergedHead: (_, u) => (u === "https://github.com/o/r/pull/2484" ? head : null),
  }
  const told = await rmTold(["--worktree", clone], merged)
  expect(told.err).toEqual([])
  expect(told.code).toBe(0)
  expect(existsSync(clone)).toBe(false)
})

// PG-2498: a merged PR's number still holds while HEAD has a commit past that PR's head, so --discard cannot take it, and a row naming the PR alongside its branch never asks gh
test("--worktree --discard keeps a clone with a commit past a merged PR's head, which the row holds by that PR alone", async () => {
  const { deps, main, own } = ownPushed()
  const clone = join(main, ".claude", "worktrees", "review-7")
  const merged = git(own, "rev-parse", "HEAD")
  git(main, "worktree", "add", "-q", "-b", "PG-7-review", clone, merged)
  writeFileSync(join(clone, "past.txt"), "past\n")
  git(clone, "add", "past.txt")
  git(clone, "commit", "-qm", "past the merged head")
  const row = { name: "abc123-worker", pr: "https://github.com/o/r/pull/7", status: "working" }
  writeFileSync(
    join(deps.data, "roster.json"),
    JSON.stringify({ agents: [{ ...row, branch: "PG-9-other" }] }),
  )
  const asked: string[] = []
  const past: RmDeps = { ...deps, mergedHead: (_, u) => (asked.push(u), merged) }
  expect(await rmTold(["--worktree", clone, "--discard"], past)).toEqual({
    code: 1,
    err: [
      `playground: ${clone} is held by abc123-worker, which the roster lists as working, by its PR ${row.pr}`,
    ],
    out: [],
  })
  expect(asked).toEqual(["https://github.com/o/r/pull/7"])
  expect(existsSync(join(clone, "past.txt"))).toBe(true)
  writeFileSync(
    join(deps.data, "roster.json"),
    JSON.stringify({ agents: [{ ...row, branch: "PG-7-review" }] }),
  )
  asked.length = 0
  expect((await rmTold(["--worktree", clone, "--discard"], past)).code).toBe(1)
  expect(asked).toEqual([])
})

test.each([
  ["an open PR", openPr],
  ["no PR", () => readPrs([])],
])(
  "--worktree takes this checkout's own worktree whose commits are all on an origin branch other than canary, with %s, and names that branch",
  async (_, pr) => {
    const { deps, main, own } = ownPushed()
    const told = await rmTold(["--worktree", own], { ...deps, prState: pr(own) })
    expect({ ...told, out: notes(told.out) }).toEqual({
      code: 0,
      err: [],
      out: [
        `playground: ${own}'s commits are all on origin/PG-1-thing, which the remote still holds, so no work is lost`,
      ],
    })
    expect(existsSync(own)).toBe(false)
    expect(git(main, "worktree", "list", "--porcelain")).not.toContain(own)
    expect(existsSync(join(deps.data, "scratchpad"))).toBe(false)
  },
)

test.each([
  [
    "its branch deleted on origin since, its remote-tracking ref still here",
    (root: string) =>
      git(root, "--git-dir", join(root, "remote.git"), "update-ref", "-d", "refs/heads/PG-1-thing"),
  ],
  [
    "a commit past the pushed branch",
    (_root: string, own: string) => {
      file(join(own, "more.txt"))
      git(own, "add", ".")
      git(own, "commit", "-qm", "more")
    },
  ],
])(
  "--worktree refuses this checkout's own worktree whose HEAD no origin branch holds: %s",
  async (_, after) => {
    const { deps, discard, own, root } = ownPushed()
    after(root, own)
    expect(git(own, "rev-parse", "--verify", "-q", "refs/remotes/origin/PG-1-thing")).not.toBe("")
    expect(await rmTold(["--worktree", own], { ...deps, prState: openPr(own) })).toEqual({
      code: 1,
      err: [
        `playground: ${own}'s HEAD holds work not landed on origin/canary or on any remote branch (fetch origin if it merged or was pushed since): ${discard}`,
      ],
      out: [],
    })
    expect(existsSync(own)).toBe(true)
  },
)

// #2344: the live Dashboard's checkout sits clean at origin/main's head, which an origin branch holds, so only its branch keeps it, with the Dashboard stopped (no process, no roster row) too
test("--worktree refuses the worktree on the live.branch branch, with the Dashboard stopped and under --discard, and refuses every worktree while the setting cannot be read, auto-end's removePath included", async () => {
  const { deps, main, root } = ownPushed()
  const desk = join(main, ".claude", "worktrees", "desk")
  git(main, "worktree", "add", "-q", "-b", "live/dashboard", desk, "canary")
  git(desk, "push", "-q", "origin", "live/dashboard")
  const refusal = `playground: ${desk} is the live Dashboard's checkout (branch live/dashboard); it moves only by .agents/dashboard/live.md's roll`
  for (const words of [
    ["--worktree", desk],
    ["--worktree", desk, "--discard"],
  ])
    expect(await rmTold(words, { ...deps, prState: async () => "none" })).toEqual({
      code: 1,
      err: [refusal],
      out: [],
    })
  expect(existsSync(desk)).toBe(true)
  const broken: RmDeps = {
    ...deps,
    liveBranch: () => {
      throw new Error("policy.json does not parse")
    },
  }
  expect(await rmTold(["--worktree", join(main, ".claude", "worktrees", "pg-1")], broken)).toEqual({
    code: 1,
    err: [
      "playground: the live.branch setting cannot be read (policy.json does not parse), so no worktree is removed",
    ],
    out: [],
  })
  const pg1 = join(main, ".claude", "worktrees", "pg-1")
  expect(
    await removePath(
      { discard: true, path: pg1, reason: "ended", worktree: true },
      "abc123-worker",
      broken,
      () => {},
    ),
  ).toEqual({
    line: "the live.branch setting cannot be read (policy.json does not parse), so no worktree is removed",
    ok: false,
  })
  expect(existsSync(pg1)).toBe(true)
  expect(root).not.toBe(main)
})

// #2344: a worker on two open PRs names the second only in prs, and its tree is named by its issue, not that PR's number, so the row holds it by the worktree's own PR as GitHub names it by its branch; the second PR's reviewer holds it the same way
test.each([
  [
    "a worker whose prs lists it beside its first PR",
    {
      branch: "PG-2307-other",
      name: "abc123-worker",
      pr: "https://github.com/o/r/pull/2408",
      prs: ["https://github.com/o/r/pull/2408", "https://github.com/o/r/pull/2435"],
      status: "working",
    },
  ],
  [
    "that PR's reviewer",
    { name: "def456-reviewer", pr: "https://github.com/o/r/pull/2435", status: "working" },
  ],
])(
  "--worktree refuses this checkout's own worktree an origin branch holds while its own open PR is on a live row: %s",
  async (_, agent) => {
    const { deps, own } = ownPushed()
    writeFileSync(join(deps.data, "roster.json"), JSON.stringify({ agents: [agent] }))
    const second: RmDeps["prState"] = async () => ({
      head: git(own, "rev-parse", "HEAD"),
      number: 2435,
      state: "OPEN",
    })
    expect(await rmTold(["--worktree", own], { ...deps, prState: second })).toEqual({
      code: 1,
      err: [
        `playground: ${own} is held by ${agent.name}, which the roster lists as working, by its PR https://github.com/o/r/pull/2435`,
      ],
      out: [],
    })
    expect(existsSync(own)).toBe(true)
    const told = await rmTold(["--worktree", own], { ...deps, prState: async () => "none" })
    expect(told.code).toBe(0)
    expect(existsSync(own)).toBe(false)
  },
)

test("--worktree still refuses this checkout's own worktree an origin branch holds while a process works in it", async () => {
  const { deps, own } = ownPushed()
  const held = { command: "bun run dev", cwd: own, pid: 9, sockets: [] }
  expect(
    await rmTold(["--worktree", own], { ...deps, procs: () => [held], prState: openPr(own) }),
  ).toEqual({
    code: 1,
    err: [`playground: ${own} is held by pid 9 (bun run dev) working in ${own}`],
    out: [],
  })
  expect(existsSync(own)).toBe(true)
})

test("--worktree still refuses this checkout's own worktree an origin branch holds while it has uncommitted work, or while a live roster row names its branch", async () => {
  const { deps, discard, own } = ownPushed()
  file(join(own, "wip.ts"))
  expect(await rmTold(["--worktree", own], { ...deps, prState: openPr(own) })).toEqual({
    code: 1,
    err: [`playground: ${own} holds 1 uncommitted change (wip.ts): ${discard}`],
    out: [],
  })
  git(own, "add", ".")
  git(own, "commit", "-qm", "wip")
  git(own, "push", "-q", "origin", "PG-1-thing")
  writeFileSync(
    join(deps.data, "roster.json"),
    JSON.stringify({
      agents: [{ branch: "PG-1-thing", name: "abc123-worker", status: "working" }],
    }),
  )
  expect(await rmTold(["--worktree", own], { ...deps, prState: async () => null })).toEqual({
    code: 1,
    err: [
      `playground: ${own} is held by abc123-worker, which the roster lists as working, by its branch PG-1-thing`,
    ],
    out: [],
  })
  expect(existsSync(own)).toBe(true)
})

// #2132: the live-row lift measures another repo's clean detached tree against that repo's own default branch, as the landed check does; each case runs under --discard, so only the row's hold refuses
test.each([
  ["frees one at a commit origin/main holds", "origin/main", 0],
  ["keeps one at a commit origin/main lacks", "APP-1-thing", 1],
])("runRm --worktree, under a live row, %s in another repo with no canary", async (_, at, code) => {
  const { deps, home, root } = machine()
  const { repo, wt } = otherRepo(root, home)
  git(wt, "checkout", "-q", "--detach", at)
  withRow(deps, "app-1")
  expect(await runRm(["--worktree", wt, "--discard"], deps)).toBe(code)
  expect(existsSync(wt)).toBe(code !== 0)
  if (code === 0) expect(git(repo, "worktree", "list")).not.toContain("app-1")
})

test("--worktree refuses, in another repo, a folder in its .claude/worktrees git does not list as its worktree, the repo's own checkout, and its worktree outside .claude/worktrees", async () => {
  const { deps, home, root } = machine()
  const { repo, worktrees, wt } = otherRepo(root, home)
  const plain = join(worktrees, "plain")
  file(join(plain, "index.html"))
  const clone = join(worktrees, "clone")
  mkdirSync(clone)
  git(clone, "init", "-q", "-b", "main")
  const forged = join(worktrees, "forged")
  mkdirSync(forged)
  writeFileSync(join(forged, ".git"), readFileSync(join(wt, ".git")))
  const third = join(home, "code", "third")
  mkdirSync(third, { recursive: true })
  git(third, "init", "-q", "-b", "main")
  file(join(third, "README.md"))
  git(third, "add", ".")
  git(third, "commit", "-qm", "init")
  const stranger = join(worktrees, "stranger")
  git(third, "worktree", "add", "-q", "-b", "other", stranger)
  const outside = join(home, "code", "app-wt")
  git(repo, "worktree", "add", "-q", "-b", "APP-2-thing", outside)
  const session = {
    ...deps,
    merged: () => true,
    prState: async () => ({ head: "x", number: 7, state: "MERGED" as const }),
  }
  const ours = join(deps.main, ".claude", "worktrees")
  for (const path of [plain, clone, forged, stranger, repo, outside])
    for (const words of [
      ["--worktree", path],
      ["--worktree", path, "--discard"],
    ]) {
      expect(await rmSaid(words, session)).toEqual({
        code: 1,
        said: [
          `playground: --worktree takes a folder in ${ours} or a git worktree in another repo's .claude/worktrees, not ${path}: playground rm ${path} moves a folder outside it to the trash, with no --worktree or --discard, up to 5,000 files or 2 GB; leave a bigger tree in place for your lead's cleanup`,
        ],
      })
      expect(existsSync(path)).toBe(true)
    }
  expect(git(repo, "worktree", "list", "--porcelain")).toContain(`worktree ${outside}\n`)
})

// run-slot's clone lane copies <source>/node_modules from its caller's folder, so only its holder record names the source (PG-699)
test("runRm --worktree refuses a worktree a running clone reads from, naming the clone, and moves it once the record is gone", async () => {
  const { deps, main, root } = machine()
  git(root, "init", "--bare", "-q", join(root, "remote.git"))
  git(main, "init", "-q", "-b", "canary")
  writeFileSync(join(main, "README.md"), "x")
  git(main, "add", ".")
  git(main, "commit", "-qm", "init")
  git(main, "remote", "add", "origin", join(root, "remote.git"))
  git(main, "push", "-q", "origin", "canary")
  const wt = join(main, ".claude", "worktrees", "pg-1")
  git(main, "worktree", "add", "-q", "-b", "PG-1-thing", wt)
  git(wt, "push", "-q", "origin", "PG-1-thing")
  const into = join(main, ".claude", "worktrees", "pg-2")
  const reading = { destination: into, pid: 4242, source: wt, who: "k3m9px-worker" }
  const said: string[] = []
  const error = console.error
  console.error = (line: string) => void said.push(line)
  try {
    expect(await runRm(["--worktree", wt], { ...deps, clones: () => [reading] })).toBe(1)
  } finally {
    console.error = error
  }
  expect(said).toEqual([
    `playground: ${wt} is held by k3m9px-worker's node_modules clone (pid 4242) from ${wt} into ${into}`,
  ])
  expect(existsSync(wt)).toBe(true)
  expect(await runRm(["--worktree", wt], deps)).toBe(0)
  expect(existsSync(wt)).toBe(false)
})

// A main checkout with a remote and a worktree on PG-1-thing holding one commit of its own, which the deps call merged, so rm --worktree moves it, after a step of the caller's own and with its extra words; and the trash id of the move.
const trashedWorktree = async (
  before = (_wt: string, _main: string) => {},
  words: string[] = [],
) => {
  const { deps, main, root } = machine()
  git(root, "init", "--bare", "-q", join(root, "remote.git"))
  git(main, "init", "-q", "-b", "canary")
  writeFileSync(join(main, "README.md"), "x")
  git(main, "add", ".")
  git(main, "commit", "-qm", "init")
  git(main, "remote", "add", "origin", join(root, "remote.git"))
  git(main, "push", "-q", "origin", "canary")
  const wt = join(main, ".claude", "worktrees", "pg-1")
  git(main, "worktree", "add", "-q", "-b", "PG-1-thing", wt)
  writeFileSync(join(wt, "work.txt"), "work")
  git(wt, "add", ".")
  git(wt, "commit", "-qm", "work")
  const sha = git(wt, "rev-parse", "HEAD")
  const merged = { ...deps, merged: () => true }
  before(wt, main)
  expect(await runRm(["--worktree", wt, ...words], merged)).toBe(0)
  expect(existsSync(wt)).toBe(false)
  const [batch] = readdirSync(join(deps.data, "trash"))
  return { deps: merged, id: `${batch}/1`, main, sha, wt }
}

// What git reads in a restored worktree: its status, its branch, its HEAD, and whether the main checkout lists it.
const gitSees = (main: string, wt: string) => ({
  branch: git(wt, "symbolic-ref", "--short", "HEAD"),
  head: git(wt, "log", "-1", "--format=%H"),
  listed: git(main, "worktree", "list", "--porcelain").includes(`worktree ${wt}\n`),
  status: git(wt, "status", "--porcelain"),
})

test("runRm --restore brings a worktree back as git reads it: on its branch, at the commit it held, listed", async () => {
  const { deps, id, main, sha, wt } = await trashedWorktree()
  expect(await runRm(["--restore", id], deps)).toBe(0)
  expect(gitSees(main, wt)).toEqual({ branch: "PG-1-thing", head: sha, listed: true, status: "" })
})

test("runRm --restore recreates the worktree's branch at the commit it held when the branch has gone", async () => {
  const { deps, id, main, sha, wt } = await trashedWorktree()
  git(main, "branch", "-D", "PG-1-thing")
  expect(await runRm(["--restore", id], deps)).toBe(0)
  expect(gitSees(main, wt)).toEqual({ branch: "PG-1-thing", head: sha, listed: true, status: "" })
  expect(git(main, "rev-parse", "PG-1-thing")).toBe(sha)
})

test("runRm --restore refuses a worktree whose branch and commit have both gone, naming the commit, and moves nothing", async () => {
  const { deps, id, main, sha, wt } = await trashedWorktree()
  git(main, "branch", "-D", "PG-1-thing")
  git(main, "reflog", "expire", "--expire=now", "--all")
  git(main, "gc", "-q", "--prune=now")
  const said: string[] = []
  const error = console.error
  console.error = (line: string) => void said.push(line)
  try {
    expect(await runRm(["--restore", id], deps)).toBe(1)
  } finally {
    console.error = error
  }
  expect(said).toHaveLength(1)
  expect(said[0]).toContain(sha)
  expect(said[0]).toContain(`git -C ${main} branch PG-1-thing ${sha}`)
  expect(existsSync(wt)).toBe(false)
  expect(readdirSync(join(deps.data, "trash", id))).toEqual(["pg-1"])
})

test("runRm --restore leaves a worktree's git record as it is when it is still there, so a staged change stays staged", async () => {
  let saved = ""
  const { deps, id, main, wt } = await trashedWorktree(
    (wt, main) => {
      writeFileSync(join(wt, "staged.txt"), "s")
      git(wt, "add", "staged.txt")
      saved = join(main, "..", "pg-1-record")
      cpSync(join(main, ".git", "worktrees", "pg-1"), saved, { recursive: true })
    },
    ["--discard"],
  )
  cpSync(saved, join(main, ".git", "worktrees", "pg-1"), { recursive: true })
  expect(await runRm(["--restore", id], deps)).toBe(0)
  expect(git(wt, "diff", "--cached", "--name-only")).toBe("staged.txt")
})

test("runRm --restore refuses a worktree whose branch now points at another commit, naming both, and moves nothing", async () => {
  const { deps, id, main, sha, wt } = await trashedWorktree()
  git(main, "branch", "-f", "PG-1-thing", "canary")
  const moved = git(main, "rev-parse", "canary")
  const said: string[] = []
  const error = console.error
  console.error = (line: string) => void said.push(line)
  try {
    expect(await runRm(["--restore", id], deps)).toBe(1)
  } finally {
    console.error = error
  }
  expect(said).toHaveLength(1)
  expect(said[0]).toContain(sha)
  expect(said[0]).toContain(moved)
  expect(said[0]).not.toContain("branch -f")
  expect(existsSync(wt)).toBe(false)
  expect(git(main, "rev-parse", "PG-1-thing")).toBe(moved)
})

test("runRm --restore brings a detached worktree back detached, at the commit it held", async () => {
  const { deps, id, main, sha, wt } = await trashedWorktree((wt) =>
    git(wt, "checkout", "-q", "--detach"),
  )
  expect(await runRm(["--restore", id], deps)).toBe(0)
  expect(readFileSync(join(main, ".git", "worktrees", "pg-1", "HEAD"), "utf8")).toBe(`${sha}\n`)
  expect(git(wt, "rev-parse", "HEAD")).toBe(sha)
  expect(git(wt, "status", "--porcelain")).toBe("")
  expect(git(main, "worktree", "list", "--porcelain")).toContain(`worktree ${wt}\n`)
})

test("runRm --restore refuses a detached worktree whose commit has gone, naming the commit and no branch", async () => {
  const { deps, id, main, sha, wt } = await trashedWorktree((wt) =>
    git(wt, "checkout", "-q", "--detach"),
  )
  git(main, "branch", "-D", "PG-1-thing")
  git(main, "reflog", "expire", "--expire=now", "--all")
  git(main, "gc", "-q", "--prune=now")
  const said: string[] = []
  const error = console.error
  console.error = (line: string) => void said.push(line)
  try {
    expect(await runRm(["--restore", id], deps)).toBe(1)
  } finally {
    console.error = error
  }
  expect(said).toHaveLength(1)
  expect(said[0]).toContain(sha)
  expect(said[0]).not.toContain("git -C")
  expect(existsSync(wt)).toBe(false)
})

test("runRm --restore exits 1 naming the step when git cannot recreate the branch after the move", async () => {
  const { deps, id, main, wt } = await trashedWorktree()
  git(main, "branch", "-D", "PG-1-thing")
  writeFileSync(join(main, ".git", "refs", "heads", "PG-1-thing.lock"), "")
  const said: string[] = []
  const error = console.error
  console.error = (line: string) => void said.push(line)
  try {
    expect(await runRm(["--restore", id], deps)).toBe(1)
  } finally {
    console.error = error
  }
  expect(said).toHaveLength(1)
  expect(said[0]).toStartWith(
    `playground: restored ${wt}, but git cannot read it yet: git branch PG-1-thing `,
  )
  expect(existsSync(wt)).toBe(true)
})

test("clonesOf reads run-slot's clone holder line while its pid lives, and a line with no source as none", () => {
  const line = "k3m9px-worker 4242 2026-11-03T05:21:53Z\t/a/src\t/a/dst\n"
  expect(clonesOf(line, () => true)).toEqual([
    { destination: "/a/dst", pid: 4242, source: "/a/src", who: "k3m9px-worker" },
  ])
  expect(clonesOf(line, () => false)).toEqual([])
  expect(clonesOf("k3m9px-worker 4242 2026-11-03T05:21:53Z\n", () => true)).toEqual([])
  expect(clonesOf("", () => true)).toEqual([])
})

test("rmDeps' notify queues a safe-delete line for the dispatcher through notify.sh", () => {
  const { root } = machine()
  const data = join(root, "data")
  const before = process.env.PLAYGROUND_DATA_DIR
  process.env.PLAYGROUND_DATA_DIR = data
  try {
    rmDeps(join(import.meta.dir, "..", "..", "..", "..", "..")).notify("s: /x is protected")
  } finally {
    if (before === undefined) delete process.env.PLAYGROUND_DATA_DIR
    else process.env.PLAYGROUND_DATA_DIR = before
  }
  const line = JSON.parse(
    readFileSync(join(data, "ops", "outbox", "ops-safe-delete.jsonl"), "utf8"),
  )
  expect(line).toMatchObject({ job: "safe-delete", text: "s: /x is protected" })
})

test("rmDeps' clones reads run-slot's clone holder line from the data folder's ops, and no line as no clone", () => {
  const { root } = machine()
  const data = join(root, "data")
  mkdirSync(join(data, "ops"), { recursive: true })
  const before = process.env.PLAYGROUND_DATA_DIR
  process.env.PLAYGROUND_DATA_DIR = data
  try {
    const deps = rmDeps(join(import.meta.dir, "..", "..", "..", "..", ".."))
    expect(deps.clones()).toEqual([])
    writeFileSync(
      join(data, "ops", "run-slot-clone.holder"),
      `k3m9px-worker ${process.pid} 2026-11-03T05:21:53Z\t/a/src\t/a/dst\n`,
    )
    expect(deps.clones()).toEqual([
      { destination: "/a/dst", pid: process.pid, source: "/a/src", who: "k3m9px-worker" },
    ])
  } finally {
    if (before === undefined) delete process.env.PLAYGROUND_DATA_DIR
    else process.env.PLAYGROUND_DATA_DIR = before
  }
})

test("processesOf joins lsof's working folders with ps's command lines and each process's sockets", () => {
  const cwds = "p41\nfcwd\nn/wt/api\np43\nfcwd\nn/wt\np50\nfcwd\n"
  const ps =
    "   41     7 bun run dev\n   43     1 /x/agent-browser-darwin-arm64\n   50     0 launchd\n"
  const sockets = "p43\nf6\nn->0xe55b\nf10\nn/h/.agent-browser/s1.sock\n"
  expect(processesOf(cwds, ps, sockets)).toEqual([
    { command: "bun run dev", cwd: "/wt/api", pid: 41, ppid: 7, sockets: [] },
    {
      command: "/x/agent-browser-darwin-arm64",
      cwd: "/wt",
      pid: 43,
      ppid: 1,
      sockets: ["/h/.agent-browser/s1.sock"],
    },
  ])
  expect(processesOf("p41\nfcwd\nn/wt/caf\\xc3\\xa9\n", ps, "")[0]?.cwd).toBe("/wt/caf\u00e9")
})

test("a process list that is not whole cannot be read, and lsof's exit 1 on a whole one can", () => {
  const bin = mkdtempSync(join(tmpdir(), "rm-ps-"))
  const stub = (name: string, body: string) =>
    writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 })
  const reader = join(import.meta.dir, "../../../../../packages/scripts/src/playground/rm")
  const listed = () =>
    Bun.spawnSync(
      [
        process.execPath,
        "-e",
        `import { processes } from "${reader}"; console.log(processes()?.length ?? "null")`,
      ],
      { env: { ...process.env, PATH: bin } },
    )
      .stdout.toString()
      .trim()
  const cwds = "printf 'p41\\nfcwd\\nn/wt\\n'"
  const rows = "echo '41 1 bun run dev'"
  const warn = 'echo "lsof: WARNING: can\'t stat() a file system" >&2'
  const reads = (lsof: string, ps: string) => (stub("lsof", lsof), stub("ps", ps), listed())
  expect(reads(cwds, rows)).toBe("1")
  expect(reads(`${warn}; ${cwds}; exit 1`, rows)).toBe("1")
  // each printed a row before it broke off
  for (const [lsof, ps] of [
    [`${cwds}; ${warn}; echo "lsof: can't open pipes" >&2; exit 1`, rows],
    [`${cwds}; exit 2`, rows],
    [`${cwds}; kill -9 $$`, rows],
    [cwds, `${rows}; exit 1`],
    [cwds, `${rows}; kill -9 $$`],
    [cwds, "exit 0"],
  ] as const)
    expect([lsof, ps, reads(lsof, ps)]).toEqual([lsof, ps, "null"])
  // the last look asks for each browser by pid, so one that has gone fails it and takes only a name away
  expect(
    reads(
      `case "$*" in *-U*) echo "lsof: no such process" >&2; exit 1;; *) ${cwds};; esac`,
      "echo '41 1 /x/agent-browser-linux-arm64'",
    ),
  ).toBe("1")
  stub("ps", rows)
  rmSync(join(bin, "lsof"))
  expect(listed()).toBe("null")
  stub("lsof", cwds)
  rmSync(join(bin, "ps"))
  expect(listed()).toBe("null")
})

test("a command line longer than the terminal's columns is read whole", async () => {
  const bin = mkdtempSync(join(tmpdir(), "rm-ps-"))
  const long = join(tmpdir(), "x".repeat(300), "scratch")
  const child = Bun.spawn([process.execPath, "-e", "setTimeout(() => {}, 60000)", long])
  writeFileSync(join(bin, "lsof"), `#!/bin/sh\nprintf 'p${child.pid}\\nfcwd\\nn/wt\\n'\n`, {
    mode: 0o755,
  })
  const reader = join(import.meta.dir, "../../../../../packages/scripts/src/playground/rm")
  try {
    const { stdout } = Bun.spawnSync(
      [
        process.execPath,
        "-e",
        `import { processes } from "${reader}"; console.log(processes()?.[0]?.command)`,
      ],
      { env: { ...process.env, COLUMNS: "120", PATH: `${bin}:/bin:/usr/bin` } },
    )
    expect(stdout.toString()).toContain(long)
  } finally {
    child.kill()
    await child.exited
  }
})

test("--pr naming a live reviewer's open PR lifts no hold under --discard, and its merged PR at that head frees the clone", async () => {
  const { deps, main } = machine()
  git(main, "init", "-q", "-b", "canary")
  writeFileSync(join(main, "README.md"), "x")
  git(main, "add", ".")
  git(main, "commit", "-qm", "init")
  const wt = join(main, ".claude", "worktrees", "review-1")
  git(main, "worktree", "add", "-q", "--detach", wt)
  writeFileSync(join(wt, "f.txt"), "x")
  git(wt, "add", ".")
  git(wt, "commit", "-qm", "the PR's own commit")
  const url = "https://github.com/o/r/pull/1"
  writeFileSync(
    join(deps.data, "roster.json"),
    JSON.stringify({ agents: [{ name: "xyz789-reviewer", pr: url, status: "working" }] }),
  )
  const at = (state: "MERGED" | "OPEN"): RmDeps => ({
    ...deps,
    prState: async (path) => ({ head: git(path, "rev-parse", "HEAD"), number: 1, state }),
  })
  expect(await runRm(["--worktree", wt, "--discard"], at("OPEN"))).toBe(1)
  expect(existsSync(wt)).toBe(true)
  expect(await runRm(["--worktree", wt, "--discard", "--pr", url], at("OPEN"))).toBe(1)
  expect(existsSync(wt)).toBe(true)
  expect(await runRm(["--worktree", wt, "--discard", "--pr", url], at("MERGED"))).toBe(0)
  expect(existsSync(wt)).toBe(false)
})

// #2407: auto-end moves an ended session's set charged to that session, so a worker's own rm right after its checker's end still has its whole minute.
test("removePath charges the name it is given: an ended checker's set spends its cap alone, and the worker's own rm right after still passes", async () => {
  const { deps, home, told } = machine()
  const checker = "k3m9px-reviewer"
  const set = [
    join(deps.data, "scratch", checker, "notes.md"),
    join(deps.data, "scratchpad", checker, "brief.md"),
    join(deps.data, `factory-settings-400k-memory-${checker}.json`),
  ]
  for (const path of set) file(path)
  const own = (path: string) => ({
    discard: false,
    path,
    reason: `${checker} ended`,
    worktree: false,
  })
  for (const path of [
    join(deps.data, "scratch", checker),
    join(deps.data, "scratchpad", checker),
    set[2]!,
  ])
    expect(await removePath(own(path), checker, deps, () => {})).toMatchObject({ ok: true })
  expect(set.filter((path) => existsSync(path))).toEqual([])
  const fourth = join(deps.data, "scratch", `${checker}-late.txt`)
  file(fourth)
  expect((await removePath(own(fourth), checker, deps, () => {})).line).toContain("refused a 4th")
  const path = join(home, "old.txt")
  writeFileSync(path, "x")
  expect(await runRm([path], deps)).toBe(0)
  expect(existsSync(path)).toBe(false)
  expect(told.filter((line) => !line.startsWith(`${checker}:`))).toEqual([])
})

// a removal once sat 308 s on gh's PR list against a locked keyring (#2526)
test("--worktree refuses while gh is unreachable, and keeps the worktree", async () => {
  const { deps, home, root } = machine()
  const { wt } = otherRepo(root, home)
  const session = { ...deps, prState: async () => ({ unreachable: GH_HANGS }) }
  expect(await rmSaid(["--worktree", wt], session)).toEqual({
    code: 1,
    said: [
      `playground: gh unreachable: can't check the branch's PR; retry once gh answers (${GH_HANGS})`,
    ],
  })
  expect(existsSync(wt)).toBe(true)
})

test("rmDeps' gh reads make no gh call while the gh-auth beat's fresh result reads failed", async () => {
  const { home, root } = machine()
  const { wt } = otherRepo(root, home)
  const bin = join(root, "bin")
  const called = join(root, "called")
  file(join(bin, "gh"), `#!/bin/sh\ntouch "${called}"\n`)
  chmodSync(join(bin, "gh"), 0o755)
  const data = join(root, "data")
  file(
    join(data, "ops", "tick", "gh-auth.json"),
    JSON.stringify({ at: new Date().toISOString(), ok: false, reason: "gh token invalid" }),
  )
  const saved = { data: process.env.PLAYGROUND_DATA_DIR, path: process.env.PATH }
  process.env.PATH = `${bin}:${process.env.PATH}`
  process.env.PLAYGROUND_DATA_DIR = data
  try {
    const deps = rmDeps(wt)
    expect(await deps.prState(wt)).toEqual({ unreachable: "gh token invalid" })
    expect(deps.merged("HEAD", wt)).toBeNull()
    expect(deps.defaultBranch(wt)).toBeNull()
    expect(deps.mergedHead(wt, "https://github.com/o/r/pull/2484")).toBeNull()
    expect(existsSync(called)).toBe(false)
  } finally {
    process.env.PATH = saved.path
    if (saved.data === undefined) delete process.env.PLAYGROUND_DATA_DIR
    else process.env.PLAYGROUND_DATA_DIR = saved.data
  }
})

const CARD = "11111111-2222-3333-4444-555555555555"

test("runRm --card takes only a card's id, so no flag reads as one", async () => {
  const { deps, repo } = approvedMachine((path) => [{ bytes: 7, machine: "spark-a", path }])
  const { code, err } = await rmTold([repo, "--card", "--ack"], deps)
  expect(code).toBe(2)
  expect(err.join("\n")).toContain("--ack is not a card's id")
  expect(existsSync(repo)).toBe(true)
})

// A machine whose ~/models holds one dropped hf repo the record names, and whose card approves it on spark-a at its size.
type Picks = (repo: string) => { bytes: number; machine: string; path: string }[] | string
const approvedMachine = (picks: Picks | null) => {
  const m = machine()
  const repo = join(m.home, "models", "hf", "hub", "models--nvidia--Qwen-27B")
  file(join(repo, "blobs", "b"), "weights")
  writeFileSync(
    join(m.deps.data, "machine-record.json"),
    JSON.stringify({
      baseline: [],
      entries: [
        { added: "2026-11-17", by: "ops", kind: "folder", path: repo, undo: "rm", why: "seed" },
      ],
    }),
  )
  const deps: RmDeps = {
    ...m.deps,
    ...(picks === null ? {} : { approvals: async () => picks(repo) }),
    machine: "spark-a",
  }
  return { ...m, deps, repo }
}

test("runRm --card deletes weights approved on this machine at their size, and drops their record entry", async () => {
  const { deps, repo } = approvedMachine((path) => [{ bytes: 7, machine: "spark-a", path }])
  const { code, out } = await rmTold([repo, "--card", CARD, "--reason", "nightly-clean"], deps)
  expect(code).toBe(0)
  expect(out.join("\n")).toContain(`Deleted ${repo} outright (7 bytes), as card ${CARD} approved`)
  expect(out.join("\n")).toContain("its machine record entry is dropped")
  expect(existsSync(repo)).toBe(false)
  expect(JSON.parse(readFileSync(join(deps.data, "machine-record.json"), "utf8")).entries).toEqual(
    [],
  )
})

test.each<[string, Picks | null, string]>([
  ["no approved Remove on the list", () => [], "holds no approved Remove"],
  [
    "a Remove for another machine",
    (path) => [{ bytes: 7, machine: "spark-b", path }],
    "holds no approved Remove",
  ],
  [
    "a size other than the card's",
    (path) => [{ bytes: 6, machine: "spark-a", path }],
    "its size changed",
  ],
  ["a card that does not read", () => "ERR_POSTGRES_CONNECTION_REFUSED", "did not read"],
  ["no approvals read here", null, "no approvals are read here"],
])("runRm --card refuses with %s, and the path stays", async (_, picks, said) => {
  const { deps, repo } = approvedMachine(picks)
  const { code, err } = await rmTold([repo, "--card", CARD], deps)
  expect(code).toBe(1)
  expect(err.join("\n")).toContain(said)
  expect(existsSync(repo)).toBe(true)
})

// A mkdtemp machine whose hf repo holds one approved sharded set: four .gguf shards, each at its own size and on the record, at the set's total. `symlinks` replaces a shard with a symlink, which the set reads as left out, and `folders` one with an empty folder, which the set takes in at 0 bytes.
type ShardState = {
  deps: RmDeps
  repo: string
  shard: (i: number) => string
  size: number
  total: number
}
const shardedMachine = (symlinks: number[] = [], folders: number[] = []): ShardState => {
  const m = machine()
  const repo = join(m.home, "models", "hf", "hub", "models--nvidia--Qwen-27B")
  const shard = (i: number) => join(repo, `model-${String(i).padStart(5, "0")}-of-00004.gguf`)
  const size = 50
  const entries: {
    added: string
    by: string
    kind: string
    path: string
    undo: string
    why: string
  }[] = []
  for (let i = 1; i <= 4; i++) {
    const here = shard(i)
    mkdirSync(dirname(here), { recursive: true })
    if (symlinks.includes(i)) {
      writeFileSync(join(repo, `target-${i}`), "real")
      symlinkSync(join(repo, `target-${i}`), here)
    } else if (folders.includes(i)) mkdirSync(here)
    else {
      writeFileSync(here, "")
      truncateSync(here, size)
    }
    entries.push({
      added: "2026-11-17",
      by: "ops",
      kind: "folder",
      path: here,
      undo: "rm",
      why: "seed",
    })
  }
  writeFileSync(join(m.deps.data, "machine-record.json"), JSON.stringify({ baseline: [], entries }))
  return {
    ...m,
    deps: {
      ...m.deps,
      machine: "spark-a",
      approvals: async () => [{ bytes: size * 4, machine: "spark-a", path: shard(1) }],
    },
    repo,
    shard,
    size,
    total: size * 4,
  }
}

test("runRm --card deletes an approved sharded set whole: every shard at the set's total, and every record entry dropped", async () => {
  const { deps, shard, total } = shardedMachine()
  const { code, out } = await rmTold([shard(1), "--card", CARD, "--reason", "nightly-clean"], deps)
  expect(code).toBe(0)
  for (let i = 1; i <= 4; i++) expect(existsSync(shard(i))).toBe(false)
  expect(out.join("\n")).toContain(
    `Deleted the 4 shards outright (${total} bytes), as card ${CARD} approved on this machine; ${join(deps.data, "trash", "deleted.jsonl")} logs it`,
  )
  expect(out.join("\n")).toContain("its machine record entries are dropped")
  expect(JSON.parse(readFileSync(join(deps.data, "machine-record.json"), "utf8")).entries).toEqual(
    [],
  )
})

test("runRm --card refuses a sharded set whose total no longer matches the pick, deleting none", async () => {
  const { deps, shard, total } = shardedMachine()
  const { code, err } = await rmTold([shard(1), "--card", CARD], {
    ...deps,
    approvals: async () => [{ bytes: total + 50, machine: "spark-a", path: shard(1) }],
  })
  expect(code).toBe(1)
  expect(err.join("\n")).toContain("shard set holds 4 shards at 200 bytes")
  expect(err.join("\n")).toContain("approved it at 250")
  for (let i = 1; i <= 4; i++) expect(existsSync(shard(i))).toBe(true)
})

test("runRm --card leaves a symlinked shard out of the set, so its total no longer matches the pick, deleting none", async () => {
  const { deps, shard } = shardedMachine([4])
  const { code, err } = await rmTold([shard(1), "--card", CARD], deps)
  expect(code).toBe(1)
  expect(err.join("\n")).toContain("shard set holds 3 shards at 150 bytes")
  expect(err.join("\n")).toContain("approved it at 200")
  for (let i = 1; i <= 4; i++) expect(existsSync(shard(i))).toBe(true)
})

test("runRm --card refuses a sharded set whose one shard fails its own check, an empty folder, though the total matches the pick, deleting none", async () => {
  const { deps, shard, size } = shardedMachine([], [4])
  const { code, err } = await rmTold([shard(1), "--card", CARD], {
    ...deps,
    approvals: async () => [{ bytes: size * 3, machine: "spark-a", path: shard(1) }],
  })
  expect(code).toBe(1)
  expect(err.join("\n")).toContain(`${shard(4)} is not model weights the shard set holds`)
  for (let i = 1; i <= 4; i++) expect(existsSync(shard(i))).toBe(true)
})

// A scratch hub repo whose snapshots/<rev>/ shards are links to its blobs, the record naming the repo folder (not a shard), and a card that approves it whole: shardSet returns null for the folder, so deleteWeights removes it, never removeSet, and a shard link there would be refused.
type HubRepoState = {
  deps: RmDeps
  repo: string
  shard: (i: number) => string
  blobs: string[]
  size: number
}
const hubRepoMachine = (rev = "abc123"): HubRepoState => {
  const m = machine()
  const repo = join(m.home, "models", "hf", "hub", "models--nvidia--Qwen-27B")
  const shard = (i: number) =>
    join(repo, "snapshots", rev, `model-${String(i).padStart(5, "0")}-of-00003.safetensors`)
  const size = 100
  const blobs: string[] = []
  for (let i = 1; i <= 3; i++) {
    const blob = join(repo, "blobs", `blob-${i}`)
    file(blob)
    truncateSync(blob, size)
    blobs.push(blob)
  }
  for (let i = 1; i <= 3; i++) {
    const here = shard(i)
    mkdirSync(dirname(here), { recursive: true })
    symlinkSync(blobs[i - 1]!, here)
  }
  writeFileSync(
    join(m.deps.data, "machine-record.json"),
    JSON.stringify({
      baseline: [],
      entries: [
        { added: "2026-11-17", by: "ops", kind: "folder", path: repo, undo: "rm", why: "seed" },
      ],
    }),
  )
  return {
    ...m,
    deps: {
      ...m.deps,
      machine: "spark-a",
      approvals: async () => [{ bytes: size * 3, machine: "spark-a", path: repo }],
    },
    blobs,
    repo,
    shard,
    size: size * 3,
  }
}

test("runRm --card deletes an approved hub repo whole, its shard links and blobs, and drops its record entry", async () => {
  const { deps, repo, blobs, size } = hubRepoMachine()
  const { code, out } = await rmTold([repo, "--card", CARD, "--reason", "nightly-clean"], deps)
  expect(code).toBe(0)
  expect(out.join("\n")).toContain(
    `Deleted ${repo} outright (${size} bytes), as card ${CARD} approved`,
  )
  expect(out.join("\n")).toContain("its machine record entry is dropped")
  expect(existsSync(repo)).toBe(false)
  for (const b of blobs) expect(existsSync(b)).toBe(false)
  expect(JSON.parse(readFileSync(join(deps.data, "machine-record.json"), "utf8")).entries).toEqual(
    [],
  )
})

// A peer's far end: run-slot's ssh, a closure a test injects so the stub records the command.
type PeerRun = { machine: string; command: string }
const peerRun = (out: { code: number; out: string }) => {
  const seen: PeerRun[] = []
  const peer: RmDeps["peer"] = async (machine, command) => {
    seen.push({ machine, command })
    return out
  }
  return { seen, peer }
}

test("runRm --peer sends one rm-peer command to the named peer and relays its line, leaving this machine's own copy at that path and its record entry", async () => {
  const { seen, peer } = peerRun({ code: 0, out: "Deleted the weights on the peer" })
  const { deps, repo } = approvedMachine((path) => [{ bytes: 7, machine: "spark-b", path }])
  const record = readFileSync(join(deps.data, "machine-record.json"), "utf8")
  const { code, out } = await rmTold([repo, "--card", CARD, "--peer", "spark-b"], {
    ...deps,
    peer,
  })
  expect(code).toBe(0)
  expect(seen).toEqual([
    {
      machine: "spark-b",
      command: `packages/scripts/src/playground/rm-peer.ts '${repo}' '7' '${CARD}'`,
    },
  ])
  expect(out.join("\n")).toContain("Deleted the weights on the peer")
  expect(existsSync(repo)).toBe(true)
  expect(readFileSync(join(deps.data, "machine-record.json"), "utf8")).toBe(record)
})

// #2895: a delete decision of any session's, approved as it stands a minute from now unless `over` says otherwise, which a --card run reads once the approvals say the card is no nightly-clean list.
const decisionOf = (
  what: string | undefined,
  over: Partial<InboxItem> = {},
  why = "left over",
): InboxItem => {
  const preview = { type: "delete", ...(what === undefined ? {} : { what }), why }
  const title = "Delete the old build tree"
  return {
    answer: {
      at: new Date(Date.now() + 60_000).toISOString(),
      choice: "approve",
      words: approvedWords({ preview, title }),
    },
    from: "k3m9px-worker",
    id: CARD,
    kind: "decision",
    preview,
    status: "approved",
    title,
    ...over,
  }
}
const decided = (deps: RmDeps, item: InboxItem | string): RmDeps => ({
  ...deps,
  approvals: async () => `list ${CARD} is not the list nightly-clean saved`,
  decision: async () => item,
})
// A build tree in HOME over the 2 GB cap, its one file sparse.
const bigTree = (path: string) => {
  file(join(path, "big.bin"))
  truncateSync(join(path, "big.bin"), LIMITS.bytes + 1)
  return path
}

test("runRm --card moves a path over the size cap that an approved delete decision names, which goes back whole; with no card the cap refuses it", async () => {
  const { deps, home } = machine()
  const tree = bigTree(join(home, "old-build"))
  const live = decided(deps, decisionOf(`The old tree, \`${tree}/\`, 2 GB.`))
  const plain = await rmTold([tree], live)
  expect(plain.code).toBe(1)
  expect(plain.err.join("\n")).toContain("past the tripwire")
  const { code, out } = await rmTold([tree, "--card", CARD], live)
  expect(code).toBe(0)
  expect(existsSync(tree)).toBe(false)
  const [entry] = listTrash(join(deps.data, "trash"))
  expect(out.join("\n")).toContain(
    `playground rm --restore ${entry!.id} brings it back, and its disk space comes back once the trash lets it go`,
  )
  expect(entry).toMatchObject({ approved: CARD, path: tree })
  expect(await runRm(["--restore", entry!.id], deps)).toBe(0)
  expect(lstatSync(join(tree, "big.bin")).size).toBe(LIMITS.bytes + 1)
})

test.each<[string, (tree: string) => InboxItem | string, string]>([
  [
    "a denied delete",
    (tree) => decisionOf(tree, { answer: { choice: "deny" }, status: "denied" }),
    "reads denied, not approved by the owner",
  ],
  [
    "an open delete",
    (tree) => decisionOf(tree, { answer: undefined, status: "open" }),
    "reads open",
  ],
  [
    "an ask approved with the path in it",
    (tree) => decisionOf(tree, { preview: { type: "ask", what: tree } }),
    "is no delete decision",
  ],
  ["an update", (tree) => decisionOf(tree, { kind: "update" }), "not a decision"],
  ["a decision with no what", () => decisionOf(undefined), "names nothing in its what"],
  ["a what that names a sibling", (tree) => decisionOf(`${tree}-2`), "old-build whole"],
  ["a what that names the folder above", (tree) => decisionOf(dirname(tree)), "old-build whole"],
  [
    "a what that names a path inside",
    (tree) => decisionOf(join(tree, "big.bin")),
    "old-build whole",
  ],
  ["a what that names it on a peer", (tree) => decisionOf(`spark-b:${tree}`), "old-build whole"],
  [
    "a what edited after the yes",
    (tree) => ({ ...decisionOf("/somewhere/else"), preview: { type: "delete", what: tree } }),
    "was edited after the owner's yes",
  ],
  [
    "a yes with no fingerprint",
    (tree) => {
      const item = decisionOf(tree)
      return { ...item, answer: { ...item.answer, words: undefined } }
    },
    "does not record what the owner approved",
  ],
  [
    "a path made after the yes",
    (tree) => {
      const item = decisionOf(tree)
      return { ...item, answer: { ...item.answer, at: "2026-11-18T00:00:00.000Z" } }
    },
    "was made after",
  ],
  [
    "a yes with no time",
    (tree) => {
      const item = decisionOf(tree)
      return { ...item, answer: { ...item.answer, at: undefined } }
    },
    "was made after",
  ],
  ["an Inbox that does not read", () => "playground ask get exited 1", "did not read"],
])("runRm --card refuses %s, and the path stays", async (_, item, said) => {
  const { deps, home } = machine()
  const tree = bigTree(join(home, "old-build"))
  const { code, err } = await rmTold([tree, "--card", CARD], decided(deps, item(tree)))
  expect(code).toBe(1)
  expect(err.join("\n")).toContain(said)
  expect(existsSync(tree)).toBe(true)
  expect(existsSync(join(deps.data, "trash"))).toBe(false)
})

test("runRm --card refuses a path the decision names by a .. or through a symlink, and a protected one", async () => {
  const { deps, home } = machine()
  const tree = bigTree(join(home, "old-build"))
  const link = join(home, "link")
  symlinkSync(tree, link)
  file(join(home, ".ssh", "id_ed25519"), "key")
  for (const [path, said] of [
    [`${home}/x/../old-build`, "no .."],
    [link, "is a symlink"],
    [join(link, "big.bin"), "goes through a symlink"],
    [join(home, ".ssh"), "protected"],
    [join(deps.data, "roster.json"), "protected"],
  ] as const) {
    const { code, err } = await rmTold([path, "--card", CARD], decided(deps, decisionOf(path)))
    expect(code).toBe(1)
    expect(err.join("\n")).toContain(said)
  }
  expect(existsSync(join(tree, "big.bin"))).toBe(true)
  expect(existsSync(join(home, ".ssh", "id_ed25519"))).toBe(true)
})

test.each([
  [
    "a process works in",
    (at: string) => [{ command: "bun serve.ts", cwd: at, pid: 4_194_305, sockets: [] }],
  ],
  ["no process list can clear", () => null],
])("a scratch folder that %s stays, by rm and by its --card", async (_why, list) => {
  const { deps } = machine()
  const at = join(deps.data, "scratch", "k3m9px-worker")
  file(join(at, "serve.ts"))
  const yes = decided(deps, decisionOf(at))
  for (const words of [[at], [at, "--card", CARD]]) {
    const { code, err } = await rmTold(words, { ...yes, procs: () => list(at) })
    expect(code).toBe(1)
    expect(err.join("\n")).toMatch(/is held by pid 4194305 \(bun serve.ts\)|cannot be listed/)
    expect(existsSync(at)).toBe(true)
  }
  expect((await rmTold([at], yes)).code).toBe(0)
  expect(existsSync(at)).toBe(false)
})

// #3790, #4062: an ended session's folder past the cap goes the day it closes, on the owner's yes alone.
test.each(["scratch", "scratchpad"])(
  "runRm --card moves an ended session's %s folder at any size, by either card, and refuses a live one's and an unlisted ops folder",
  async (dir) => {
    const { deps } = machine()
    const folder = (name: string) => bigTree(join(deps.data, dir, name))
    const ended = folder("k3m9px-worker")
    const live = folder("q7w2zz-worker")
    const ops = bigTree(join(deps.data, "ops", "tick"))
    writeFileSync(
      join(deps.data, "roster.json"),
      JSON.stringify({
        agents: [
          { name: "k3m9px-worker", status: "ended" },
          { name: "q7w2zz-worker", status: "working" },
        ],
      }),
    )
    const yes = decided(deps, decisionOf(`${ended} ${live} ${ops}`))
    expect((await rmTold([ended], yes)).err.join("\n")).toContain("past the tripwire")
    expect((await rmTold([ended, "--card", CARD], yes)).code).toBe(0)
    expect(existsSync(ended)).toBe(false)
    const [entry] = listTrash(join(deps.data, "trash"))
    expect(await runRm(["--restore", entry!.id], deps)).toBe(0)
    const pick = { bytes: LIMITS.bytes + 1, machine: "spark-a", path: ended }
    const listed = { ...deps, approvals: async () => [pick], machine: "spark-a" }
    expect((await rmTold([ended, "--card", CARD], listed)).code).toBe(0)
    expect(existsSync(ended)).toBe(false)
    for (const path of [live, ops]) {
      const { code, err } = await rmTold([path, "--card", CARD], yes)
      expect(code).toBe(1)
      expect(err.join("\n")).toContain("protected")
      expect(existsSync(path)).toBe(true)
    }
  },
)

test("runRm --card moves the one weights file an approved delete decision names to the trash, where a nightly-clean Remove deletes it outright", async () => {
  const { deps, shard } = shardedMachine()
  const { code } = await rmTold(
    [shard(1), "--card", CARD],
    decided(deps, decisionOf(`${shard(1)}, 50 bytes`)),
  )
  expect(code).toBe(0)
  expect([1, 2, 3, 4].map((i) => existsSync(shard(i)))).toEqual([false, true, true, true])
  const [entry] = listTrash(join(deps.data, "trash"))
  expect(entry).toMatchObject({ approved: CARD, path: shard(1) })
  expect(existsSync(join(deps.data, "trash", "deleted.jsonl"))).toBe(false)
})

// A why that says a peer's delete is for good, and a peer that answers the size read with `sizes` and the delete with its done line.
const LASTING = "left over; this cannot be undone"
const sizedPeer = (sizes: string, code = 0) => {
  const seen: PeerRun[] = []
  const peer: RmDeps["peer"] = async (machine, command) => {
    seen.push({ command, machine })
    return command.includes("--bytes")
      ? { code, out: sizes }
      : { code: 0, out: "Deleted the weights on the peer" }
  }
  return { peer, seen }
}

test("runRm --card --peer reads a named path's size on the peer, says it cannot be undone, then deletes it there at that size, and refuses a card that does not say so", async () => {
  const { deps } = machine()
  const path = "/home/me/models/old.gguf"
  const { peer, seen } = sizedPeer(`700 1000 ${path}\n`)
  const words = [path, "--card", CARD, "--peer", "spark-b"]
  const unsaid = await rmTold(words, decided({ ...deps, peer }, decisionOf(`spark-b:${path}`)))
  expect(unsaid.code).toBe(1)
  expect(unsaid.err.join("\n")).toContain("does not say `cannot be undone`")
  expect(seen).toEqual([])
  const yes = decided({ ...deps, peer }, decisionOf(`spark-b:${path}`, {}, LASTING))
  const { code, out } = await rmTold(words, yes)
  expect(code).toBe(0)
  expect(out[0]).toContain("which cannot be undone")
  expect(seen).toEqual([
    { command: rmPeerBytesCommand(path), machine: "spark-b" },
    { command: rmPeerCommand(path, 700, CARD), machine: "spark-b" },
  ])
})

test.each<[string, string, string, number, string]>([
  [
    "a path the what names on this machine",
    "/m/x.gguf",
    "7 1000 /m/x.gguf",
    0,
    "does not name spark-b:/m/x.gguf whole",
  ],
  [
    "a path named on another peer",
    "spark-c:/m/x.gguf",
    "7 1000 /m/x.gguf",
    0,
    "does not name spark-b:/m/x.gguf whole",
  ],
  ["a peer's refusal", "spark-b:/m/x.gguf", "playground: no weights here", 1, "no weights here"],
  ["a peer that says nothing", "spark-b:/m/x.gguf", "", 0, "did not answer"],
  [
    "a peer that prints a size, then fails",
    "spark-b:/m/x.gguf",
    "7 1000 /m/x.gguf",
    1,
    "spark-b: 7",
  ],
  [
    "a peer's path that changed after the yes",
    "spark-b:/m/x.gguf",
    "7 99999999999999 /m/x.gguf",
    0,
    "something in spark-b:/m/x.gguf changed after",
  ],
  [
    "a shard the what leaves out",
    "spark-b:/m/x.gguf",
    "7 1000 /m/x.gguf\n7 1000 /m/y.gguf",
    0,
    "does not name spark-b:/m/y.gguf",
  ],
])("runRm --card --peer refuses %s, and sends no delete", async (_, what, sizes, exit, said) => {
  const { deps } = machine()
  const { peer, seen } = sizedPeer(sizes, exit)
  const yes = decided({ ...deps, peer }, decisionOf(what, {}, LASTING))
  const { code, err } = await rmTold(["/m/x.gguf", "--card", CARD, "--peer", "spark-b"], yes)
  expect(code).toBe(1)
  expect(err.join("\n")).toContain(said)
  expect(seen.filter(({ command }) => !command.includes("--bytes"))).toEqual([])
})

test("runRm --peer passes a path with a space or a quote to the peer as one word", () => {
  expect(rmPeerCommand("/h/models/a b's.gguf", 7, "c1")).toBe(
    `packages/scripts/src/playground/rm-peer.ts '/h/models/a b'\\''s.gguf' '7' 'c1'`,
  )
})

test("runRm --peer refuses a pick the card does not name on that peer, and sends no ssh", async () => {
  const { seen, peer } = peerRun({ code: 0, out: "ignored" })
  const { deps, repo } = approvedMachine((path) => [{ bytes: 7, machine: "spark-a", path }])
  const { code, err } = await rmTold([repo, "--card", CARD, "--peer", "spark-b"], {
    ...deps,
    peer,
  })
  expect(code).toBe(1)
  expect(err.join("\n")).toContain("holds no approved Remove")
  expect(seen).toEqual([])
  expect(existsSync(repo)).toBe(true)
})

test("runRm --peer relays a peer's plain refusal once and tells the dispatcher nothing, as a local one does", async () => {
  const { seen, peer } = peerRun({ code: 1, out: "playground: no such path" })
  const { deps, repo, told } = approvedMachine((path) => [{ bytes: 7, machine: "spark-b", path }])
  const { code, err } = await rmTold([repo, "--card", CARD, "--peer", "spark-b"], {
    ...deps,
    peer,
  })
  expect(code).toBe(1)
  expect(told).toEqual([])
  expect(err).toEqual(["playground: spark-b: no such path"])
  expect(seen).toEqual([
    {
      machine: "spark-b",
      command: `packages/scripts/src/playground/rm-peer.ts '${repo}' '7' '${CARD}'`,
    },
  ])
  expect(existsSync(repo)).toBe(true)
})

test("runRm --peer tells the dispatcher of a peer's protected refusal (exit 3), as a local one does", async () => {
  const { peer } = peerRun({ code: 3, out: "playground: /m/x.gguf is protected" })
  const { deps, repo, told } = approvedMachine((path) => [{ bytes: 7, machine: "spark-b", path }])
  const { code } = await rmTold([repo, "--card", CARD, "--peer", "spark-b"], { ...deps, peer })
  expect(code).toBe(1)
  expect(told).toEqual(["j6rjgy-worker: /m/x.gguf is protected"])
  expect(existsSync(repo)).toBe(true)
})

test("runRm --peer relays a peer's silence with the did-not-answer fallback", async () => {
  const { seen, peer } = peerRun({ code: 1, out: "" })
  const { deps, repo, told } = approvedMachine((path) => [{ bytes: 7, machine: "spark-b", path }])
  const { code, err } = await rmTold([repo, "--card", CARD, "--peer", "spark-b"], {
    ...deps,
    peer,
  })
  expect(code).toBe(1)
  expect(told).toEqual(["j6rjgy-worker: the peer did not answer"])
  expect(err.join("\n")).toContain("the peer did not answer")
  expect(seen).toEqual([
    {
      machine: "spark-b",
      command: `packages/scripts/src/playground/rm-peer.ts '${repo}' '7' '${CARD}'`,
    },
  ])
  expect(existsSync(repo)).toBe(true)
})

// A main checkout pushed to origin/canary with one replay worktree in a row of ~/models/kit/runs holding an untracked answer.
const replayMachine = () => {
  const m = machine()
  git(m.root, "init", "--bare", "-q", join(m.root, "remote.git"))
  git(m.main, "init", "-q", "-b", "canary")
  file(join(m.main, "README.md"))
  git(m.main, "add", "README.md")
  git(m.main, "commit", "-qm", "init")
  git(m.main, "remote", "add", "origin", join(m.root, "remote.git"))
  git(m.main, "push", "-q", "origin", "canary")
  const wt = join(m.home, "models", "kit", "runs", "MB-1", "pr0001")
  mkdirSync(dirname(wt), { recursive: true })
  git(m.main, "worktree", "add", "-q", "--detach", wt, "HEAD")
  file(join(wt, "answer.ts"), "export const a = 1\n")
  return { ...m, wt }
}

test("runRm --worktree keeps a replay worktree a model test is running in, and refuses --discard and --pr on one", async () => {
  const { deps, wt } = replayMachine()
  const running = {
    ...deps,
    procs: () => [{ command: "bun run kit replay", cwd: wt, pid: 4242, sockets: [] }],
  }
  const held = await rmTold(["--worktree", wt], running)
  expect(held.code).toBe(1)
  expect(held.err.join("\n")).toContain(
    `${wt} is held by pid 4242 (bun run kit replay) working in ${wt}`,
  )
  for (const words of [["--discard"], ["--pr", "https://github.com/o/r/pull/1"]]) {
    const flagged = await rmTold(["--worktree", wt, ...words], deps)
    expect(flagged.code).toBe(2)
    expect(flagged.err.join("\n")).toContain("takes neither --discard nor --pr")
  }
  expect(existsSync(wt)).toBe(true)
  expect(existsSync(`${wt}.diff`)).toBe(false)
})

test("runRm --worktree removes a replay worktree under ~/models/kit/runs through git, its work kept in <name>.diff", async () => {
  const { deps, wt } = replayMachine()
  const { code, out } = await rmTold(["--worktree", wt], deps)
  expect(code).toBe(0)
  expect(out.join("\n")).toContain(`its work is kept in ${wt}.diff`)
  expect(existsSync(wt)).toBe(false)
  expect(readFileSync(`${wt}.diff`, "utf8")).toContain("+export const a = 1")
})

// PG-3294: a clone in the main checkout's .claude/worktrees, detached at its origin/canary, with a linked worktree beside it, as a review clone keeps its base checkout.
const cloneWithLinked = () => {
  const { deps, home, main, root } = machine()
  const remote = join(root, "zs.git")
  git(root, "init", "--bare", "-q", "-b", "canary", remote)
  const seed = join(root, "seed")
  git(root, "init", "-q", "-b", "canary", seed)
  file(join(seed, "README.md"))
  git(seed, "add", ".")
  git(seed, "commit", "-qm", "init")
  git(seed, "push", "-q", remote, "canary")
  const worktrees = join(main, ".claude", "worktrees")
  const clone = join(worktrees, "review-zs-1")
  git(root, "clone", "-q", remote, clone)
  git(clone, "checkout", "-q", "--detach", "origin/canary")
  const linked = join(worktrees, "review-zs-1-base")
  git(clone, "worktree", "add", "-q", "--detach", linked, "origin/canary")
  return { clone, deps: { ...deps, merged: () => true }, home, linked, main, root, worktrees }
}

test("--worktree refuses a clone whose git worktree list names a linked worktree, naming it, and moves nothing", async () => {
  const { clone, deps, linked } = cloneWithLinked()
  const { code, said } = await rmSaid(["--worktree", clone], deps)
  expect(code).toBe(1)
  expect(said.join("\n")).toContain(linked)
  expect(existsSync(clone)).toBe(true)
  expect(existsSync(join(deps.data, "trash"))).toBe(false)
})

test.each([
  ["by its own path", (_root: string, worktrees: string) => worktrees],
  [
    "through a symlinked path",
    (root: string, worktrees: string) => (
      symlinkSync(worktrees, join(root, "link")),
      join(root, "link")
    ),
  ],
])(
  "--worktree takes a clone once its linked worktree has gone first, and --restore brings the clone back as git reads it, %s",
  async (_how, spell) => {
    const { clone, deps, linked, root, worktrees } = cloneWithLinked()
    const head = git(clone, "rev-parse", "HEAD")
    const at = spell(root, worktrees)
    expect(await rmSaid(["--worktree", join(at, basename(linked))], deps)).toEqual({
      code: 0,
      said: [],
    })
    expect(await rmSaid(["--worktree", join(at, basename(clone))], deps)).toEqual({
      code: 0,
      said: [],
    })
    expect(existsSync(clone)).toBe(false)
    const id = listTrash(join(deps.data, "trash")).find(
      (entry) => basename(entry.path) === basename(clone),
    )!.id
    expect(await rmSaid(["--restore", id], deps)).toEqual({ code: 0, said: [] })
    expect(git(clone, "rev-parse", "HEAD")).toBe(head)
    expect(git(clone, "status", "--porcelain")).toBe("")
  },
)

// A folder whose .git file names a gitdir that no longer exists, as a clone trashed before its linked worktree leaves it.
const orphan = (at: string, gitdir: string) => {
  mkdirSync(at, { recursive: true })
  file(join(at, "README.md"))
  writeFileSync(join(at, ".git"), `gitdir: ${gitdir}\n`)
}

test.each([
  [
    "the main checkout's .claude/worktrees",
    (root: string, _home: string, worktrees: string) => join(worktrees, "orphan"),
  ],
  [
    "another repo's .claude/worktrees",
    (root: string, home: string) => join(otherRepo(root, home).worktrees, "orphan"),
  ],
])(
  "an orphan in %s, its .git naming a gone gitdir, goes to the trash by plain rm, and --worktree names plain rm",
  async (_where, place) => {
    const { deps, home, root, worktrees } = cloneWithLinked()
    const at = place(root, home, worktrees)
    orphan(at, join(root, "gone", ".git", "worktrees", "orphan"))
    const refused = await rmSaid(["--worktree", at], deps)
    expect(refused.code).toBe(1)
    expect(refused.said.join("\n")).toContain(`playground rm ${at}`)
    expect(refused.said.join("\n")).toContain("which is gone")
    expect(await rmSaid([at], deps)).toEqual({ code: 0, said: [] })
    expect(existsSync(at)).toBe(false)
    expect(listTrash(join(deps.data, "trash")).map((entry) => entry.path)).toContain(at)
  },
)

// #3539: a loose file a redirect wrote directly in the main checkout's .claude/worktrees is no worktree, so plain rm moves it
test("a loose file in the main checkout's .claude/worktrees goes to the trash by plain rm, and --worktree names plain rm", async () => {
  const { deps, worktrees } = cloneWithLinked()
  const at = join(worktrees, "stray.log")
  file(at)
  expect(await rmSaid(["--worktree", at], deps)).toEqual({
    code: 1,
    said: [
      `playground: ${at} is no worktree, since it is not a folder: playground rm ${at} moves it to the trash`,
    ],
  })
  expect(existsSync(at)).toBe(true)
  expect(await rmSaid([at], deps)).toEqual({ code: 0, said: [] })
  expect(existsSync(at)).toBe(false)
  expect(listTrash(join(deps.data, "trash")).map((entry) => entry.path)).toContain(at)
})

test("a symlink in the main checkout's .claude/worktrees to a folder outside it goes to the trash by plain rm as the link alone, its target's files and node_modules kept, and --worktree names plain rm (#3539)", async () => {
  const { deps, root, worktrees } = cloneWithLinked()
  const target = join(root, "outside")
  file(join(target, "keep.txt"))
  file(join(target, "nested", "also.txt"))
  file(join(target, "node_modules", "pkg", "index.js"))
  const at = join(worktrees, "link")
  symlinkSync(target, at)
  expect(await rmSaid(["--worktree", at], deps)).toEqual({
    code: 1,
    said: [
      `playground: ${at} is no worktree, since it is not a folder: playground rm ${at} moves it to the trash`,
    ],
  })
  expect(await rmSaid([at], deps)).toEqual({ code: 0, said: [] })
  expect(lstatSync(at, { throwIfNoEntry: false })).toBeUndefined()
  expect(existsSync(join(target, "keep.txt"))).toBe(true)
  expect(existsSync(join(target, "nested", "also.txt"))).toBe(true)
  expect(existsSync(join(target, "node_modules", "pkg", "index.js"))).toBe(true)
  expect(listTrash(join(deps.data, "trash")).map((entry) => entry.path)).toContain(at)
})

test("plain rm of a symlink to a folder trashes the link alone and strips no node_modules in its target (#3539)", async () => {
  const { deps, home, root } = machine()
  const target = join(root, "outside")
  file(join(target, "node_modules", "pkg", "index.js"))
  file(join(target, "src", "index.ts"))
  const scratch = join(home, ".playground", "scratch", "j6rjgy-worker")
  mkdirSync(scratch, { recursive: true })
  const at = join(scratch, "link")
  symlinkSync(target, at)
  expect(await rmSaid([at], deps)).toEqual({ code: 0, said: [] })
  expect(lstatSync(at, { throwIfNoEntry: false })).toBeUndefined()
  expect(existsSync(join(target, "node_modules", "pkg", "index.js"))).toBe(true)
  expect(existsSync(join(target, "src", "index.ts"))).toBe(true)
})

test.each([
  ["a live linked worktree", (o: ReturnType<typeof cloneWithLinked>) => o.linked],
  ["a clone", (o: ReturnType<typeof cloneWithLinked>) => o.clone],
  [
    "a .git file naming a gitdir that still exists",
    (o: ReturnType<typeof cloneWithLinked>) => {
      const at = join(o.worktrees, "pointer")
      orphan(at, join(o.clone, ".git", "worktrees", "review-zs-1-base"))
      return at
    },
  ],
  [
    "a folder with no .git",
    (o: ReturnType<typeof cloneWithLinked>) => {
      const at = join(o.worktrees, "plain")
      file(join(at, "README.md"))
      return at
    },
  ],
])(
  "plain rm still refuses %s in the main checkout's .claude/worktrees as a worktree",
  async (_what, place) => {
    const o = cloneWithLinked()
    const at = place(o)
    expect(await rmSaid([at], o.deps)).toEqual({
      code: 1,
      said: [`playground: ${at} is a worktree: playground rm --worktree removes it`],
    })
    expect(existsSync(at)).toBe(true)
  },
)

// PG-4022: a peer worker's worktree goes from the roster's machine: rm --worktree --peer sends this machine's roster on the ssh's stdin, and the peer's far end holds the worktree by it, then moves it into the peer's own trash.
describe("rm --worktree --peer", () => {
  // The words a far end gets from the command the near end sends, each single-quoted word unquoted as the peer's shell does.
  const wordsOf = (command: string) =>
    [...command.matchAll(/'((?:[^']|'\\'')*)'|(\S+)/g)].map((m) =>
      m[1] !== undefined ? m[1].replaceAll("'\\''", "'") : m[2]!,
    )
  // The far end in-process on the peer machine, in place of the ssh, with what it printed as the ssh's output.
  const farEnd = (far: RmDeps) => {
    const seen: { command: string; machine: string; stdin?: string }[] = []
    const peer: RmDeps["peer"] = async (machine, command, stdin) => {
      seen.push({ command, machine, ...(stdin === undefined ? {} : { stdin }) })
      const [script, ...words] = wordsOf(command)
      const out: string[] = []
      const { error, log } = console
      console.error = (line: string) => void out.push(line)
      console.log = (line: string) => void out.push(line)
      try {
        if (script !== "packages/scripts/src/playground/rm-peer.ts")
          return { code: 2, out: script! }
        return { code: await runRmPeerMove(words, stdin ?? "", far), out: out.join("\n") }
      } finally {
        console.error = error
        console.log = log
      }
    }
    return { peer, seen }
  }
  const rosterOf = (deps: RmDeps, status: string) =>
    writeFileSync(
      join(deps.data, "roster.json"),
      JSON.stringify({ agents: [{ branch: "PG-1-thing", name: "abc123-worker", status }] }),
    )
  const leftovers = (deps: RmDeps) =>
    readdirSync(deps.data).filter((name) => name.startsWith("rm-peer-roster-"))

  test("refuses while a live row in this machine's roster holds the peer's branch, then moves it into the peer's trash once the row has ended", async () => {
    const near = machine()
    const far = canaryRepo()
    const { peer, seen } = farEnd(far.deps)
    rosterOf(near.deps, "working")
    const held = await rmTold(["--worktree", far.wt, "--peer", "spark-b"], { ...near.deps, peer })
    expect(held.code).toBe(1)
    expect(held.err).toEqual([
      `playground: spark-b: ${far.wt} is held by abc123-worker, which the roster lists as working, by its branch PG-1-thing`,
    ])
    expect(seen).toEqual([
      {
        command: `packages/scripts/src/playground/rm-peer.ts '--session' 'j6rjgy-worker' '--worktree' '${far.wt}' '--reason' 'playground rm'`,
        machine: "spark-b",
        stdin: readFileSync(join(near.deps.data, "roster.json"), "utf8"),
      },
    ])
    expect(existsSync(far.wt)).toBe(true)
    expect(leftovers(far.deps)).toEqual([])

    rosterOf(near.deps, "ended")
    const moved = await rmTold(["--worktree", far.wt, "--peer", "spark-b"], { ...near.deps, peer })
    expect(moved.code).toBe(0)
    expect(moved.out.join("\n")).toContain("Moved to the trash as ")
    expect(existsSync(far.wt)).toBe(false)
    expect(git(far.main, "worktree", "list")).not.toContain("pg-1")
    expect(listTrash(join(far.deps.data, "trash")).map((entry) => entry.path)).toEqual([far.wt])
    expect(listTrash(join(near.deps.data, "trash"))).toEqual([])
    expect(leftovers(far.deps)).toEqual([])
  })

  test("a live row in the peer's own roster, a checker the peer started, holds the worktree too", async () => {
    const near = machine()
    const far = canaryRepo()
    const { peer } = farEnd(far.deps)
    rosterOf(near.deps, "ended")
    writeFileSync(
      join(far.deps.data, "roster.json"),
      JSON.stringify({
        agents: [{ branch: "PG-1-thing", name: "x7y8z9-reviewer", status: "working" }],
      }),
    )
    const held = await rmTold(["--worktree", far.wt, "--peer", "spark-b"], { ...near.deps, peer })
    expect(held.code).toBe(1)
    expect(held.err).toEqual([
      `playground: spark-b: ${far.wt} is held by x7y8z9-reviewer, which the roster lists as working, by its branch PG-1-thing`,
    ])
    expect(existsSync(far.wt)).toBe(true)
    expect(leftovers(far.deps)).toEqual([])
  })

  test("with no roster of the peer's own, the sent roster stands alone and the worktree moves", async () => {
    const near = machine()
    const far = canaryRepo()
    const { peer } = farEnd(far.deps)
    rosterOf(near.deps, "ended")
    rmSync(join(far.deps.data, "roster.json"))
    const moved = await rmTold(["--worktree", far.wt, "--peer", "spark-b"], { ...near.deps, peer })
    expect(moved.code).toBe(0)
    expect(existsSync(far.wt)).toBe(false)
    expect(leftovers(far.deps)).toEqual([])
  })

  test("a roster of the peer's own that will not parse refuses, its worktree kept", async () => {
    const near = machine()
    const far = canaryRepo()
    const { peer } = farEnd(far.deps)
    rosterOf(near.deps, "ended")
    writeFileSync(join(far.deps.data, "roster.json"), "not json")
    const held = await rmTold(["--worktree", far.wt, "--peer", "spark-b"], { ...near.deps, peer })
    expect(held.code).toBe(1)
    expect(held.err).toEqual([
      `playground: spark-b: the peer's own roster ${join(far.deps.data, "roster.json")} does not parse, so no worktree is removed`,
    ])
    expect(existsSync(far.wt)).toBe(true)
    expect(leftovers(far.deps)).toEqual([])
  })

  test("a tripwire refusal at the far end exits 3, so the dispatcher here hears of it", async () => {
    const near = machine()
    const far = canaryRepo()
    const { peer } = farEnd(far.deps)
    const codes: number[] = []
    const counted: RmDeps["peer"] = async (machine, command, stdin) => {
      const ran = await peer!(machine, command, stdin)
      codes.push(ran.code)
      return ran
    }
    rosterOf(near.deps, "ended")
    for (const i of [1, 2, 3]) {
      const path = join(far.deps.home, `old-${i}.txt`)
      writeFileSync(path, "x")
      expect(await rmTold([path], far.deps).then(({ code }) => code)).toBe(0)
    }
    const capped = await rmTold(["--worktree", far.wt, "--peer", "spark-b"], {
      ...near.deps,
      peer: counted,
    })
    expect(codes).toEqual([3])
    expect(capped.code).toBe(1)
    expect(near.told).toEqual([expect.stringContaining("j6rjgy-worker: refused a 4th removal")])
    expect(existsSync(far.wt)).toBe(true)
    expect(leftovers(far.deps)).toEqual([])
  })

  test("the far end refuses, its worktree kept, when no roster reaches it or the one that does will not parse, the peer's own never standing in alone", async () => {
    const far = canaryRepo()
    for (const roster of ["", "not json", JSON.stringify({ rows: [] })]) {
      const { code, err } = await (async () => {
        const said: string[] = []
        const { error } = console
        console.error = (line: string) => void said.push(line)
        try {
          return {
            code: await runRmPeerMove(
              ["--session", "j6rjgy-worker", "--worktree", far.wt],
              roster,
              far.deps,
            ),
            err: said,
          }
        } finally {
          console.error = error
        }
      })()
      expect(code).toBe(1)
      expect(err).toEqual([
        "playground: no roster reached the peer from the roster's machine, so no worktree is removed",
      ])
      expect(existsSync(far.wt)).toBe(true)
      expect(leftovers(far.deps)).toEqual([])
    }
  })
})

// PG-4051: an ended peer session's scratch goes from the roster's machine too, since this machine's roster is the one that names the peer a worker ran on, and it is read at the call.
describe("rm <path> --peer", () => {
  const TARGET = "owner@peer"
  const AT = { machine: TARGET, name: "abc123-worker", status: "ended" }
  // Two made-up machines: the one that holds the roster, and a peer whose far end runs in this process in place of the ssh, with its scratch folder for abc123-worker.
  const pair = (rows: object[], own?: object[]) => {
    const near = machine()
    const far = machine()
    writeFileSync(join(near.deps.data, "roster.json"), JSON.stringify({ agents: rows }))
    const farRoster = join(far.deps.data, "roster.json")
    if (own) writeFileSync(farRoster, JSON.stringify({ agents: own }))
    else rmSync(farRoster, { force: true })
    let calls = 0
    const peer: RmDeps["peer"] = async (_machine, command, stdin) => {
      calls++
      const words = [...command.matchAll(/'((?:[^']|'\\'')*)'/g)].map((m) => m[1]!)
      const out: string[] = []
      const { error, log } = console
      console.error = (line: string) => void out.push(line)
      console.log = (line: string) => void out.push(line)
      try {
        return { code: await runRmPeerMove(words, stdin ?? "", far.deps), out: out.join("\n") }
      } finally {
        console.error = error
        console.log = log
      }
    }
    const pad = (dir: string, name = "abc123-worker") => {
      const at = join(far.deps.data, dir, name)
      mkdirSync(join(at, "clone"), { recursive: true })
      writeFileSync(join(at, "clone", "file"), "x")
      return at
    }
    const run = (path: string, target: string | undefined = TARGET) =>
      rmTold([path, "--peer", "spark-b"], { ...near.deps, peer, peerTarget: async () => target })
    return { calls: () => calls, far, near, pad, peer, run }
  }

  test.each(["scratch", "scratchpad"])(
    "keeps a live session's %s folder on the peer, and moves it to the peer's trash once its row has ended",
    async (dir) => {
      const { far, near, pad, run } = pair([{ ...AT, status: "working" }])
      const at = pad(dir)
      const held = await run(at)
      expect(held.code).toBe(1)
      expect(held.err).toEqual([
        `playground: spark-b: ${at} is held by abc123-worker, which the roster lists as working`,
      ])
      expect(existsSync(at)).toBe(true)
      expect(near.told).toEqual([])

      writeFileSync(join(near.deps.data, "roster.json"), JSON.stringify({ agents: [AT] }))
      const moved = await run(at)
      expect(moved.code).toBe(0)
      expect(moved.out.join("\n")).toContain("Moved to the trash as ")
      expect(existsSync(at)).toBe(false)
      expect(listTrash(join(far.deps.data, "trash")).map((entry) => entry.path)).toEqual([at])
      expect(listTrash(join(near.deps.data, "trash"))).toEqual([])
      expect(readdirSync(far.deps.data).filter((n) => n.startsWith("rm-peer-roster-"))).toEqual([])
    },
  )

  test("takes the folder written with a trailing slash, as the docs write it", async () => {
    const { pad, run } = pair([AT])
    const at = pad("scratch")
    expect((await run(`${at}/`)).code).toBe(0)
    expect(existsSync(at)).toBe(false)
  })

  test("a checker the peer started goes by its ended row in the peer's own roster", async () => {
    const { pad, run } = pair([], [{ name: "x7y8z9-reviewer", status: "ended" }])
    const at = pad("scratchpad", "x7y8z9-reviewer")
    expect((await run(at)).code).toBe(0)
    expect(existsSync(at)).toBe(false)
  })

  test.each([
    ["no row in either roster, as one started since", [], []],
    [
      "a live row in the peer's own roster beside the ended one here",
      [AT],
      [{ ...AT, machine: undefined, status: "starting" }],
    ],
    [
      "a live row of the same id",
      [AT, { machine: TARGET, name: "abc123-worker-2", status: "working" }],
      [],
    ],
    ["a parked row", [{ ...AT, status: "parked" }], []],
    ["a peer's own row that names another machine", [], [{ ...AT, machine: "owner@third" }]],
  ])("keeps a session's folder with %s", async (_why, rows, own) => {
    const { near, pad, run } = pair(rows, own)
    const at = pad("scratch")
    const { code, err } = await run(at)
    expect(code).toBe(1)
    expect(err.join("\n")).toContain("spark-b: ")
    expect(existsSync(at)).toBe(true)
    expect(near.told).toEqual([])
  })

  test("keeps an ended session's folder on the peer while a process there uses it", async () => {
    const { far, near, pad, run } = pair([AT])
    const at = pad("scratch")
    far.deps.procs = () => [{ command: "bun serve.ts", cwd: at, pid: 4_194_305, sockets: [] }]
    const { code, err } = await run(at)
    expect(code).toBe(1)
    expect(err).toEqual([
      `playground: spark-b: ${at} is held by pid 4194305 (bun serve.ts) working in ${at}`,
    ])
    expect(existsSync(at)).toBe(true)
    expect(near.told).toEqual([])
  })

  test.each([
    ["on another machine", { ...AT, machine: "owner@third" }],
    ["on this machine", { name: AT.name, status: "ended" }],
  ])(
    "keeps the folder of a session whose row says it ran %s, and sends no ssh",
    async (_w, row) => {
      const { calls, pad, run } = pair([row])
      const at = pad("scratch")
      const { code, err } = await run(at)
      expect(code).toBe(1)
      expect(err.join("\n")).toContain("not on spark-b")
      expect(calls()).toBe(0)
      expect(existsSync(at)).toBe(true)
    },
  )

  test("sends no ssh for a peer the cluster does not name", async () => {
    const { calls, near, pad, peer } = pair([AT])
    const at = pad("scratch")
    const { code } = await rmTold([at, "--peer", "spark-z"], {
      ...near.deps,
      peer,
      peerTarget: async () => undefined,
    })
    expect(code).toBe(1)
    expect(calls()).toBe(0)
    expect(existsSync(at)).toBe(true)
  })

  test("the far end refuses every path but a real folder directly in its scratch/ or scratchpad/", async () => {
    const { far, near, pad, run } = pair([AT])
    const { data, home } = far.deps
    const at = pad("scratch")
    const elsewhere = join(home, "abc123-worker")
    mkdirSync(elsewhere)
    const beside = join(data, "previews", "abc123-worker")
    mkdirSync(beside, { recursive: true })
    const linked = join(data, "scratchpad", "abc123-worker")
    mkdirSync(join(data, "scratchpad"), { recursive: true })
    symlinkSync(elsewhere, linked)
    const paths = [
      elsewhere,
      beside,
      linked,
      join(at, "clone"),
      `${data}/scratch/../scratch/abc123-worker`,
      `${data}/scratch/abc123-worker/../abc123-worker`,
      "scratch/abc123-worker",
      join(data, "scratch"),
      join(data, "scratch", "abc123-gone"),
    ]
    for (const path of paths) {
      const { code, err } = await run(path)
      expect([path, code]).toEqual([path, 1])
      expect(err.join("\n")).toContain("so it stays")
    }
    expect(existsSync(join(at, "clone", "file"))).toBe(true)
    expect(existsSync(elsewhere)).toBe(true)
    expect(existsSync(beside)).toBe(true)
    expect(near.told).toEqual([])
  })

  test("the far end refuses a scratch/ that is itself a symlink", async () => {
    const { far, run } = pair([AT])
    const real = join(far.deps.home, "elsewhere", "abc123-worker")
    mkdirSync(real, { recursive: true })
    symlinkSync(join(far.deps.home, "elsewhere"), join(far.deps.data, "scratch"))
    const { code } = await run(join(far.deps.data, "scratch", "abc123-worker"))
    expect(code).toBe(1)
    expect(existsSync(real)).toBe(true)
  })
})
