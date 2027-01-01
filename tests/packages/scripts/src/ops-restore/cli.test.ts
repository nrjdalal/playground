import { describe, expect, test } from "bun:test"
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { LIMITS } from "../../../../../packages/safe-delete/src"
import { run as realRun } from "../../../../../packages/scripts/src/ops-job/job"
import {
  missingGuards,
  originPath,
  restoreBeat,
  type Restore,
  SECOND_LOOK_MS,
  upkeepHeld,
} from "../../../../../packages/scripts/src/ops-restore/cli"
import type { Context } from "../../../../../packages/scripts/src/ops-tick/tick"

const GUARDS = ["no-stash", "no-env-dump"]
const T0 = new Date(Date.UTC(2026, 10, 7, 6, 0))
const later = (ms: number) => new Date(T0.getTime() + ms)

const git = async (cwd: string, ...args: string[]) => {
  const { code, out } = await realRun(["git", "-C", cwd, ...args])
  if (code !== 0) throw new Error(`git ${args.join(" ")}: ${out}`)
  return out
}

// A main checkout and the origin it was cloned from, each guard's bundle and a README committed on main, the Dashboard's checkout as a worktree of the main checkout (as this Mac's is), and an ops folder: git runs for real, while the install, link-skills.sh and ps answer as `answers` says, each recorded.
const machine = async (answers: Record<string, { code: number; out?: string }> = {}) => {
  const root = mkdtempSync(join(tmpdir(), "ops-restore-"))
  const origin = join(root, "origin")
  mkdirSync(join(origin, "scripts", "hooks", "bundled"), { recursive: true })
  for (const name of GUARDS)
    writeFileSync(join(origin, "scripts", "hooks", "bundled", `${name}.js`), "")
  writeFileSync(join(origin, "README.md"), "origin\n")
  await git(root, "init", "-q", "-b", "main", origin)
  await git(origin, "add", "-A")
  await git(origin, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "guards")
  const main = join(root, "main")
  await git(root, "clone", "-q", origin, main)
  const self = join(root, "self")
  await git(main, "worktree", "add", "-q", "-b", "desk", self)
  const ops = join(root, "ops")
  mkdirSync(ops)
  const runs: string[] = []
  const sent: { text: string; to: string }[] = []
  const ctx = (now: Date): Context => ({
    now,
    ops,
    repo: self,
    run: async (argv, timeout, stdin) => {
      runs.push(argv.join(" "))
      const key = Object.keys(answers).find((k) => argv.join(" ").includes(k))
      if (key) return { code: answers[key]!.code, out: answers[key]!.out ?? "" }
      if (argv[0] === "git" || argv[0] === "env") return realRun(argv, timeout, stdin)
      return { code: 0, out: "" }
    },
    send: async (to, text) => {
      sent.push({ text, to })
      return true
    },
  })
  const wipe = () => rmSync(join(main, "scripts"), { force: true, recursive: true })
  return { ctx, main, ops, root, runs, sent, wipe }
}

const noUpkeep = async () => false
const DAY = 24 * 60 * 60_000
const seed = async (ops: string, state: Record<string, unknown>) => {
  mkdirSync(join(ops, "restore"), { recursive: true })
  await Bun.write(join(ops, "restore", "state.json"), JSON.stringify(state))
}

describe("ops-restore puts a lost main checkout back (#1354)", () => {
  test("a checkout with every guard keeps origin's URL and does nothing else", async () => {
    const m = await machine()
    await restoreBeat({ guards: GUARDS, main: m.main, upkeep: noUpkeep })(m.ctx(T0))
    expect(m.runs).toEqual([
      `env GIT_CEILING_DIRECTORIES=${m.root} git -C ${m.main} remote get-url origin`,
    ])
    expect((await Bun.file(originPath(m.ops)).text()).trim()).toBe(join(m.root, "origin"))
    expect(existsSync(join(m.ops, "restore", "state.json"))).toBe(false)
  })

  test("with its .git gone but the guards present, it keeps the URL it had, never a parent repository's", async () => {
    const m = await machine()
    const beat = restoreBeat({ guards: GUARDS, main: m.main, upkeep: noUpkeep })
    await beat(m.ctx(T0))
    await git(m.root, "init", "-q")
    await git(m.root, "remote", "add", "origin", "https://example.invalid/dotfiles.git")
    rmSync(join(m.main, ".git"), { force: true, recursive: true })
    expect((await git(m.main, "remote", "get-url", "origin")).trim()).toBe(
      "https://example.invalid/dotfiles.git",
    )
    await beat(m.ctx(later(300_000)))
    expect((await Bun.file(originPath(m.ops)).text()).trim()).toBe(join(m.root, "origin"))
  })

  test("with its .git broken but the guards present, it keeps the URL it had, never a parent repository's", async () => {
    const m = await machine()
    const beat = restoreBeat({ guards: GUARDS, main: m.main, upkeep: noUpkeep })
    await beat(m.ctx(T0))
    await git(m.root, "init", "-q")
    await git(m.root, "remote", "add", "origin", "https://example.invalid/dotfiles.git")
    rmSync(join(m.main, ".git", "HEAD"))
    expect((await git(m.main, "remote", "get-url", "origin")).trim()).toBe(
      "https://example.invalid/dotfiles.git",
    )
    await beat(m.ctx(later(300_000)))
    expect((await Bun.file(originPath(m.ops)).text()).trim()).toBe(join(m.root, "origin"))
  })

  test("one guard gone reads in the singular", async () => {
    const m = await machine({ "bun install": { code: 1, out: "error: x\n" } })
    rmSync(join(m.main, "scripts", "hooks", "bundled", "no-stash.js"))
    const beat = restoreBeat({ guards: GUARDS, main: m.main, upkeep: noUpkeep })
    await beat(m.ctx(T0))
    await beat(m.ctx(later(300_000)))
    expect(m.sent[0]!.text).toContain("1 guard was gone from")
  })

  test("a guard gone on one look only is recorded, and nothing runs", async () => {
    const m = await machine()
    m.wipe()
    expect(missingGuards(m.main, GUARDS)).toEqual(GUARDS)
    const beat = restoreBeat({ guards: GUARDS, main: m.main, upkeep: noUpkeep })
    await beat(m.ctx(T0))
    await beat(m.ctx(later(SECOND_LOOK_MS - 10_000)))
    expect(m.runs).toEqual([])
    expect(m.sent).toEqual([])
  })

  test("gone on two looks 5 minutes apart, it restores, names what the checkout held, installs and links", async () => {
    const m = await machine()
    m.wipe()
    writeFileSync(join(m.main, "stray.txt"), "")
    const beat = restoreBeat({ guards: GUARDS, main: m.main, upkeep: noUpkeep })
    await beat(m.ctx(T0))
    await beat(m.ctx(later(300_000)))
    expect(missingGuards(m.main, GUARDS)).toEqual([])
    expect(m.runs.some((r) => r.endsWith("checkout HEAD -- ."))).toBe(true)
    expect(m.runs.some((r) => r.includes("run-slot.sh ops-restore -- bun install --cwd"))).toBe(
      true,
    )
    expect(m.runs.some((r) => r.endsWith("scripts/link-skills.sh"))).toBe(true)
    expect(m.sent.map((s) => s.to)).toEqual(["ops", "dispatcher"])
    expect(m.sent[0]!.text).toContain("had 2 files deleted and also held ?? stray.txt")
    expect(m.sent[0]!.text).toContain("2 guards were gone from")
    expect(m.sent[0]!.text).toContain("on looks 5 minutes from the first to the last")
    expect(m.sent[0]!.text).toContain("every guard's script is back")
    const kept = readdirSync(join(m.ops, "restore")).filter((f) => f.startsWith("status-"))
    expect(kept).toHaveLength(1)
    expect(m.sent[0]!.text).toContain(`git status in ${join(m.ops, "restore", kept[0]!)}`)
    expect(existsSync(join(m.ops, "restore", "state.json"))).toBe(false)
  })

  test("a loss already staged in the index is put back from HEAD and counted as deleted", async () => {
    const m = await machine()
    await git(m.main, "rm", "-rq", "scripts")
    const beat = restoreBeat({ guards: GUARDS, main: m.main, upkeep: noUpkeep })
    await beat(m.ctx(T0))
    await beat(m.ctx(later(300_000)))
    expect(missingGuards(m.main, GUARDS)).toEqual([])
    expect(m.sent[0]!.text).toContain("had 2 files deleted and nothing else")
  })

  test("a git status that fails stops the restore before anything is thrown away", async () => {
    const m = await machine({
      "status --porcelain": { code: 128, out: "fatal: index file corrupt\n" },
    })
    m.wipe()
    const beat = restoreBeat({ guards: GUARDS, main: m.main, upkeep: noUpkeep })
    await beat(m.ctx(T0))
    await beat(m.ctx(later(300_000)))
    expect(m.sent[0]!.text).toContain("stopped at git status: fatal: index file corrupt")
    expect(m.runs.some((r) => r.includes("checkout"))).toBe(false)
    expect(missingGuards(m.main, GUARDS)).toEqual(GUARDS)
  })

  test("with its .git gone too, which breaks the Dashboard's worktree, it restores in place from the URL a healthy look kept, keeping what differed from origin", async () => {
    const m = await machine()
    const beat = restoreBeat({ guards: GUARDS, main: m.main, upkeep: noUpkeep })
    await beat(m.ctx(T0))
    m.wipe()
    writeFileSync(join(m.main, "README.md"), "changed\n")
    rmSync(join(m.main, ".git"), { force: true, recursive: true })
    await beat(m.ctx(later(60_000)))
    await beat(m.ctx(later(360_000)))
    expect(missingGuards(m.main, GUARDS)).toEqual([])
    expect(await git(m.main, "rev-parse", "--abbrev-ref", "HEAD")).toBe("main\n")
    expect(m.runs.some((r) => r.endsWith("read-tree origin/main"))).toBe(true)
    expect(m.sent[0]!.text).toContain("had no .git and was restored in place")
    expect(m.sent[0]!.text).toContain(
      "against origin/main it had 2 files deleted and also held AM README.md",
    )
    expect(m.sent[0]!.text).toContain("has lost its link to it")
    const kept = readdirSync(join(m.ops, "restore")).filter((f) => f.startsWith("status-"))
    expect(kept).toHaveLength(1)
    const status = join(m.ops, "restore", kept[0]!)
    expect(m.sent[0]!.text).toContain(`git status in ${status}`)
    expect(await Bun.file(status).text()).toContain("AM README.md")
  })

  test("with its .git gone and no URL kept, it stops at reading origin's URL and says where it looked", async () => {
    const m = await machine()
    m.wipe()
    rmSync(join(m.main, ".git"), { force: true, recursive: true })
    const beat = restoreBeat({ guards: GUARDS, main: m.main, upkeep: noUpkeep })
    await beat(m.ctx(T0))
    await beat(m.ctx(later(300_000)))
    expect(m.sent[0]!.text).toContain(
      `stopped at reading origin's URL: none kept in ${originPath(m.ops)}`,
    )
    expect(m.sent[0]!.text).toContain("The guards are still gone, a true block")
    expect(m.sent[0]!.text).toContain("true-block route")
  })

  test("a stop after the checkout brought the guards back says nothing runs again and leaves the rest to Ops", async () => {
    const m = await machine({ "bun install": { code: 1, out: "error: lockfile had changes\n" } })
    m.wipe()
    const beat = restoreBeat({ guards: GUARDS, main: m.main, upkeep: noUpkeep })
    await beat(m.ctx(T0))
    await beat(m.ctx(later(300_000)))
    expect(m.sent[0]!.text).toContain("stopped at bun install: error: lockfile had changes")
    expect(m.sent[0]!.text).toContain(
      "The guards are back, so it runs nothing more: Ops finishes the rest by LIFECYCLE.md's steps.",
    )
    expect(m.sent[0]!.text).not.toContain("true block")
  })

  test("a first look recorded a day ago starts the count again, so a passing gap is never acted on", async () => {
    const m = await machine()
    m.wipe()
    const old = new Date(T0.getTime() - DAY).toISOString()
    await seed(m.ops, { last: old, since: old })
    await restoreBeat({ guards: GUARDS, main: m.main, upkeep: noUpkeep })(m.ctx(T0))
    expect(m.runs).toEqual([])
    expect(await Bun.file(join(m.ops, "restore", "state.json")).json()).toEqual({
      last: T0.toISOString(),
      since: T0.toISOString(),
    })
  })

  test("a stopped restore stays stopped across a gap, until the guards are back", async () => {
    const m = await machine()
    m.wipe()
    const old = new Date(T0.getTime() - DAY).toISOString()
    await seed(m.ops, { failed: "git checkout HEAD -- .", last: old, since: old })
    const beat = restoreBeat({ guards: GUARDS, main: m.main, upkeep: noUpkeep })
    await beat(m.ctx(T0))
    await beat(m.ctx(later(300_000)))
    expect(m.runs).toEqual([])
    expect(m.sent).toEqual([])
  })

  test("reads the guard list at each beat when given a reader", async () => {
    const m = await machine()
    m.wipe()
    let reads = 0
    const guards = async () => {
      reads++
      return GUARDS
    }
    const beat = restoreBeat({ guards, main: m.main, upkeep: noUpkeep })
    await beat(m.ctx(T0))
    await beat(m.ctx(later(60_000)))
    expect(reads).toBe(2)
  })

  test("while upkeep holds the main checkout, it waits", async () => {
    const m = await machine()
    m.wipe()
    const beat = restoreBeat({ guards: GUARDS, main: m.main, upkeep: async () => true })
    await beat(m.ctx(T0))
    await beat(m.ctx(later(300_000)))
    expect(m.runs).toEqual([])
    expect(missingGuards(m.main, GUARDS)).toEqual(GUARDS)
  })

  test("looks in a row count from the last look, so a restore held by upkeep for two looks acts on the fourth, 15 minutes after the first", async () => {
    const m = await machine()
    m.wipe()
    let held = 2
    const beat = restoreBeat({ guards: GUARDS, main: m.main, upkeep: async () => held-- > 0 })
    for (const at of [0, 300_000, 600_000]) await beat(m.ctx(later(at)))
    expect(missingGuards(m.main, GUARDS)).toEqual(GUARDS)
    await beat(m.ctx(later(900_000)))
    expect(missingGuards(m.main, GUARDS)).toEqual([])
    expect(m.sent[0]!.text).toContain("on looks 15 minutes from the first to the last")
  })

  test("upkeep is a run slot whose holder runs playground update, read by its pid", async () => {
    const m = await machine({
      "ps -o command= -p 4242": {
        code: 0,
        out: "/bin/bash /x/scripts/ops/run-slot.sh ops -- bun /x/packages/scripts/src/playground/update.ts\n",
      },
    })
    expect(await upkeepHeld(m.ctx(T0))).toBe(false)
    writeFileSync(join(m.ops, "run-slot-2.holder"), "worker-a 4243 2026-11-07T06:00:00Z 1 medium\n")
    expect(await upkeepHeld(m.ctx(T0))).toBe(false)
    writeFileSync(join(m.ops, "run-slot.holder"), "ops 4242 2026-11-07T06:00:00Z 1 medium\n")
    expect(await upkeepHeld(m.ctx(T0))).toBe(true)
  })

  test("upkeep is also a holder running link-skills.sh or any bun install", async () => {
    const m = await machine({
      "ps -o command= -p 4244": { code: 0, out: "bash /x/scripts/link-skills.sh\n" },
      "ps -o command= -p 4245": { code: 0, out: "bun install --ignore-scripts\n" },
    })
    for (const pid of [4244, 4245]) {
      writeFileSync(join(m.ops, "run-slot.holder"), `ops ${pid} 2026-11-07T06:00:00Z 1 medium\n`)
      expect(await upkeepHeld(m.ctx(T0))).toBe(true)
    }
  })

  test("with no upkeep given, the beat reads the run slots' holders itself and waits on one running upkeep", async () => {
    const m = await machine({
      "ps -o command= -p 4242": { code: 0, out: "bun install --cwd /x\n" },
    })
    m.wipe()
    writeFileSync(join(m.ops, "run-slot.holder"), "ops 4242 2026-11-07T06:00:00Z 1 medium\n")
    const beat = restoreBeat({ guards: GUARDS, main: m.main })
    await beat(m.ctx(T0))
    await beat(m.ctx(later(300_000)))
    expect(m.runs).toEqual(["ps -o command= -p 4242"])
    expect(missingGuards(m.main, GUARDS)).toEqual(GUARDS)
  })

  test("a failed step is told once and not tried again until the guards are back", async () => {
    const m = await machine({
      "checkout HEAD -- .": { code: 1, out: "error: unable to unlink old 'x'\n" },
    })
    m.wipe()
    const beat = restoreBeat({ guards: GUARDS, main: m.main, upkeep: noUpkeep })
    await beat(m.ctx(T0))
    await beat(m.ctx(later(300_000)))
    expect(m.sent).toHaveLength(2)
    expect(m.sent[0]!.text).toContain(
      "stopped at git checkout HEAD -- .: error: unable to unlink old 'x'",
    )
    expect(m.sent[0]!.text).toContain(
      `Its git status before it began is in ${join(m.ops, "restore", "status-")}`,
    )
    const runs = m.runs.length
    await beat(m.ctx(later(600_000)))
    expect(m.runs).toHaveLength(runs)
    expect(m.sent).toHaveLength(2)
    await git(m.main, "checkout", "--", ".")
    await beat(m.ctx(later(900_000)))
    expect(existsSync(join(m.ops, "restore", "state.json"))).toBe(false)
  })
})

describe("ops-restore puts back a tracked file modified in the main checkout (#1840)", () => {
  const rootsOf = (m: { main: string; root: string }) => () => ({
    home: join(m.root, "home"),
    main: m.main,
    trash: join(m.root, "data", "trash"),
  })
  const logOf = async (ops: string) =>
    (
      await Bun.file(join(ops, "log", "ops-restore.log"))
        .text()
        .catch(() => "")
    )
      .split("\n")
      .filter(Boolean)
  const readme = (main: string) => readFileSync(join(main, "README.md"), "utf8")

  test("a file modified on two looks in a row comes back as HEAD's copy, its stray copy in the trash, with one log line", async () => {
    const m = await machine()
    writeFileSync(join(m.main, "README.md"), "stray\n")
    const beat = restoreBeat({ guards: GUARDS, main: m.main, roots: rootsOf(m), upkeep: noUpkeep })
    await beat(m.ctx(T0))
    expect(readme(m.main)).toBe("stray\n")
    await beat(m.ctx(later(300_000)))
    expect(readme(m.main)).toBe("origin\n")
    expect(await git(m.main, "status", "--porcelain")).toBe("")
    const lines = await logOf(m.ops)
    expect(lines).toHaveLength(1)
    expect(lines[0]).toContain("restored README.md from HEAD")
    const trashed = /in the trash at (.+) \(playground rm --restore /.exec(lines[0]!)![1]!
    expect(trashed.startsWith(realpathSync(join(m.root, "data", "trash")))).toBe(true)
    expect(readFileSync(trashed, "utf8")).toBe("stray\n")
  })

  test("a staged modification is put back from HEAD too", async () => {
    const m = await machine()
    writeFileSync(join(m.main, "README.md"), "stray\n")
    await git(m.main, "add", "README.md")
    const beat = restoreBeat({ guards: GUARDS, main: m.main, roots: rootsOf(m), upkeep: noUpkeep })
    await beat(m.ctx(T0))
    await beat(m.ctx(later(300_000)))
    expect(readme(m.main)).toBe("origin\n")
    expect(await git(m.main, "status", "--porcelain")).toBe("")
    expect(await logOf(m.ops)).toHaveLength(1)
  })

  test("a file modified on one look only is left as it is", async () => {
    const m = await machine()
    writeFileSync(join(m.main, "README.md"), "stray\n")
    const beat = restoreBeat({ guards: GUARDS, main: m.main, roots: rootsOf(m), upkeep: noUpkeep })
    await beat(m.ctx(T0))
    await beat(m.ctx(later(SECOND_LOOK_MS - 10_000)))
    expect(readme(m.main)).toBe("stray\n")
    expect(await logOf(m.ops)).toEqual([])
  })

  test("an untracked file and a staged add stay as they are", async () => {
    const m = await machine()
    writeFileSync(join(m.main, "new.txt"), "new\n")
    writeFileSync(join(m.main, "added.txt"), "added\n")
    await git(m.main, "add", "added.txt")
    writeFileSync(join(m.main, "again.txt"), "one\n")
    await git(m.main, "add", "again.txt")
    writeFileSync(join(m.main, "again.txt"), "two\n")
    writeFileSync(join(m.main, "later.txt"), "later\n")
    await git(m.main, "add", "-N", "later.txt")
    const beat = restoreBeat({ guards: GUARDS, main: m.main, roots: rootsOf(m), upkeep: noUpkeep })
    await beat(m.ctx(T0))
    await beat(m.ctx(later(300_000)))
    expect(await git(m.main, "status", "--porcelain")).toBe(
      "A  added.txt\nAM again.txt\n A later.txt\n?? new.txt\n",
    )
    expect(await logOf(m.ops)).toEqual([])
    expect(existsSync(join(m.root, "data", "trash"))).toBe(false)
  })

  const WHO = ["-c", "user.name=t", "-c", "user.email=t@t"]
  const statusOf = (main: string) =>
    git(main, "status", "--porcelain", "--untracked-files=no", "--no-renames")
  const link = (main: string, to: string, name = "README.md") => {
    rmSync(join(main, name))
    symlinkSync(to, join(main, name))
  }
  const trashedAt = (line: string) =>
    /in the trash at (.+) \(playground rm --restore /.exec(line)![1]!

  for (const code of [" T", "T "])
    test(`a file whose type changed (${JSON.stringify(code)}) comes back as HEAD's copy`, async () => {
      const m = await machine()
      link(m.main, "scripts")
      if (code === "T ") await git(m.main, "add", "README.md")
      expect(await statusOf(m.main)).toBe(`${code} README.md\n`)
      const beat = restoreBeat({
        guards: GUARDS,
        main: m.main,
        roots: rootsOf(m),
        upkeep: noUpkeep,
      })
      await beat(m.ctx(T0))
      expect(await statusOf(m.main)).toBe(`${code} README.md\n`)
      await beat(m.ctx(later(300_000)))
      expect(lstatSync(join(m.main, "README.md")).isFile()).toBe(true)
      expect(readme(m.main)).toBe("origin\n")
      expect(await git(m.main, "status", "--porcelain")).toBe("")
      expect(await logOf(m.ops)).toEqual([expect.stringContaining("restored README.md from HEAD")])
    })

  const twiceChanged = async (m: { main: string }, code: string) => {
    if (code[0] === "T") link(m.main, "staged-target")
    else writeFileSync(join(m.main, "README.md"), "staged\n")
    await git(m.main, "add", "README.md")
    rmSync(join(m.main, "README.md"))
    if (code === "MT") symlinkSync("disk-target", join(m.main, "README.md"))
    else writeFileSync(join(m.main, "README.md"), "disk\n")
    expect(await statusOf(m.main)).toBe(`${code} README.md\n`)
  }
  for (const code of ["MM", "MT", "TT"])
    test(`a file staged and then changed again (${code}) comes back, both of its copies in the trash`, async () => {
      const m = await machine()
      await twiceChanged(m, code)
      const beat = restoreBeat({
        guards: GUARDS,
        main: m.main,
        roots: rootsOf(m),
        upkeep: noUpkeep,
      })
      await beat(m.ctx(T0))
      await beat(m.ctx(later(300_000)))
      expect(readme(m.main)).toBe("origin\n")
      expect(await git(m.main, "status", "--porcelain")).toBe("")
      const lines = await logOf(m.ops)
      expect(lines).toHaveLength(1)
      const [, disk, staged] = /in the trash at (\S+), its staged one at (\S+) \(/.exec(lines[0]!)!
      if (code === "MT") expect(readlinkSync(disk!)).toBe("disk-target")
      else expect(readFileSync(disk!, "utf8")).toBe("disk\n")
      if (code === "TT") expect(readlinkSync(staged!)).toBe("staged-target")
      else expect(readFileSync(staged!, "utf8")).toBe("staged\n")
    })

  test("a staged copy git cannot write ends the look, the file as it is", async () => {
    const m = await machine({ "checkout-index": { code: 1, out: "error: no space\n" } })
    await twiceChanged(m, "MM")
    const beat = restoreBeat({ guards: GUARDS, main: m.main, roots: rootsOf(m), upkeep: noUpkeep })
    await beat(m.ctx(T0))
    await expect(beat(m.ctx(later(300_000)))).rejects.toThrow(
      "git could not copy the staged versions: error: no space",
    )
    expect(await statusOf(m.main)).toBe("MM README.md\n")
    expect(readme(m.main)).toBe("disk\n")
  })

  for (const what of ["git cannot write", "the trash refuses"])
    test(`copies ${what} leave no folder at any look, and the next good look puts a link back`, async () => {
      const answers: Parameters<typeof machine>[0] = {}
      const m = await machine(answers)
      await twiceChanged(m, "MT")
      const folders = () => readdirSync(join(m.root, "data", "scratch", "ops-restore"))
      const beat = restoreBeat({
        guards: GUARDS,
        main: m.main,
        roots: rootsOf(m),
        upkeep: noUpkeep,
      })
      await beat(m.ctx(T0))
      if (what === "git cannot write") answers["checkout-index"] = { code: 1, out: "no space\n" }
      else {
        // the trash takes so many moves a minute, and these fill it until a minute after the last failed look
        const last = later(900_000).toISOString()
        const batch = `${last.replace(/[-:]|\.\d{3}/g, "")}-ops-restore`
        const full = `${JSON.stringify({ at: last })}\n`.repeat(LIMITS.perMinute)
        await Bun.write(join(m.root, "data", "trash", batch, "manifest.jsonl"), full)
      }
      for (const at of [1, 2, 3]) {
        await beat(m.ctx(later(at * 300_000))).catch(() => {})
        expect(folders()).toEqual([])
      }
      expect(await statusOf(m.main)).toBe("MT README.md\n")
      delete answers["checkout-index"]
      await beat(m.ctx(later(1_200_000)))
      expect(readme(m.main)).toBe("origin\n")
      expect(folders()).toEqual([])
      expect((await logOf(m.ops)).at(-1)).toContain("restored README.md from HEAD; its stray copy")
    })

  for (const what of ["a pipe in a file's place", "a file the job cannot read"])
    test(`${what} stays as it is with one log line, and the other files come back`, async () => {
      const m = await machine()
      const path = join(m.main, "README.md")
      if (what === "a pipe in a file's place") {
        rmSync(path)
        await realRun(["mkfifo", path])
      } else {
        writeFileSync(path, "stray words\n")
        chmodSync(path, 0)
      }
      const guard = join(m.main, "scripts/hooks/bundled/no-stash.js")
      writeFileSync(guard, "stray\n")
      const beat = restoreBeat({
        guards: GUARDS,
        main: m.main,
        roots: rootsOf(m),
        upkeep: noUpkeep,
      })
      for (const at of [0, 300_000, 600_000]) await beat(m.ctx(later(at)))
      expect(readFileSync(guard, "utf8")).toBe("")
      expect(await statusOf(m.main)).toBe(" M README.md\n")
      expect((await logOf(m.ops)).toSorted()).toEqual([
        expect.stringMatching(/ left README\.md \(M\) as it is$/),
        expect.stringContaining("restored scripts/hooks/bundled/no-stash.js from HEAD"),
      ])
    })

  test("a look whose git status fails changes nothing, and the next names no file twice", async () => {
    const m = await machine()
    rmSync(join(m.main, "README.md"))
    const beat = restoreBeat({ guards: GUARDS, main: m.main, roots: rootsOf(m), upkeep: noUpkeep })
    for (const at of [0, 300_000]) await beat(m.ctx(later(at)))
    const index = join(m.main, ".git", "index")
    const kept = readFileSync(index)
    writeFileSync(index, "damaged")
    await beat(m.ctx(later(600_000)))
    writeFileSync(index, kept)
    for (const at of [900_000, 1_200_000]) await beat(m.ctx(later(at)))
    expect(await logOf(m.ops)).toEqual([expect.stringContaining("left README.md (D) as it is")])
  })

  for (const what of ["a file", "a folder", "nothing"])
    test(`a link to ${what} goes to the trash itself, and what it names stays as it is`, async () => {
      const m = await machine()
      const target = join(m.root, "target")
      if (what === "a file") writeFileSync(target, "kept\n")
      if (what === "a folder") {
        mkdirSync(target)
        writeFileSync(join(target, "note.md"), "kept\n")
      }
      link(m.main, target)
      const beat = restoreBeat({
        guards: GUARDS,
        main: m.main,
        roots: rootsOf(m),
        upkeep: noUpkeep,
      })
      await beat(m.ctx(T0))
      await beat(m.ctx(later(300_000)))
      expect(readme(m.main)).toBe("origin\n")
      const lines = await logOf(m.ops)
      expect(lines).toHaveLength(1)
      const trashed = trashedAt(lines[0]!)
      expect(lstatSync(trashed).isSymbolicLink()).toBe(true)
      expect(readlinkSync(trashed)).toBe(target)
      if (what === "a file") expect(readFileSync(target, "utf8")).toBe("kept\n")
      if (what === "a folder") {
        expect(readdirSync(target)).toEqual(["note.md"])
        expect(readFileSync(join(target, "note.md"), "utf8")).toBe("kept\n")
      }
      if (what === "nothing") expect(existsSync(target)).toBe(false)
    })

  test("a link that became a file comes back as the link, the file in the trash", async () => {
    const m = await machine()
    symlinkSync("README.md", join(m.main, "GUIDE.md"))
    await git(m.main, "add", "GUIDE.md")
    await git(m.main, ...WHO, "commit", "-qm", "a link")
    rmSync(join(m.main, "GUIDE.md"))
    writeFileSync(join(m.main, "GUIDE.md"), "stray\n")
    const beat = restoreBeat({ guards: GUARDS, main: m.main, roots: rootsOf(m), upkeep: noUpkeep })
    await beat(m.ctx(T0))
    await beat(m.ctx(later(300_000)))
    expect(readlinkSync(join(m.main, "GUIDE.md"))).toBe("README.md")
    const lines = await logOf(m.ops)
    expect(lines).toHaveLength(1)
    expect(readFileSync(trashedAt(lines[0]!), "utf8")).toBe("stray\n")
  })

  for (const staged of [false, true])
    test(`a file that became a repository of its own${staged ? ", staged," : ""} stays as it is with one log line, and the other files come back`, async () => {
      const m = await machine()
      const guard = join(m.main, "scripts/hooks/bundled/no-stash.js")
      writeFileSync(guard, "stray\n")
      const own = join(m.main, "README.md")
      rmSync(own)
      await git(m.root, "init", "-q", own)
      writeFileSync(join(own, "note.md"), "one\n")
      await git(own, "add", "-A")
      await git(own, ...WHO, "commit", "-qm", "one")
      if (staged) await git(m.main, "add", "README.md")
      writeFileSync(join(own, "note.md"), "work\n")
      expect(await statusOf(m.main)).toContain(`${staged ? "TM" : " T"} README.md\n`)
      const beat = restoreBeat({
        guards: GUARDS,
        main: m.main,
        roots: rootsOf(m),
        upkeep: noUpkeep,
      })
      await beat(m.ctx(T0))
      await beat(m.ctx(later(300_000)))
      expect(readFileSync(guard, "utf8")).toBe("")
      expect(readFileSync(join(own, "note.md"), "utf8")).toBe("work\n")
      expect((await logOf(m.ops)).toSorted()).toEqual([
        expect.stringContaining(`left README.md (${staged ? "TM" : "T"}) as it is`),
        expect.stringContaining("restored scripts/hooks/bundled/no-stash.js from HEAD"),
      ])
    })

  test("a deleted, a renamed and a conflicted file stay as they are, named once in one log line", async () => {
    const m = await machine()
    for (const name of ["gone.md", "old.md"])
      writeFileSync(join(m.main, name), `${name} `.repeat(20))
    await git(m.main, "add", "-A")
    await git(m.main, ...WHO, "commit", "-qm", "more files")
    await git(m.main, "checkout", "-qb", "other")
    for (const name of ["README.md", "both.md"]) writeFileSync(join(m.main, name), "theirs\n")
    await git(m.main, "add", "both.md")
    await git(m.main, ...WHO, "commit", "-qam", "theirs")
    await git(m.main, "checkout", "-q", "main")
    for (const name of ["README.md", "both.md"]) writeFileSync(join(m.main, name), "ours\n")
    await git(m.main, "add", "both.md")
    await git(m.main, ...WHO, "commit", "-qam", "ours")
    await realRun(["git", "-C", m.main, ...WHO, "merge", "-q", "other"])
    rmSync(join(m.main, "gone.md"))
    renameSync(join(m.main, "old.md"), join(m.main, "new.md"))
    await git(m.main, "add", "old.md", "new.md")
    const before = await git(m.main, "status", "--porcelain")
    const beat = restoreBeat({ guards: GUARDS, main: m.main, roots: rootsOf(m), upkeep: noUpkeep })
    await beat(m.ctx(T0))
    expect(await logOf(m.ops)).toEqual([])
    const line = `${later(300_000).toISOString()} left README.md (UU), both.md (AA), gone.md (D), old.md (D) as they are`
    for (const at of [300_000, 600_000, DAY, DAY + 300_000]) {
      await beat(m.ctx(later(at)))
      expect(await logOf(m.ops)).toEqual([line])
    }
    expect(await git(m.main, "status", "--porcelain")).toBe(before)
    expect(existsSync(join(m.root, "data"))).toBe(false)
    rmSync(join(m.main, "scripts/hooks/bundled/no-stash.js"))
    writeFileSync(join(m.main, "scripts/hooks/no-stash.ts"), "")
    for (const at of [600_000, 900_000, 1_200_000]) await beat(m.ctx(later(DAY + at)))
    expect((await logOf(m.ops)).slice(1)).toEqual([
      `${later(DAY + 900_000).toISOString()} left scripts/hooks/bundled/no-stash.js (D) as it is`,
    ])
  })

  test("a file gone by the time the look reads it waits for the next look, and the other files come back", async () => {
    const m = await machine()
    writeFileSync(join(m.main, "README.md"), "stray\n")
    await git(m.main, "add", "README.md")
    // git then reads the file as staged alone, with nothing on disk
    await git(m.main, "update-index", "--skip-worktree", "README.md")
    rmSync(join(m.main, "README.md"))
    const guard = join(m.main, "scripts/hooks/bundled/no-stash.js")
    writeFileSync(guard, "stray\n")
    expect(await statusOf(m.main)).toBe("M  README.md\n M scripts/hooks/bundled/no-stash.js\n")
    const beat = restoreBeat({ guards: GUARDS, main: m.main, roots: rootsOf(m), upkeep: noUpkeep })
    await beat(m.ctx(T0))
    await beat(m.ctx(later(300_000)))
    expect(readFileSync(guard, "utf8")).toBe("")
    expect(await logOf(m.ops)).toEqual([
      expect.stringContaining("restored scripts/hooks/bundled/no-stash.js from HEAD"),
    ])
  })

  test("a file that comes back and goes again is named again", async () => {
    const m = await machine()
    // one more file stays gone all the while
    rmSync(join(m.main, "scripts/hooks/bundled/no-stash.js"))
    writeFileSync(join(m.main, "scripts/hooks/no-stash.ts"), "")
    const beat = restoreBeat({ guards: GUARDS, main: m.main, roots: rootsOf(m), upkeep: noUpkeep })
    for (const at of [0, 900_000]) {
      rmSync(join(m.main, "README.md"))
      await beat(m.ctx(later(at)))
      await beat(m.ctx(later(at + 300_000)))
      await git(m.main, "checkout", "README.md")
      await beat(m.ctx(later(at + 600_000)))
    }
    expect(await logOf(m.ops)).toEqual([
      expect.stringContaining("left README.md (D), scripts/hooks/bundled/no-stash.js (D) as they"),
      expect.stringContaining("left README.md (D) as it is"),
    ])
  })

  test("a look names the first 20 files it leaves as they are, and counts the rest", async () => {
    for (const count of [20, 23]) {
      const m = await machine()
      mkdirSync(join(m.main, "docs"))
      const names = Array.from({ length: count }, (_, i) => `docs/${String(i).padStart(2, "0")}.md`)
      for (const name of names) writeFileSync(join(m.main, name), name)
      await git(m.main, "add", "-A")
      await git(m.main, ...WHO, "commit", "-qm", "docs")
      rmSync(join(m.main, "docs"), { recursive: true })
      const beat = restoreBeat({
        guards: GUARDS,
        main: m.main,
        roots: rootsOf(m),
        upkeep: noUpkeep,
      })
      for (const at of [0, 300_000, 600_000]) await beat(m.ctx(later(at)))
      const first = names.slice(0, 20).map((name) => `${name} (D)`)
      const more = count > 20 ? " and 3 more" : ""
      expect(await logOf(m.ops)).toEqual([
        `${later(300_000).toISOString()} left ${first.join(", ")}${more} as they are`,
      ])
    }
  })

  test("while upkeep holds the main checkout, a deleted file has no log line, and gets it after", async () => {
    const m = await machine()
    rmSync(join(m.main, "README.md"))
    let held = true
    const beat = restoreBeat({
      guards: GUARDS,
      main: m.main,
      roots: rootsOf(m),
      upkeep: async () => held,
    })
    await beat(m.ctx(T0))
    await beat(m.ctx(later(300_000)))
    expect(await logOf(m.ops)).toEqual([])
    held = false
    await beat(m.ctx(later(600_000)))
    expect(await logOf(m.ops)).toEqual([expect.stringContaining("left README.md (D) as it is")])
  })

  test("a deleted file made again waits for its own two looks", async () => {
    const m = await machine()
    const beat = restoreBeat({ guards: GUARDS, main: m.main, roots: rootsOf(m), upkeep: noUpkeep })
    rmSync(join(m.main, "README.md"))
    for (const at of [0, 300_000]) await beat(m.ctx(later(at)))
    writeFileSync(join(m.main, "README.md"), "made again\n")
    await beat(m.ctx(later(600_000)))
    expect(readme(m.main)).toBe("made again\n")
    await beat(m.ctx(later(900_000)))
    expect(readme(m.main)).toBe("origin\n")
  })

  test("a conflict settled and staged waits for its own two looks", async () => {
    const m = await machine()
    await git(m.main, "checkout", "-qb", "other")
    writeFileSync(join(m.main, "README.md"), "theirs\n")
    await git(m.main, ...WHO, "commit", "-qam", "theirs")
    await git(m.main, "checkout", "-q", "main")
    writeFileSync(join(m.main, "README.md"), "ours\n")
    await git(m.main, ...WHO, "commit", "-qam", "ours")
    await realRun(["git", "-C", m.main, ...WHO, "merge", "-q", "other"])
    const beat = restoreBeat({ guards: GUARDS, main: m.main, roots: rootsOf(m), upkeep: noUpkeep })
    for (const at of [0, 300_000]) await beat(m.ctx(later(at)))
    writeFileSync(join(m.main, "README.md"), "settled\n")
    await git(m.main, "add", "README.md")
    await beat(m.ctx(later(600_000)))
    expect(readme(m.main)).toBe("settled\n")
    await beat(m.ctx(later(900_000)))
    expect(readme(m.main)).toBe("ours\n")
  })

  test("a changed file that is deleted waits for its own two looks before its line", async () => {
    const m = await machine()
    const beat = restoreBeat({ guards: GUARDS, main: m.main, roots: rootsOf(m), upkeep: noUpkeep })
    writeFileSync(join(m.main, "README.md"), "stray\n")
    await beat(m.ctx(T0))
    rmSync(join(m.main, "README.md"))
    await beat(m.ctx(later(300_000)))
    expect(await logOf(m.ops)).toEqual([])
    await beat(m.ctx(later(600_000)))
    expect(await logOf(m.ops)).toEqual([
      `${later(600_000).toISOString()} left README.md (D) as it is`,
    ])
  })

  test("while upkeep holds the main checkout, a modified file waits", async () => {
    const m = await machine()
    writeFileSync(join(m.main, "README.md"), "stray\n")
    const beat = restoreBeat({
      guards: GUARDS,
      main: m.main,
      roots: rootsOf(m),
      upkeep: async () => true,
    })
    await beat(m.ctx(T0))
    await beat(m.ctx(later(300_000)))
    expect(readme(m.main)).toBe("stray\n")
    expect(await logOf(m.ops)).toEqual([])
  })
})

// Imported at each call, so this file's other tests still run on a tree that lacks it.
const restoreNow = async (ctx: Context, restore: Restore) =>
  (await import("../../../../../packages/scripts/src/ops-restore/cli")).restoreNow(ctx, restore)

describe("the Dashboard's Restore now runs the same steps at once (#1919)", () => {
  test("with a guard gone, one look is enough: it restores, installs, links and tells ops and the dispatcher", async () => {
    const m = await machine()
    m.wipe()
    const pressed = await restoreNow(m.ctx(T0), { guards: GUARDS, main: m.main, upkeep: noUpkeep })
    expect(pressed.code).toBe(0)
    expect(missingGuards(m.main, GUARDS)).toEqual([])
    expect(m.runs.some((r) => r.includes("run-slot.sh ops-restore -- bun install --cwd"))).toBe(
      true,
    )
    expect(m.runs.some((r) => r.endsWith("scripts/link-skills.sh"))).toBe(true)
    expect(pressed.text).toContain("2 guards were gone from")
    expect(pressed.text).toContain("Restore now on the Dashboard restored the checkout")
    expect(m.sent.map((s) => s.to)).toEqual(["ops", "dispatcher"])
    expect(m.sent[0]!.text).toBe(`ops-restore: ${pressed.text}`)
  })

  test("a checkout whose guards are all there is left as it is", async () => {
    const m = await machine()
    writeFileSync(join(m.main, "README.md"), "stray\n")
    const pressed = await restoreNow(m.ctx(T0), { guards: GUARDS, main: m.main, upkeep: noUpkeep })
    expect(pressed).toEqual({
      code: 3,
      text: `Every guard is in place in ${m.main}, so nothing was restored.`,
    })
    expect(m.runs).toEqual([])
    expect(m.sent).toEqual([])
    expect(readFileSync(join(m.main, "README.md"), "utf8")).toBe("stray\n")
  })

  test("while a run slot's holder runs upkeep on the main checkout, nothing runs", async () => {
    const m = await machine({
      "ps -o command= -p 4242": { code: 0, out: "bun install --cwd /x\n" },
    })
    m.wipe()
    writeFileSync(join(m.ops, "run-slot.holder"), "ops 4242 2026-11-07T06:00:00Z 1 medium\n")
    const pressed = await restoreNow(m.ctx(T0), { guards: GUARDS, main: m.main })
    expect(pressed.code).toBe(1)
    expect(pressed.text).toContain("so nothing was restored")
    expect(m.runs).toEqual(["ps -o command= -p 4242"])
    expect(missingGuards(m.main, GUARDS)).toEqual(GUARDS)
  })

  test("a step that fails is named in the words the page shows, and runs after a beat's failed restore too", async () => {
    const m = await machine({ "bun install": { code: 1, out: "error: no network\n" } })
    m.wipe()
    await seed(m.ops, { failed: "bun install", last: T0.toISOString(), since: T0.toISOString() })
    const pressed = await restoreNow(m.ctx(T0), { guards: GUARDS, main: m.main, upkeep: noUpkeep })
    expect(pressed.code).toBe(1)
    expect(pressed.text).toContain("stopped at bun install: error: no network")
    expect(pressed.text).toContain("The guards are back: Ops finishes the rest")
  })

  test("a folder that holds no checkout is refused", async () => {
    const m = await machine()
    const pressed = await restoreNow(m.ctx(T0), {
      guards: GUARDS,
      main: join(m.root, "nowhere"),
      upkeep: noUpkeep,
    })
    expect(pressed.code).toBe(1)
    expect(m.runs).toEqual([])
  })
})
