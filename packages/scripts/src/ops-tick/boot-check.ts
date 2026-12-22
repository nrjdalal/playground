import { mkdir, readdir, readFile, rename, rm, rmdir, stat } from "node:fs/promises"
import { dirname, join } from "node:path"

import { takeLock } from "../pr-merge/merge"
import { writeAtomic } from "../write-atomic"
import type { Context } from "./tick"

// The boot check (issue 2612): once per boot it lets go of a merge lock and each run-slot lane taken before the boot, runs git fsck on the shared store through run-slot, repairs a torn loose object only a gate-owned worktree names, and alerts on any other break two runs show and any worktree caught mid-commit, changing nothing there.

// The worktrees the merge gate owns, by folder name under the checkout's .claude/worktrees, where types.ts builds merge-types' path.
export const GATE_WORKTREES = ["merge-types"]
// fsck stops at the first torn loose object, so each repair takes one more pass, as does a break one run alone has shown.
const PASSES = 10
// The hand steps for a worktree caught mid-commit; the check runs none of them, since a reset is a hand's call.
const STEPS = [
  "move the empty ref file aside, so packed-refs supplies the branch",
  "copy the reflog, then drop its torn last line",
  "save git status and git diff, then run a mixed git reset",
  "run git fsck",
]

export type BootDeps = {
  alert: (title: string, text: string) => Promise<void>
  lockRoot: string
  tell: (text: string) => Promise<void>
  // The short time before fsck runs again on a break one run has shown.
  wait: () => Promise<void>
}

type Tree = { gitDir: string; head: string; path: string }

// fsck's two words for a torn loose object, measured: a fatal stop for one a HEAD reaches, an error for one only a reflog names.
const TORN =
  /loose object ([0-9a-f]{40,64}) \(stored in [^)]+\) is corrupt|^error: ([0-9a-f]{40,64}): object corrupt or missing: /
const LEFTOVER = /invalid reflog entry ([0-9a-f]{40,64})/
// A whole reflog line, whose message git may leave out.
const REFLOG = /^[0-9a-f]{40,64} [0-9a-f]{40,64} .*<.*> \d+ [+-]\d{4}(\t|$)/
// Every folder run-slot.sh takes as a lane, beside its queue's own folders.
const LANE = /^run-slot(-[2-4]|-(clone|commit|docker|quick)|-model-\d+)?$/

const git = (ctx: Context, cwd: string, ...args: string[]) =>
  ctx.run(["git", "-C", cwd, ...args], 120_000)

const lines = (out: string): string[] =>
  out
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)

// A merge lock taken before the boot is stale on that alone, since every process of the old boot is dead and a pid written then can name a live one now; it goes where pr:merge lets one go, tagged boot.
const freeStaleLock = async (lockRoot: string, boot: number): Promise<string | null> => {
  const lock = join(lockRoot, "merge.lock")
  const taken = await stat(join(lock, "pr"))
    .catch(() => stat(lock))
    .catch(() => null)
  if (!taken || taken.mtimeMs >= boot) return null
  const pr = (await readFile(join(lock, "pr"), "utf8").catch(() => "")).trim() || "unnamed"
  const to = join(lockRoot, "merge-locks", `${pr}-${Date.now()}-boot`)
  await mkdir(dirname(to), { recursive: true })
  await rename(lock, to)
  return `boot-check: the merge lock for ${pr}, taken at ${new Date(taken.mtimeMs).toISOString()} before the boot at ${new Date(boot).toISOString()}, moved into ${to}`
}

// A time that reads 0 dates nothing.
const beforeBoot = (ms: number, boot: number) => ms > 0 && ms < boot

// run-slot.sh's reclaim claim on a lane, one mkdir of <lane>/reclaim, as its path inside the lane; a claim from before the boot is taken over by one mkdir inside it, as run-slot does once it is 2 hours old, while it is still the one its age was read from. Null while a live reclaim holds the lane.
const claimLane = async (lane: string, boot: number): Promise<string | null> => {
  const look = (claim: string) => stat(join(lane, claim)).catch(() => null)
  let claim = "reclaim"
  let over: Awaited<ReturnType<typeof look>> = null
  while (true) {
    const refused = await mkdir(join(lane, claim)).then(
      () => null,
      (err: NodeJS.ErrnoException) => err.code,
    )
    if (!refused) {
      if (!over) return claim
      const now = await look(dirname(claim))
      if (now?.ino === over.ino && now.birthtimeMs === over.birthtimeMs) return claim
      await rmdir(join(lane, claim))
      return null
    }
    over = refused === "EEXIST" ? await look(claim) : null
    if (!over || !beforeBoot(over.mtimeMs, boot)) return null
    claim = join(claim, "reclaim")
  }
}

// Each run-slot lane whose folder and holder file both read older than the boot, let go as run-slot.sh's reclaim does: under its claim, the holder line first, then the folder by one rename. A lane with a time that does not read stays, and each lane is told as it goes, so a later failure loses no line.
const freeStaleLanes = async (ops: string, boot: number, tell: BootDeps["tell"]) => {
  for (const name of (await readdir(ops).catch(() => [])).filter((n) => LANE.test(n)).sort()) {
    const lane = join(ops, name)
    const holder = `${lane}.holder`
    const look = async () => {
      const folder = await stat(lane)
      const file = await stat(holder).catch((err: NodeJS.ErrnoException) => {
        if (err.code === "ENOENT") return null
        throw err
      })
      const id = [folder.ino, folder.birthtimeMs, file?.ino, file?.mtimeMs].join(" ")
      return { id, times: [folder.mtimeMs, ...(file ? [file.mtimeMs] : [])] }
    }
    const seen = await look().catch(() => null)
    if (!seen?.times.every((ms) => beforeBoot(ms, boot))) continue
    const claim = await claimLane(lane, boot)
    if (!claim) continue
    if ((await look().catch(() => null))?.id !== seen.id) {
      await rmdir(join(lane, claim))
      continue
    }
    const line = (await readFile(holder, "utf8").catch(() => "")).trim()
    await rm(holder, { force: true })
    const gone = `${lane}.gone-${process.pid}`
    await rename(lane, gone)
    await tell(
      `boot-check: cleared run-slot lane ${name}, taken at ${new Date(Math.max(...seen.times)).toISOString()} before the boot at ${new Date(boot).toISOString()}, holder line ${line ? JSON.stringify(line) : "empty"}`,
    )
    for (let inner = claim; inner !== "."; inner = dirname(inner)) await rmdir(join(gone, inner))
    await rmdir(gone)
  }
}

// Every worktree with its HEAD and its own git folder, where its HEAD reflog lives.
const treesOf = async (ctx: Context): Promise<Tree[]> => {
  const list = await git(ctx, ctx.repo, "worktree", "list", "--porcelain")
  const trees: Tree[] = []
  for (const block of list.out.split("\n\n")) {
    const path = /^worktree (.+)$/m.exec(block)?.[1]
    if (!path) continue
    const gitDir = (await git(ctx, path, "rev-parse", "--absolute-git-dir")).out.trim()
    trees.push({ gitDir, head: /^HEAD ([0-9a-f]+)$/m.exec(block)?.[1] ?? "", path })
  }
  return trees
}

// A worktree's HEAD reflog as its shas, newest first; a line the cut tore reads as none.
const reflogOf = async (tree: Tree): Promise<string[]> =>
  (await readFile(join(tree.gitDir, "logs", "HEAD"), "utf8").catch(() => ""))
    .split("\n")
    .flatMap((line) => /^([0-9a-f]{40,64}) ([0-9a-f]{40,64}) /.exec(line)?.slice(1, 3) ?? [])
    .reverse()

// The newest commit a worktree's reflog holds that reads whole, never the torn one.
const lastGood = async (ctx: Context, tree: Tree, torn: string): Promise<string | null> => {
  for (const sha of await reflogOf(tree)) {
    if (sha === torn || /^0+$/.test(sha)) continue
    if ((await git(ctx, ctx.repo, "cat-file", "-e", `${sha}^{commit}`)).code === 0) return sha
  }
  return null
}

const commonOf = async (ctx: Context): Promise<string> =>
  (await git(ctx, ctx.repo, "rev-parse", "--path-format=absolute", "--git-common-dir")).out.trim()

// The shas of the loose objects a cut left as empty files; git writes an object whole and then renames it in, so none is a write in progress.
const emptyObjects = async (ctx: Context, common: string): Promise<Set<string>> => {
  const objects = join(common, "objects")
  const found = await ctx.run(["find", objects, "-maxdepth", "2", "-type", "f", "-empty"], 120_000)
  return new Set(
    lines(found.out).flatMap((path) => {
      const m = /\/([0-9a-f]{2})\/([0-9a-f]{38,62})$/.exec(path)
      return m ? [`${m[1]}${m[2]}`] : []
    }),
  )
}

// One row for each worktree the cut caught mid-commit: its branch ref an empty file, the last line of its reflog or its branch's torn, or its index naming an empty object.
const caughtTrees = async (ctx: Context): Promise<string[]> => {
  const common = await commonOf(ctx)
  const empty = await emptyObjects(ctx, common)
  const read = (path: string) => readFile(path, "utf8").catch(() => null)
  const rows: string[] = []
  for (const tree of await treesOf(ctx)) {
    const parts: string[] = []
    const ref = /^ref: (.+)$/m.exec((await read(join(tree.gitDir, "HEAD"))) ?? "")?.[1]
    if (ref && (await read(join(common, ref))) === "")
      parts.push(`its branch ref ${join(common, ref)} is an empty file`)
    for (const log of [
      join(tree.gitDir, "logs", "HEAD"),
      ...(ref ? [join(common, "logs", ref)] : []),
    ]) {
      const text = await read(log)
      if (text && !(text.endsWith("\n") && REFLOG.test(text.slice(0, -1).split("\n").at(-1)!)))
        parts.push(`the last line of its reflog ${log} is torn`)
    }
    if (empty.size) {
      const index = await git(ctx, tree.path, "ls-files", "-s")
      const named = new Set(
        lines(index.out)
          .map((line) => /^\d{6} ([0-9a-f]+) /.exec(line)?.[1] ?? "")
          .filter((sha) => empty.has(sha)),
      )
      if (named.size)
        parts.push(
          `its index names ${named.size} empty object${named.size > 1 ? "s" : ""}, such as ${[...named][0]}`,
        )
    }
    if (parts.length) rows.push(`${tree.path}: ${parts.join(", ")}`)
  }
  return rows
}

const report = async (deps: BootDeps, caught: string[], found: string[]) => {
  const shown = [...caught, ...found.slice(0, 5)]
  const steps = caught.length
    ? [
        `For each worktree caught mid-commit, by hand: ${STEPS.map((step, i) => `${i + 1}. ${step}`).join("; ")}`,
      ]
    : []
  await deps.tell(
    `boot-check: the git store has a break after the boot for a hand repair: ${[...shown, ...steps].join("; ")}`,
  )
  await deps.alert(
    "The git store has a break after the boot",
    [
      ...shown.map((line) => `- 🧱 ${line}`),
      ...steps.map((line) => `- 🧰 ${line}`),
      "- 🔧 Nothing was changed there.",
    ].join("\n"),
  )
}

// Moves the torn object aside and re-points the worktree's HEAD when HEAD named it, under the merge lock, since a merge checks out into the gate's worktree; false while a live merge holds the lock.
const repair = async (
  ctx: Context,
  deps: BootDeps,
  tree: Tree,
  file: string,
  torn: string,
  good: string | null,
): Promise<boolean> => {
  const lock = await takeLock(deps.lockRoot, "boot-check")
  if ("holder" in lock) return false
  try {
    const tornDir = join(ctx.ops, "git-torn")
    const aside = join(tornDir, `${torn}-${Date.now()}`)
    await mkdir(tornDir, { recursive: true })
    await rename(file, aside)
    let head = "HEAD was another commit and stays"
    if (good) {
      const point = await git(ctx, tree.path, "update-ref", "--no-deref", "HEAD", good)
      if (point.code !== 0) throw new Error(`update-ref in ${tree.path}: ${point.out.trim()}`)
      head = `HEAD re-pointed to ${good}, the last good commit its reflog holds`
    }
    await deps.tell(
      `boot-check: repaired ${tree.path}: torn object ${torn} moved to ${aside}; ${head}`,
    )
  } finally {
    await lock.release()
  }
  return true
}

// One fsck pass: the breaks it leaves, none when fsck passes or names only the reflog lines a moved-aside object leaves, "again" after a repair, "held" while a live merge holds the lock.
const pass = async (ctx: Context, deps: BootDeps): Promise<"again" | "held" | string[]> => {
  const fsck = await ctx.run(
    [
      join(ctx.ops, "run-slot.sh"),
      "ops-tick",
      "--",
      "git",
      "-C",
      ctx.repo,
      "fsck",
      "--no-dangling",
      "--no-progress",
    ],
    30 * 60_000,
  )
  if (fsck.code === 0) return []
  const moved = await readdir(join(ctx.ops, "git-torn")).catch(() => [] as string[])
  const found = [...new Set(lines(fsck.out).filter((line) => !line.startsWith("run-slot.sh:")))]
  const broken = found.filter((line) => {
    const sha = LEFTOVER.exec(line)?.[1]
    return !sha || !moved.some((name) => name.startsWith(`${sha}-`))
  })
  if (found.length && !broken.length) return []
  if (!broken.length) throw new Error(`git fsck exited ${fsck.code} naming nothing`)
  const torn = broken
    .map((line) => TORN.exec(line))
    .map((m) => m?.[1] ?? m?.[2])
    .find(Boolean)
  if (!torn) return broken
  const common = await commonOf(ctx)
  const file = join(common, "objects", torn.slice(0, 2), torn.slice(2))
  const owners: Tree[] = []
  for (const tree of await treesOf(ctx))
    if (tree.head === torn || (await reflogOf(tree)).includes(torn)) owners.push(tree)
  const [tree] = owners
  const gate =
    owners.length === 1 &&
    GATE_WORKTREES.some(
      (name) => tree!.path === join(dirname(common), ".claude", "worktrees", name),
    )
  const good = gate && tree!.head === torn ? await lastGood(ctx, tree!, torn) : null
  const there = await stat(file).catch(() => null)
  if (gate && there && (tree!.head !== torn || good)) {
    return (await repair(ctx, deps, tree!, file, torn, good)) ? "again" : "held"
  }
  const named = owners.length
    ? owners.map((t) => t.path).join(", ")
    : "no worktree's HEAD or reflog"
  return [`${file} is ${there ? "torn" : "missing"}, named by ${named}`]
}

// The breaks two fsck runs in a row both show, a wait apart, since a tree a session is still writing can read as missing in one; "held" while a live merge holds the lock.
const lasting = async (ctx: Context, deps: BootDeps): Promise<"held" | string[]> => {
  let last: string[] = []
  for (let i = 0; i < PASSES; i++) {
    const result = await pass(ctx, deps)
    if (result === "held") return result
    if (result === "again") continue
    const both = result.filter((line) => last.includes(line))
    if (both.length || !result.length) return both
    last = result
    await deps.wait()
  }
  return [`git fsck found a break on each of ${PASSES} passes`]
}

type BootState = { at?: string; boot?: number; started?: number; why?: string }

// The boot check for the boot at boot (readBootTime), once per boot, kept in tick/boot-check.json as done once it finishes. Inside the boot window (booting) a pass that waits on a live merge's lock or throws keeps why as unfinished, so the next minute tries again; past it, an unfinished check is one line to Ops, then done, so cycle never clears its failure unreported.
export const bootCheckPass = async (
  ctx: Context,
  boot: number,
  booting: boolean,
  deps: BootDeps,
) => {
  const statePath = join(ctx.ops, "tick", "boot-check.json")
  const state = JSON.parse(
    await readFile(statePath, "utf8").catch(() => "null"),
  ) as BootState | null
  if (state?.boot === boot) return
  const done = () => writeAtomic(statePath, JSON.stringify({ at: ctx.now.toISOString(), boot }))
  const unfinished = (why: string) =>
    writeAtomic(statePath, JSON.stringify({ ...state, started: boot, why }))
  if (!booting) {
    if (state?.started !== boot) return
    const why = `the check after the boot at ${new Date(boot).toISOString()} did not finish inside its window, so the store is unchecked: ${state.why}`
    await deps.tell(`boot-check: ${why}`)
    await deps.alert("The git store went unchecked after the boot", `- ⏳ ${why}`)
    await done()
    return
  }
  await unfinished("ops-tick stopped while it ran")
  try {
    const freed = await freeStaleLock(deps.lockRoot, boot)
    if (freed) await deps.tell(freed)
    await freeStaleLanes(ctx.ops, boot, deps.tell)
    const found = await lasting(ctx, deps)
    if (found === "held") {
      await unfinished(
        "a live merge held the merge lock at every try of the gate worktree's repair",
      )
      return
    }
    const caught = await caughtTrees(ctx)
    if (caught.length || found.length) await report(deps, caught, found)
  } catch (err) {
    await unfinished(err instanceof Error ? err.message : String(err))
    throw err
  }
  await done()
}
