import { afterAll, describe, expect, test } from "bun:test"
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { GATE_WORKTREES } from "../../../../../packages/scripts/src/ops-tick/boot-check"
import { BEATS, bootCheck, type Context } from "../../../../../packages/scripts/src/ops-tick/tick"

const scratch = realpathSync(mkdtempSync(join(tmpdir(), "boot-check-")))
afterAll(() => rmSync(scratch, { force: true, recursive: true }))

const IDENT = {
  GIT_AUTHOR_EMAIL: "t@example.com",
  GIT_AUTHOR_NAME: "t",
  GIT_COMMITTER_EMAIL: "t@example.com",
  GIT_COMMITTER_NAME: "t",
}

const git = (cwd: string, ...args: string[]): string => {
  const p = Bun.spawnSync(["git", "-C", cwd, ...args], {
    env: { ...process.env, ...IDENT },
    stderr: "pipe",
  })
  if (p.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${p.stderr.toString()}`)
  return p.stdout.toString().trim()
}

const commit = (cwd: string, name: string) => {
  writeFileSync(join(cwd, name), `${name}\n`)
  git(cwd, "add", name)
  git(cwd, "commit", "-q", "-m", name)
  return git(cwd, "rev-parse", "HEAD")
}

// A main checkout with a detached worktree under .claude/worktrees, two commits on it past the checkout's own.
const store = (tree: string) => {
  const root = mkdtempSync(join(scratch, "case-"))
  const repo = join(root, "repo")
  mkdirSync(repo)
  git(repo, "init", "-q")
  commit(repo, "one")
  const path = join(repo, ".claude", "worktrees", tree)
  git(repo, "worktree", "add", "-q", "--detach", path)
  const good = commit(path, "two")
  const head = commit(path, "three")
  const ops = join(root, "data", "ops")
  mkdirSync(ops, { recursive: true })
  writeFileSync(
    join(ops, "run-slot.sh"),
    '#!/bin/bash\nwhile [ "$1" != "--" ]; do shift; done\nshift\necho "run-slot.sh: stub holds run-slot" >&2\nexec "$@"\n',
  )
  chmodSync(join(ops, "run-slot.sh"), 0o755)
  return { data: join(root, "data"), good, head, ops, path, repo }
}

// A loose object cut short, as the power cut left one: an empty file, or its first bytes alone.
const tear = (repo: string, sha: string, keep = 0) => {
  const file = join(repo, ".git", "objects", sha.slice(0, 2), sha.slice(2))
  chmodSync(file, 0o644)
  writeFileSync(file, readFileSync(file).subarray(0, keep))
  return file
}

const kern = (ms: number) =>
  `{ sec = ${Math.floor(ms / 1000)}, usec = 0 } Tue Nov 17 10:01:45 2026\n`

// ctx.run on the real git and the stub run-slot, with sysctl answering the boot (and the wake when asked for it, as macOS does) and the lines it queues for Ops and the dispatcher read back from the outbox.
const context = (s: ReturnType<typeof store>, boot: number, now: Date, wake?: number) => {
  const runs: string[][] = []
  const run: Context["run"] = async (argv, timeoutMs = 120_000) => {
    runs.push(argv)
    if (argv[0] === "sysctl")
      return {
        code: 0,
        out: kern(boot) + (wake && argv.includes("kern.waketime") ? kern(wake) : ""),
      }
    if (argv[0] === "bun" && argv.includes("ask")) throw new Error("the check posts no Inbox card")
    const proc = Bun.spawn(argv, {
      env: { ...process.env, ...IDENT },
      stderr: "pipe",
      stdout: "pipe",
      timeout: timeoutMs,
    })
    const [out, err] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
    ])
    return { code: await proc.exited, out: out + err }
  }
  const ctx: Context = {
    now,
    ops: s.ops,
    repo: s.repo,
    run,
    send: async () => true,
  }
  const queued = (dispatcher: boolean) =>
    existsSync(join(s.ops, "outbox", "ops-stuck-alert.jsonl"))
      ? readFileSync(join(s.ops, "outbox", "ops-stuck-alert.jsonl"), "utf8")
          .trim()
          .split("\n")
          .map((line) => JSON.parse(line) as { text: string; to: string })
          .filter((line) => (line.to === "dispatcher") === dispatcher)
          .map((line) => line.text)
      : []
  const told = () => queued(false)
  const toDispatcher = () => queued(true)
  const fscks = () => runs.filter((argv) => argv.includes("fsck")).length
  return { ctx, fscks, told, toDispatcher }
}

const lockAt = (data: string, pr: string, ms: number) => {
  const lock = join(data, "merge.lock")
  mkdirSync(lock)
  writeFileSync(join(lock, "pr"), `${pr}\n`)
  utimesSync(join(lock, "pr"), ms / 1000, ms / 1000)
  return lock
}

// A run-slot lane as a run leaves it: its folder, and its holder file when line is given, both last changed at ms.
const laneAt = (ops: string, name: string, ms: number, line?: string) => {
  const lane = join(ops, name)
  mkdirSync(lane)
  if (line !== undefined) {
    writeFileSync(`${lane}.holder`, line)
    utimesSync(`${lane}.holder`, ms / 1000, ms / 1000)
  }
  utimesSync(lane, ms / 1000, ms / 1000)
  return lane
}

const noWait = async () => {}

describe("boot-check", () => {
  const now = new Date()
  // sysctl names the boot to the second
  const boot = Math.floor((now.getTime() - 60_000) / 1000) * 1000

  test("runs every minute and names merge-types as the gate's worktree", () => {
    expect(BEATS.find((b) => b.name === "boot-check")?.cron).toBe("* * * * *")
    expect(GATE_WORKTREES).toEqual(["merge-types"])
  })

  test("a torn HEAD in merge-types, its last reflog line torn too, is re-pointed to the last good commit and its object moved aside", async () => {
    const s = store("merge-types")
    const file = tear(s.repo, s.head)
    const log = join(s.repo, ".git", "worktrees", "merge-types", "logs", "HEAD")
    const text = readFileSync(log, "utf8")
    writeFileSync(log, text.slice(0, text.length - 30))
    const c = context(s, boot, now)
    await bootCheck(s.data)(c.ctx)
    expect(git(s.path, "rev-parse", "HEAD")).toBe(s.good)
    expect(existsSync(file)).toBe(false)
    const aside = readdirSync(join(s.ops, "git-torn"))
    expect(aside).toEqual([expect.stringMatching(new RegExp(`^${s.head}-\\d+$`))])
    expect(readFileSync(join(s.ops, "git-torn", aside[0]!)).length).toBe(0)
    expect(git(s.repo, "fsck", "--no-dangling", "--no-progress")).toBe("")
    expect(c.told()).toEqual([expect.stringContaining(`repaired ${s.path}`)])
    expect(c.told()[0]).toContain(`HEAD re-pointed to ${s.good}`)
    expect(c.toDispatcher()).toEqual([])
    expect(existsSync(join(s.data, "merge.lock"))).toBe(false)
    expect(readdirSync(join(s.data, "merge-locks"))).toEqual([
      expect.stringMatching(/^boot-check-\d+-/),
    ])
    expect(JSON.parse(readFileSync(join(s.ops, "tick", "boot-check.json"), "utf8")).boot).toBe(boot)
  })

  test("the reflog line a moved-aside object leaves keeps the next boot quiet, and the same boot runs no second fsck", async () => {
    const s = store("merge-types")
    tear(s.repo, s.head, 10)
    const first = context(s, boot, now)
    await bootCheck(s.data)(first.ctx)
    expect(git(s.path, "rev-parse", "HEAD")).toBe(s.good)
    expect(first.fscks()).toBe(2)
    const again = context(s, boot, now)
    await bootCheck(s.data)(again.ctx)
    expect(again.fscks()).toBe(0)
    const next = context(s, boot + 1000, now)
    await bootCheck(s.data)(next.ctx)
    expect(next.fscks()).toBe(1)
    expect(next.told()).toHaveLength(1)
    expect(next.toDispatcher()).toEqual([])
  })

  test("a torn HEAD in any other worktree is told to Ops and alerted, and nothing changes", async () => {
    const s = store("PG-1-other")
    const file = tear(s.repo, s.head)
    const c = context(s, boot, now)
    await bootCheck(s.data, noWait)(c.ctx)
    expect(git(s.path, "rev-parse", "HEAD")).toBe(s.head)
    expect(existsSync(file)).toBe(true)
    expect(existsSync(join(s.ops, "git-torn"))).toBe(false)
    expect(c.told()).toEqual([expect.stringContaining(`${file} is torn, named by ${s.path}`)])
    expect(c.toDispatcher()).toHaveLength(1)
    expect(c.toDispatcher()[0]!).toContain(file)
  })

  test("a clean store runs quietly", async () => {
    const s = store("merge-types")
    const c = context(s, boot, now)
    await bootCheck(s.data)(c.ctx)
    expect(c.fscks()).toBe(1)
    expect(c.told()).toEqual([])
    expect(c.toDispatcher()).toEqual([])
  })

  test("a torn object only merge-types' reflog names is moved aside, and its HEAD stays", async () => {
    const s = store("merge-types")
    git(s.path, "checkout", "-q", "--detach", s.good)
    const file = tear(s.repo, s.head)
    const c = context(s, boot, now)
    await bootCheck(s.data)(c.ctx)
    expect(git(s.path, "rev-parse", "HEAD")).toBe(s.good)
    expect(existsSync(file)).toBe(false)
    expect(readdirSync(join(s.ops, "git-torn"))).toEqual([
      expect.stringMatching(new RegExp(`^${s.head}-\\d+$`)),
    ])
    expect(c.told()).toEqual([expect.stringContaining("HEAD was another commit and stays")])
    expect(c.fscks()).toBe(2)
    expect(c.toDispatcher()).toEqual([])
  })

  test("a wake is no boot: a merge lock taken before a sleep stays, and no fsck runs", async () => {
    const s = store("merge-types")
    const slept = now.getTime() - 2 * 60 * 60_000
    lockAt(s.data, "2610", now.getTime() - 30 * 60_000)
    const c = context(s, Math.floor(slept / 1000) * 1000, now, boot)
    await bootCheck(s.data)(c.ctx)
    expect(readFileSync(join(s.data, "merge.lock", "pr"), "utf8")).toBe("2610\n")
    expect(c.fscks()).toBe(0)
    expect(c.told()).toEqual([])
  })

  test("a check still unfinished when the boot window ends is one line to Ops, then quiet", async () => {
    const s = store("merge-types")
    tear(s.repo, s.head)
    lockAt(s.data, "2600", boot + 30_000)
    await bootCheck(s.data)(context(s, boot, now).ctx)
    const late = context(s, boot, new Date(boot + 11 * 60_000))
    await bootCheck(s.data)(late.ctx)
    expect(late.told()).toEqual([expect.stringContaining("did not finish inside its window")])
    expect(late.told()[0]).toContain("a live merge held the merge lock")
    expect(late.fscks()).toBe(0)
    expect(late.toDispatcher()).toHaveLength(1)
    expect(late.toDispatcher()[0]!).toContain("did not finish inside its window")
    await bootCheck(s.data)(late.ctx)
    expect(late.told()).toHaveLength(1)
    expect(late.toDispatcher()).toHaveLength(1)
  })

  test("past the boot window it runs no fsck", async () => {
    const s = store("merge-types")
    tear(s.repo, s.head)
    const c = context(s, now.getTime() - 11 * 60_000, now)
    await bootCheck(s.data)(c.ctx)
    expect(c.fscks()).toBe(0)
    expect(git(s.path, "rev-parse", "HEAD")).toBe(s.head)
  })

  test("while a live merge holds the lock the repair waits for the next minute", async () => {
    const s = store("merge-types")
    tear(s.repo, s.head)
    const lock = lockAt(s.data, "2600", boot + 30_000)
    const c = context(s, boot, now)
    await bootCheck(s.data)(c.ctx)
    expect(git(s.path, "rev-parse", "HEAD")).toBe(s.head)
    expect(readFileSync(join(lock, "pr"), "utf8")).toBe("2600\n")
    expect(JSON.parse(readFileSync(join(s.ops, "tick", "boot-check.json"), "utf8")).boot).not.toBe(
      boot,
    )
    rmSync(lock, { recursive: true })
    await bootCheck(s.data)(c.ctx)
    expect(git(s.path, "rev-parse", "HEAD")).toBe(s.good)
  })

  test("a merge lock taken before the boot is moved into merge-locks tagged boot, and one taken after stays", async () => {
    const s = store("merge-types")
    lockAt(s.data, "2593", boot - 9 * 60_000)
    const c = context(s, boot, now)
    await bootCheck(s.data)(c.ctx)
    expect(existsSync(join(s.data, "merge.lock"))).toBe(false)
    const moved = readdirSync(join(s.data, "merge-locks"))
    expect(moved).toEqual([expect.stringMatching(/^2593-\d+-boot$/)])
    expect(readFileSync(join(s.data, "merge-locks", moved[0]!, "pr"), "utf8")).toBe("2593\n")
    expect(c.told()).toEqual([expect.stringContaining("the merge lock for 2593")])
    const t = store("merge-types")
    lockAt(t.data, "2607", boot + 30_000)
    const d = context(t, boot, now)
    await bootCheck(t.data)(d.ctx)
    expect(readFileSync(join(t.data, "merge.lock", "pr"), "utf8")).toBe("2607\n")
    expect(d.told()).toEqual([])
  })

  test("a run-slot lane taken before the boot is cleared and named, whatever its holder line says", async () => {
    const s = store("merge-types")
    const before = boot - 9 * 60_000
    const cut = laneAt(s.ops, "run-slot-commit", before, "")
    const full = laneAt(s.ops, "run-slot-2", before, `w ${process.pid} 2026-12-16T10:00:00Z\n`)
    const sixth = laneAt(s.ops, "run-slot-6", before, "")
    const bare = laneAt(s.ops, "run-slot-model-1", before)
    const c = context(s, boot, now)
    await bootCheck(s.data, noWait)(c.ctx)
    for (const lane of [cut, full, sixth, bare]) {
      expect(existsSync(lane)).toBe(false)
      expect(existsSync(`${lane}.holder`)).toBe(false)
    }
    expect(readdirSync(s.ops).filter((name) => name.includes(".gone-"))).toEqual([])
    expect(c.told()).toEqual([
      expect.stringContaining("cleared run-slot lane run-slot-2,"),
      expect.stringContaining("cleared run-slot lane run-slot-6,"),
      expect.stringContaining("cleared run-slot lane run-slot-commit,"),
      expect.stringContaining("cleared run-slot lane run-slot-model-1,"),
    ])
    expect(c.told()[0]).toContain(`w ${process.pid} 2026-12-16T10:00:00Z`)
    expect(c.toDispatcher()).toEqual([])
  })

  test("a run-slot lane taken after the boot is never touched, and neither is one with no readable time", async () => {
    const s = store("merge-types")
    const before = boot - 9 * 60_000
    const after = boot + 30_000
    const kept = [
      laneAt(s.ops, "run-slot", after, `w ${process.pid} 2026-12-16T10:00:00Z\n`),
      laneAt(s.ops, "run-slot-2", after, ""),
      laneAt(s.ops, "run-slot-3", after),
      laneAt(s.ops, "run-slot-4", 0, ""),
    ]
    // a take between its mkdir and its holder line, beside the line a dead run left
    const taking = laneAt(s.ops, "run-slot-commit", before, "w 1 2026-12-16T10:00:00Z\n")
    utimesSync(taking, after / 1000, after / 1000)
    // a holder line written after the boot in a folder that reads older
    const written = laneAt(s.ops, "run-slot-quick", before, "")
    utimesSync(`${written}.holder`, after / 1000, after / 1000)
    const unread = laneAt(s.ops, "run-slot-clone", before)
    symlinkSync(`${unread}.holder`, `${unread}.holder`)
    const queue = laneAt(s.ops, "run-slot.waiters", before)
    const c = context(s, boot, now)
    await bootCheck(s.data, noWait)(c.ctx)
    for (const lane of [...kept, taking, written, unread, queue]) {
      expect(existsSync(lane)).toBe(true)
      expect(readdirSync(lane)).toEqual([])
    }
    for (const lane of [kept[0]!, kept[1]!, kept[3]!, taking, written])
      expect(existsSync(`${lane}.holder`)).toBe(true)
    expect(c.told()).toEqual([])
  })

  test("a lane the cut caught mid-reclaim is cleared with its claims, and one a live reclaim holds stays", async () => {
    const s = store("merge-types")
    const before = boot - 9 * 60_000
    const old = (path: string) => utimesSync(path, before / 1000, before / 1000)
    const cut = laneAt(s.ops, "run-slot-commit", before, "")
    mkdirSync(join(cut, "reclaim", "reclaim"), { recursive: true })
    for (const path of [join(cut, "reclaim", "reclaim"), join(cut, "reclaim"), cut]) old(path)
    const live = laneAt(s.ops, "run-slot-quick", before, "")
    mkdirSync(join(live, "reclaim"))
    utimesSync(join(live, "reclaim"), boot / 1000 + 30, boot / 1000 + 30)
    old(live)
    const c = context(s, boot, now)
    await bootCheck(s.data, noWait)(c.ctx)
    expect(existsSync(cut)).toBe(false)
    expect(existsSync(`${cut}.holder`)).toBe(false)
    expect(readdirSync(s.ops).filter((name) => name.includes(".gone-"))).toEqual([])
    expect(readdirSync(live, { recursive: true })).toEqual(["reclaim"])
    expect(existsSync(`${live}.holder`)).toBe(true)
    expect(c.told()).toEqual([expect.stringContaining("cleared run-slot lane run-slot-commit,")])
  })

  test("a lane is named the moment it is free, so a failure after it loses no line", async () => {
    const s = store("merge-types")
    const before = boot - 9 * 60_000
    laneAt(s.ops, "run-slot", before, "")
    const stuck = laneAt(s.ops, "run-slot-2", before, "")
    writeFileSync(join(stuck, "stray"), "")
    utimesSync(stuck, before / 1000, before / 1000)
    const c = context(s, boot, now)
    await expect(bootCheck(s.data, noWait)(c.ctx)).rejects.toThrow()
    expect(c.told()).toEqual([
      expect.stringContaining("cleared run-slot lane run-slot,"),
      expect.stringContaining("cleared run-slot lane run-slot-2,"),
    ])
  })

  test("a missing tree the second fsck does not show sends nothing", async () => {
    const s = store("PG-1-other")
    const tree = git(s.path, "rev-parse", "HEAD^{tree}")
    const file = join(s.repo, ".git", "objects", tree.slice(0, 2), tree.slice(2))
    renameSync(file, join(s.data, "aside"))
    const c = context(s, boot, now)
    await bootCheck(s.data, async () => renameSync(join(s.data, "aside"), file))(c.ctx)
    expect(c.fscks()).toBe(2)
    expect(c.told()).toEqual([])
    expect(c.toDispatcher()).toEqual([])
    expect(JSON.parse(readFileSync(join(s.ops, "tick", "boot-check.json"), "utf8")).boot).toBe(boot)
  })

  test("a missing tree the second run alone shows waits for a third, and is reported once two runs show it", async () => {
    const s = store("PG-1-other")
    const passing = git(s.path, "rev-parse", "HEAD^{tree}")
    const lost = git(s.path, "rev-parse", "HEAD~1^{tree}")
    const at = (sha: string) => join(s.repo, ".git", "objects", sha.slice(0, 2), sha.slice(2))
    renameSync(at(passing), join(s.data, "aside"))
    let waits = 0
    const c = context(s, boot, now)
    await bootCheck(s.data, async () => {
      if (waits++) return
      renameSync(join(s.data, "aside"), at(passing))
      rmSync(at(lost), { force: true })
    })(c.ctx)
    expect(c.fscks()).toBe(3)
    expect(c.toDispatcher()).toHaveLength(1)
    const text = c.toDispatcher()[0]!
    expect(text).toContain(`missing tree ${lost}`)
    expect(text).not.toContain(passing)
    expect(c.told()).toHaveLength(1)
  })

  // The worktree a power cut caught mid-commit, on a branch of its own with a file staged.
  const caught = () => {
    const s = store("PG-1-other")
    git(s.path, "switch", "-q", "-c", "PG-1-other")
    const common = join(s.repo, ".git")
    writeFileSync(join(s.path, "four"), "four\n")
    git(s.path, "add", "four")
    return {
      ...s,
      log: join(common, "worktrees", "PG-1-other", "logs", "HEAD"),
      ref: join(common, "refs", "heads", "PG-1-other"),
      staged: git(s.path, "rev-parse", ":four"),
    }
  }

  // The one alert the check sends for s, which names its worktree and the four hand steps in both places.
  const alerted = async (s: ReturnType<typeof caught>) => {
    const c = context(s, boot, now)
    await bootCheck(s.data, noWait)(c.ctx)
    expect(c.toDispatcher()).toHaveLength(1)
    expect(c.told()).toHaveLength(1)
    const text = c.toDispatcher()[0]!
    expect(text.length).toBeGreaterThan(400)
    for (const step of [
      "move the empty ref file aside",
      "copy the reflog, then drop its torn last line",
      "save git status and git diff, then run a mixed git reset",
      "run git fsck",
    ]) {
      expect(text).toContain(step)
      expect(c.told()[0]).toContain(step)
    }
    expect(c.told()[0]).toContain(s.path)
    return text
  }

  test("an empty branch ref is reported with its worktree and the hand steps, and stays", async () => {
    const s = caught()
    writeFileSync(s.ref, "")
    const text = await alerted(s)
    expect(text).toContain(`${s.path}: its branch ref ${s.ref} is an empty file`)
    expect(readFileSync(s.ref, "utf8")).toBe("")
  })

  test("a torn last reflog line is reported with its worktree and the hand steps, and stays", async () => {
    const s = caught()
    const torn = readFileSync(s.log, "utf8").slice(0, -60)
    writeFileSync(s.log, torn)
    const text = await alerted(s)
    expect(text).toContain(`${s.path}: the last line of its reflog ${s.log} is torn`)
    expect(readFileSync(s.log, "utf8")).toBe(torn)
  })

  test("an index that names an empty object is reported with its worktree and the hand steps, and stays", async () => {
    const s = caught()
    const file = tear(s.repo, s.staged)
    const text = await alerted(s)
    expect(text).toContain(`${s.path}: its index names 1 empty object, such as ${s.staged}`)
    expect(existsSync(file)).toBe(true)
    expect(git(s.path, "ls-files", "-s", "four")).toContain(s.staged)
  })

  test("all three torn parts of one worktree are one row in one alert", async () => {
    const s = caught()
    writeFileSync(s.ref, "")
    writeFileSync(s.log, readFileSync(s.log, "utf8").slice(0, -60))
    tear(s.repo, s.staged)
    const text = await alerted(s)
    const rows = text.split("\n").filter((line) => line.includes(`${s.path}: `))
    expect(rows).toHaveLength(1)
    for (const part of ["is an empty file", "is torn", "names 1 empty object"])
      expect(rows[0]).toContain(part)
  })

  test("every caught worktree is named, past the cap on fsck's own lines", async () => {
    const s = store("PG-1-other")
    const trees = [1, 2, 3, 4, 5, 6, 7].map((n) => {
      const path = join(s.repo, ".claude", "worktrees", `PG-2-${n}`)
      git(s.repo, "worktree", "add", "-q", "-b", `PG-2-${n}`, path)
      return path
    })
    for (const n of trees.keys())
      writeFileSync(join(s.repo, ".git", "refs", "heads", `PG-2-${n + 1}`), "")
    const c = context(s, boot, now)
    await bootCheck(s.data, noWait)(c.ctx)
    const text = c.toDispatcher()[0]!
    for (const path of trees) {
      expect(text).toContain(`${path}: its branch ref`)
      expect(c.told()[0]).toContain(`${path}: its branch ref`)
    }
    expect(text.split("\n").filter((line: string) => line.startsWith("- 🧱"))).toHaveLength(12)
  })
})
