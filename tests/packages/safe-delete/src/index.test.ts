import { afterEach, describe, expect, test } from "bun:test"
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
  truncateSync,
  utimesSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { basename, dirname, join } from "node:path"

import { hasManagerRole, ROSTER_KINDS } from "../../../../packages/config/src/kinds"
import {
  archiveUnlanded,
  bundleToTrash,
  bytesOf,
  CARVE_OUTS,
  type CarveOut,
  type Clone,
  deleteWeights,
  isProtected,
  isWeights,
  LIMITS,
  linkPlaces,
  listTrash,
  MARKER,
  makeScratch,
  movesLeft,
  type Proc,
  purgeTrash,
  quarantine,
  type Quarantined,
  removeReplay,
  removeScratch,
  removeStale,
  restore,
  type Roots,
  rowPullRequests,
  scratchHolder,
  SESSION_SETTINGS,
  stripTrash,
  unpushed,
  worktreeRefusal,
} from "../../../../packages/safe-delete/src"

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { force: true, recursive: true })
})

describe("scratchHolder", () => {
  const data = () => {
    const at = realpathSync(mkdtempSync(join(tmpdir(), "in-use-")))
    dirs.push(at)
    for (const dir of ["scratch", "scratchpad"])
      mkdirSync(join(at, dir, "a1b2c3-worker", "clone"), { recursive: true })
    return at
  }

  test.each(["scratch", "scratchpad"])(
    "names a process that works in a %s folder or names a path in it, however its command line writes the path",
    (dir) => {
      const at = data()
      const folder = join(at, dir, "a1b2c3-worker")
      const by = (command: string, cwd = "/") =>
        scratchHolder(folder, at, () => [proc(4_194_305, command, cwd)])
      expect(by("bun run dev", folder)).toBe(
        `${folder} is held by pid 4194305 (bun run dev) working in ${folder}`,
      )
      expect(by("bun run dev", join(folder, "clone"))).toContain("is held by pid 4194305")
      for (const named of [
        folder,
        `${folder}/clone/serve.ts --port 0`,
        `~/.playground/${dir}/a1b2c3-worker/run-1.log`,
        `$HOME/.playground/${dir}/a1b2c3-worker/run-1.log`,
        `${dir}/a1b2c3-worker/run-1.log`,
        `"${folder}"`,
        `'${folder}';`,
      ])
        expect(by(`bash -c x > ${named}`)).toMatch(
          /is held by pid 4194305 \(bash -c x > .*\) working in \/$/,
        )
    },
  )

  test("a path written from the process's own working folder, or with a double slash, names the folder too", () => {
    const at = data()
    const folder = join(at, "scratch", "a1b2c3-worker")
    const by = (command: string, cwd: string) =>
      scratchHolder(join(folder, "clone"), at, () => [proc(4_194_305, command, cwd)])
    expect(by("tail -f clone/in/f.txt", folder)).toContain("is held by pid 4194305")
    expect(by("tail -f ../a1b2c3-worker/clone", join(at, "scratch"))).toBeNull()
    expect(by("tail -f ../scratch/a1b2c3-worker/./clone", join(at, "scratch"))).toContain(
      "pid 4194305",
    )
    expect(by(`tail -f ${at}/scratch//a1b2c3-worker/clone/f.txt`, "/")).toContain("pid 4194305")
    expect(by("tail -f clone/in/f.txt", "/")).toBeNull()
    // lsof's words for a working folder it may not read
    const unread = "/proc/4194305/cwd (readlink: Permission denied)"
    expect(by("tail -f clone/in/f.txt", unread)).toBeNull()
    expect(by(`tail -f ${folder}/clone/f.txt`, unread)).toContain("pid 4194305")
  })

  test("a path that leads into the folder through a link names it too, from any working folder", () => {
    const at = data()
    const folder = join(at, "scratch", "a1b2c3-worker")
    const links = join(at, "links")
    mkdirSync(links)
    symlinkSync(folder, join(links, "pad"))
    symlinkSync(at, join(links, "root"))
    symlinkSync(`${folder}-2`, join(links, "other"))
    const by = (command: string, cwd = "/") =>
      scratchHolder(folder, at, () => [proc(4_194_305, command, cwd)])
    expect(by(`tail -f ${links}/pad/run-1.log`)).toContain("is held by pid 4194305")
    expect(by("tail -f pad", links)).toContain("is held by pid 4194305")
    // the file is not there yet, and the folder is
    expect(by(`bun serve.ts ${links}/pad/clone/new/f.txt`)).toContain("is held by pid 4194305")
    for (const free of [`${links}/other/f.txt`, `${links}/root/ops/f.txt`, `${links}/gone/f.txt`])
      expect(by(`tail -f ${free}`)).toBeNull()
  })

  test("a folder whose name only starts the same, the other folder of the pair and a path outside both hold nothing", () => {
    const at = data()
    const folder = join(at, "scratch", "a1b2c3-worker")
    const others = [
      proc(4_194_305, `bun ${folder}-2/serve.ts`, `${folder}-2`),
      proc(4_194_306, `bun ${folder}.log`, "/"),
      proc(4_194_307, `bun ${join(at, "scratchpad", "a1b2c3-worker")}/serve.ts`, "/"),
    ]
    expect(scratchHolder(folder, at, () => others)).toBeNull()
    // no other path of the data folder is this check's
    expect(scratchHolder(join(at, "ops"), at, () => null)).toBeNull()
  })

  test("the command's own process and its parents hold nothing, and a stranger beside them does", () => {
    const at = data()
    const folder = join(at, "scratch", "a1b2c3-worker")
    const row = (pid: number, ppid: number, command = `playground rm ${folder}`) => ({
      ...proc(pid, command, "/"),
      ppid,
    })
    const line = [row(process.pid, 4_194_320), row(4_194_320, 4_194_310), row(4_194_310, 1)]
    expect(scratchHolder(folder, at, () => line)).toBeNull()
    const stranger = row(4_194_340, 4_194_310, `tail -f ${folder}/a`)
    expect(scratchHolder(folder, at, () => [...line, stranger])).toContain("pid 4194340")
    // a shell's copy of itself, as in a pipe into a loop or under run-slot.sh, keeps its parent's whole line
    const copy = row(4_194_340, 4_194_320)
    expect(scratchHolder(folder, at, () => [...line, copy])).toBeNull()
    for (const counts of [
      { ...copy, cwd: folder },
      // the same line started elsewhere, a copy of the copy, and a parent whose line is another one
      { ...copy, ppid: 1 },
      { ...copy, ppid: undefined },
      { ...copy, pid: 4_194_341, ppid: 4_194_340 },
      { ...copy, command: `tail -f ${folder}/a` },
    ])
      expect(scratchHolder(folder, at, () => [...line, copy, counts])).toContain(
        `pid ${counts.pid}`,
      )
    // a parent the list does not hold, or whose line it lacks
    expect(scratchHolder(folder, at, () => [line[0]!, copy])).toContain("pid 4194340")
    expect(
      scratchHolder(folder, at, () => [line[0]!, row(4_194_320, 4_194_310, ""), copy]),
    ).toContain("pid 4194340")
    // a loop in the list ends the walk
    expect(
      scratchHolder(folder, at, () => [row(process.pid, 4_194_320), row(4_194_320, process.pid)]),
    ).toBeNull()
  })

  test.each(["scratch", "scratchpad"])(
    "a data folder whose %s is a link is checked where the link leads",
    (dir) => {
      const [at, other] = [data(), data()]
      rmSync(join(at, dir), { recursive: true })
      symlinkSync(join(other, dir), join(at, dir))
      const folder = join(at, dir, "a1b2c3-worker")
      const led = join(other, dir, "a1b2c3-worker")
      const by = (command: string, cwd = "/") =>
        scratchHolder(folder, at, () => [proc(4_194_305, command, cwd)])
      expect(by("bun run dev", led)).toContain(`${led} is held by pid 4194305`)
      for (const named of [folder, led, `~/.playground/${dir}/a1b2c3-worker/run-1.log`])
        expect(by(`tail -f ${named}`)).toContain("is held by pid 4194305")
      expect(by(`tail -f ${folder}-2/run-1.log`)).toBeNull()
      expect(scratchHolder(folder, at, () => null)).toContain("cannot be listed")
    },
  )

  test("a list that cannot be read holds it", () => {
    const at = data()
    expect(scratchHolder(join(at, "scratch", "a1b2c3-worker"), at, () => null)).toContain(
      "cannot be listed",
    )
  })
})

// A made-up process for the holder check: no process starts, the list is data.
const proc = (pid: number, command: string, cwd: string, sockets: string[] = []): Proc => ({
  command,
  cwd,
  pid,
  sockets,
})

// A fake machine on a mkdtemp root of its own: a HOME, a main checkout in it, and the trash in its state folder.
const machine = (): Roots & { root: string } => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "safe-delete-")))
  dirs.push(root)
  const home = join(root, "home")
  const main = join(home, "playground")
  mkdirSync(join(main, ".claude", "worktrees"), { recursive: true })
  for (const dir of [".config", ".ssh", ".gnupg", ".claude", "Library", "Music", ".playground"])
    mkdirSync(join(home, dir), { recursive: true })
  writeFileSync(join(home, ".ssh", "id_ed25519"), "key")
  return { home, main, root, trash: join(home, ".playground", "trash") }
}

const file = (path: string, text = "x"): string => {
  mkdirSync(join(path, ".."), { recursive: true })
  writeFileSync(path, text)
  return path
}

const NOW = new Date("2026-11-02T12:00:00Z")
const opts = { reason: "test", session: "j6rjgy-worker" }

// #3424: one hook that deletes every test's tree at the end of the file ran past its timeout under load.
describe("the file's cleanup", () => {
  let earlier = ""
  test("a test makes a temp root", () => {
    earlier = machine().root
    expect(existsSync(earlier)).toBe(true)
  })

  test("deletes it when that test ends, so no one hook deletes every tree", () => {
    expect(earlier).not.toBe("")
    expect(existsSync(earlier)).toBe(false)
    expect(dirs).toEqual([])
  })
})

describe("isProtected", () => {
  test.each([
    ["HOME", (r: Roots) => r.home],
    ["a folder that holds HOME", (r: Roots) => join(r.home, "..")],
    ["~/.config", (r: Roots) => join(r.home, ".config")],
    ["a key in ~/.ssh", (r: Roots) => join(r.home, ".ssh", "id_ed25519")],
    ["~/.gnupg", (r: Roots) => join(r.home, ".gnupg")],
    ["~/.claude", (r: Roots) => join(r.home, ".claude")],
    ["~/Library", (r: Roots) => join(r.home, "Library")],
    ["~/Music", (r: Roots) => join(r.home, "Music")],
    ["~/.playground", (r: Roots) => join(r.home, ".playground")],
    ["a file in ~/.playground", (r: Roots) => join(r.home, ".playground", "roster.json")],
    ["the trash root", (r: Roots) => r.trash],
    ["a path in the trash", (r: Roots) => join(r.trash, "20261102T120000Z-a", "1")],
    ["the main checkout", (r: Roots) => r.main],
    ["a file in the main checkout", (r: Roots) => join(r.main, "AGENTS.md")],
    ["the worktrees folder", (r: Roots) => join(r.main, ".claude", "worktrees")],
  ])("refuses %s", (_, pick) => {
    const roots = machine()
    expect(isProtected(pick(roots), roots)).toBeString()
  })

  test("refuses a symlink whose target is protected, and one inside a protected folder", () => {
    const roots = machine()
    const link = join(roots.root, "scratch", "keys")
    mkdirSync(join(roots.root, "scratch"))
    symlinkSync(join(roots.home, ".ssh"), link)
    expect(isProtected(link, roots)).toContain(".ssh")
    const inside = join(roots.home, ".config", "pointer")
    symlinkSync(join(roots.root, "scratch"), inside)
    expect(isProtected(inside, roots)).toContain(".config")
  })

  test("refuses ~/.playground and the trash root's parent when the trash sits elsewhere", () => {
    const roots = machine()
    const elsewhere = { ...roots, trash: join(roots.root, "data", "trash") }
    expect(isProtected(join(roots.home, ".playground", "x"), elsewhere)).toBeString()
    expect(isProtected(join(roots.root, "data", "notes.md"), elsewhere)).toBeString()
  })

  test("lets a session's scratch folder, a worktree and a file in a worktree go", () => {
    const roots = machine()
    expect(isProtected(join(roots.root, "scratch"), roots)).toBeNull()
    expect(isProtected(join(roots.home, "notes"), roots)).toBeNull()
    expect(isProtected(join(roots.main, ".claude", "worktrees", "wt"), roots)).toBeNull()
    expect(isProtected(join(roots.main, ".claude", "worktrees", "wt", ".next"), roots)).toBeNull()
  })

  test("lets the caller's own scratch and scratchpad folders go", () => {
    const roots = machine()
    const own = join(roots.home, ".playground", "scratch", opts.session)
    const pad = join(roots.home, ".playground", "scratchpad", opts.session)
    expect(isProtected(own, roots, opts.session)).toBeNull()
    expect(isProtected(join(own, "build"), roots, opts.session)).toBeNull()
    expect(isProtected(join(pad, "notes"), roots, opts.session)).toBeNull()
  })

  test("refuses another session's scratch folder and a .. escape out of the own one", () => {
    const roots = machine()
    const own = join(roots.home, ".playground", "scratch", opts.session)
    const other = join(roots.home, ".playground", "scratch", "a4b5c6-worker")
    expect(isProtected(other, roots, opts.session)).toBeString()
    expect(isProtected(`${own}/../a4b5c6-worker`, roots, opts.session)).toBeString()
  })

  test("holds the exemption closed for a session name no session may hold", () => {
    const roots = machine()
    const inside = join(roots.home, ".playground", "scratch", "a", "b")
    expect(isProtected(inside, roots, "a/b")).toBeString()
    expect(isProtected(inside, roots)).toBeString()
  })

  test("refuses a symlink inside the own scratch that points out of it", () => {
    const roots = machine()
    const own = join(roots.home, ".playground", "scratch", opts.session)
    mkdirSync(own, { recursive: true })
    symlinkSync(join(roots.home, ".ssh"), join(own, "keys"))
    expect(isProtected(join(own, "keys"), roots, opts.session)).toBeString()
  })

  // #2229: a loose regular file directly in scratch/ named after the session, then - or ., is that session's own, as the nightly clean already reads it.
  test("lets the caller's own loose scratch file go, and refuses another's, a link, a folder, a longer name and one in a subfolder", () => {
    const roots = machine()
    const scratch = join(roots.home, ".playground", "scratch")
    for (const name of [`${opts.session}-probe.txt`, `${opts.session}.tmp`]) {
      const path = file(join(scratch, name))
      expect(isProtected(path, roots, opts.session)).toBeNull()
      expect(isProtected(path, roots)).toBeString()
    }
    const link = join(scratch, `${opts.session}-link.txt`)
    symlinkSync(file(join(roots.root, "elsewhere.txt")), link)
    const folder = join(scratch, `${opts.session}-dir`)
    file(join(folder, "a"))
    for (const path of [
      file(join(scratch, "a4b5c6-worker-probe.txt")),
      link,
      folder,
      file(join(scratch, `${opts.session}x.txt`)),
      file(join(scratch, "sub", `${opts.session}-probe.txt`)),
    ])
      expect(isProtected(path, roots, opts.session)).toBeString()
  })

  // #2247's review: a scratch/ that is a symlink would carry the own loose file's exemption into the link's target, so it holds only while scratch/ is a real folder reached through no link from HOME.
  test.each([".ssh", ".playground/elsewhere"])(
    "refuses the caller's own loose file name through a scratch/ linked into %s, by either path",
    (target) => {
      const roots = machine()
      const into = join(roots.home, target)
      const kept = file(join(into, `${opts.session}-key`), "secret")
      symlinkSync(into, join(roots.home, ".playground", "scratch"))
      const linked = join(roots.home, ".playground", "scratch", `${opts.session}-key`)
      expect(isProtected(linked, roots, opts.session)).toBeString()
      expect(isProtected(kept, roots, opts.session)).toBeString()
      expect(quarantine(linked, opts, roots, { now: NOW })).toMatchObject({ kind: "protected" })
      expect(readFileSync(kept, "utf8")).toBe("secret")
    },
  )

  test("moves the caller's own loose scratch file to the trash, and restore puts it back", () => {
    const roots = machine()
    const path = file(
      join(roots.home, ".playground", "scratch", `${opts.session}-probe.txt`),
      "probe",
    )
    expect(quarantine(path, opts, roots, { now: NOW })).toMatchObject({ files: 1 })
    expect(existsSync(path)).toBe(false)
    const [entry] = listTrash(roots.trash)
    expect(restore(entry!.id, roots)).toEqual({ path })
    expect(readFileSync(path, "utf8")).toBe("probe")
  })

  // #2407: a worker's end takes the memory trial's settings file spawn.sh wrote for it, which sits in the protected data folder.
  test("lets the caller's own memory settings file go, and refuses another's, a link and the shared file", () => {
    const roots = machine()
    const data = join(roots.home, ".playground")
    const own = file(join(data, `factory-settings-400k-memory-${opts.session}.json`), "{}")
    expect(isProtected(own, roots, opts.session)).toBeNull()
    expect(isProtected(own, roots)).toBeString()
    expect(quarantine(own, opts, roots, { now: NOW })).toMatchObject({ files: 1 })
    expect(existsSync(own)).toBe(false)
    symlinkSync(file(join(roots.root, "elsewhere.json")), own)
    for (const path of [
      own,
      file(join(data, "factory-settings-400k-memory-a4b5c6-worker.json")),
      file(join(data, "factory-settings-400k.json")),
    ])
      expect(isProtected(path, roots, opts.session)).toBeString()
  })

  // #3031: the auto-memory trial has a role delete its own memory note, in the folder spawn.sh's settings file names for the session.
  test("lets a file directly in the caller's own memory folder go, and refuses the rest of memory/", () => {
    const roots = machine()
    const data = join(roots.home, ".playground")
    const memory = join(data, "memory", "worker-b")
    file(
      join(data, `factory-settings-400k-memory-${opts.session}.json`),
      JSON.stringify({ autoMemoryDirectory: memory, autoMemoryEnabled: true }),
    )
    const note = file(join(memory, "a-note.md"), "note")
    expect(isProtected(note, roots, opts.session)).toBeNull()
    expect(isProtected(note, roots, "a4b5c6-worker")).toBeString()
    expect(quarantine(note, opts, roots, { now: NOW })).toMatchObject({ files: 1 })
    expect(existsSync(note)).toBe(false)
    const [entry] = listTrash(roots.trash)
    expect(restore(entry!.id, roots)).toEqual({ path: note })
    symlinkSync(file(join(roots.root, "elsewhere.md")), join(memory, "linked.md"))
    for (const path of [
      memory,
      file(join(memory, "MEMORY.md")),
      join(memory, "memory.md"),
      join(memory, "linked.md"),
      file(join(memory, "sub", "deep.md")),
      file(join(data, "memory", "builder", "b-note.md")),
      file(join(data, "memory", "worker-arm")),
    ])
      expect(isProtected(path, roots, opts.session)).toBeString()
  })

  test("lets a lead's own memory note go, by its own settings file", () => {
    const roots = machine()
    const data = join(roots.home, ".playground")
    const memory = join(data, "memory", "ops")
    file(
      join(data, "factory-settings-400k-memory-ops.json"),
      JSON.stringify({ autoMemoryDirectory: memory, autoMemoryEnabled: true }),
    )
    const note = file(join(memory, "a-note.md"))
    expect(isProtected(note, roots, "ops")).toBeNull()
    expect(isProtected(note, roots, "builder")).toBeString()
    expect(isProtected(note, roots, opts.session)).toBeString()
  })

  test("takes no memory folder a settings file names for another role than its session's kind", () => {
    const roots = machine()
    const data = join(roots.home, ".playground")
    const note = file(join(data, "memory", "ops", "a-note.md"))
    for (const session of [opts.session, "builder", "a4b5c6-reviewer"]) {
      file(
        join(data, `factory-settings-400k-memory-${session}.json`),
        JSON.stringify({ autoMemoryDirectory: join(data, "memory", "ops") }),
      )
      expect(isProtected(note, roots, session)).toBeString()
    }
  })

  test("takes no memory folder from a settings file that names one outside memory/ or none", () => {
    const roots = machine()
    const data = join(roots.home, ".playground")
    const settings = join(data, `factory-settings-400k-memory-${opts.session}.json`)
    const outside = file(join(data, "notes", "a-note.md"))
    const nested = file(join(data, "memory", "worker-b", "sub", "a-note.md"))
    for (const [dir, path] of [
      [join(data, "notes"), outside],
      [join(data, "memory", "worker-b", "sub"), nested],
      [join(data, "memory"), file(join(data, "memory", "loose.md"))],
    ] as const) {
      file(settings, JSON.stringify({ autoMemoryDirectory: dir }))
      expect(isProtected(path, roots, opts.session)).toBeString()
    }
    file(settings, "not json")
    expect(isProtected(nested, roots, opts.session)).toBeString()
    file(join(data, "away", "memory", "worker-b", "a-note.md"))
    symlinkSync(join(data, "away", "memory"), join(data, "memory-link"))
    file(settings, JSON.stringify({ autoMemoryDirectory: join(data, "memory-link", "worker-b") }))
    const linked = join(data, "memory-link", "worker-b", "a-note.md")
    expect(isProtected(linked, roots, opts.session)).toBeString()
  })
})

describe("quarantine, listTrash and restore", () => {
  test("renames a path into the trash with a manifest line, lists it, and restores it", () => {
    const roots = machine()
    const doomed = join(roots.home, "work", "old")
    file(join(doomed, "a.txt"), "hello")
    file(join(doomed, "b", "c.txt"), "hi")
    const moved = quarantine(doomed, opts, roots, { now: NOW })
    if ("refused" in moved) throw new Error(moved.refused)
    expect(moved.id).toBe("20261102T120000Z-j6rjgy-worker/1")
    expect(moved).toMatchObject({ files: 2, size: 7 })
    expect(existsSync(doomed)).toBe(false)
    expect(readFileSync(join(roots.trash, moved.id, "old", "a.txt"), "utf8")).toBe("hello")
    const manifest = readFileSync(
      join(roots.trash, "20261102T120000Z-j6rjgy-worker", "manifest.jsonl"),
      "utf8",
    )
    expect(JSON.parse(manifest)).toMatchObject({
      files: 2,
      id: moved.id,
      path: doomed,
      reason: "test",
      session: "j6rjgy-worker",
      size: 7,
    })
    expect(listTrash(roots.trash).map((entry) => entry.id)).toEqual([moved.id])
    expect(restore(moved.id, roots)).toEqual({ path: doomed })
    expect(readFileSync(join(doomed, "b", "c.txt"), "utf8")).toBe("hi")
    expect(listTrash(roots.trash)).toEqual([])
  })

  test("numbers a second path of the same second and session 2", () => {
    const roots = machine()
    quarantine(file(join(roots.home, "one")), opts, roots, { now: NOW })
    const second = quarantine(file(join(roots.home, "two")), opts, roots, { now: NOW })
    expect(second).toMatchObject({ id: "20261102T120000Z-j6rjgy-worker/2" })
  })

  test("restore moves an own-scratch item back into the folder that owns it", () => {
    const roots = machine()
    const own = join(roots.home, ".playground", "scratch", opts.session)
    const path = file(join(own, "tmp", "work.txt"))
    const moved = quarantine(path, opts, roots)
    if (!("id" in moved)) throw new Error(moved.refused)
    expect(restore(moved.id, roots)).toEqual({ path })
    expect(existsSync(path)).toBe(true)
    expect(listTrash(roots.trash)).toEqual([])
  })

  test("restore refuses when something stands at the original path, or the id is unknown", () => {
    const roots = machine()
    const path = file(join(roots.home, "note"))
    const moved = quarantine(path, opts, roots, { now: NOW })
    if ("refused" in moved) throw new Error(moved.refused)
    file(path, "new")
    expect(restore(moved.id, roots)).toMatchObject({ refused: expect.stringContaining(path) })
    expect(restore("20261102T120000Z-j6rjgy-worker/9", roots)).toHaveProperty("refused")
    expect(restore("../../etc", roots)).toHaveProperty("refused")
  })

  // spawn.sh makes scratchpad/<name>/ before it opens a resumed session's pane, so the restore meets that empty folder.
  test("restore puts an ended session's scratchpad back over the empty folder its resume made, and refuses one that holds a file or a symlink there", () => {
    const roots = machine()
    const data = join(roots.home, ".playground")
    const pad = join(data, "scratchpad", opts.session)
    const roster = file(
      join(data, "roster.json"),
      JSON.stringify({ agents: [{ name: opts.session, status: "ended" }] }),
    )
    file(join(pad, "render.png"), "render")
    const moved = quarantine(pad, { ...opts, ended: { live: ["working"], roster } }, roots)
    if (!("id" in moved)) throw new Error(moved.refused)
    const exists = { refused: expect.stringContaining("already exists") }
    const note = file(join(pad, "note.md"), "new")
    expect(restore(moved.id, roots)).toMatchObject(exists)
    expect(readFileSync(note, "utf8")).toBe("new")
    rmSync(pad, { recursive: true })
    const elsewhere = join(data, "scratchpad", "elsewhere")
    mkdirSync(elsewhere)
    symlinkSync(elsewhere, pad)
    expect(restore(moved.id, roots)).toHaveProperty("refused")
    rmSync(pad)
    mkdirSync(pad)
    expect(restore(moved.id, roots)).toEqual({ path: pad })
    expect(readFileSync(join(pad, "render.png"), "utf8")).toBe("render")
  })

  test("restore refuses an empty folder standing anywhere but directly in scratchpad/", () => {
    const roots = machine()
    const folder = join(roots.home, "notes")
    file(join(folder, "one"))
    const moved = quarantine(folder, opts, roots)
    if (!("id" in moved)) throw new Error(moved.refused)
    mkdirSync(folder)
    expect(restore(moved.id, roots)).toMatchObject({
      refused: expect.stringContaining("already exists"),
    })
  })

  test("restore refuses a manifest path that is protected", () => {
    const roots = machine()
    const moved = quarantine(file(join(roots.home, "note")), opts, roots, { now: NOW })
    if ("refused" in moved) throw new Error(moved.refused)
    const manifest = join(roots.trash, "20261102T120000Z-j6rjgy-worker", "manifest.jsonl")
    const edited = {
      ...JSON.parse(readFileSync(manifest, "utf8")),
      path: join(roots.home, ".ssh", "note"),
    }
    writeFileSync(manifest, `${JSON.stringify(edited)}\n`)
    expect(restore(moved.id, roots)).toMatchObject({ kind: "protected" })
    expect(existsSync(join(roots.home, ".ssh", "note"))).toBe(false)
  })

  test("refuses a protected path, a missing path and a bad session name", () => {
    const roots = machine()
    expect(quarantine(join(roots.home, ".ssh"), opts, roots)).toMatchObject({ kind: "protected" })
    expect(quarantine(join(roots.home, "gone"), opts, roots)).toMatchObject({ kind: "refused" })
    const path = file(join(roots.home, "x"))
    expect(quarantine(path, { ...opts, session: "a/b" }, roots)).toMatchObject({ kind: "refused" })
  })

  test("refuses a move that would cross volumes, and leaves the path in place", () => {
    const roots = machine()
    const path = file(join(roots.home, "elsewhere"))
    const dev = (p: string) => (p === path ? 1 : 2)
    expect(quarantine(path, opts, roots, { dev, now: NOW })).toMatchObject({
      kind: "refused",
      refused: expect.stringContaining("volume"),
    })
    expect(existsSync(path)).toBe(true)
  })

  test("refuses a worktree without --worktree, and --worktree on a plain folder", () => {
    const roots = machine()
    const wt = join(roots.main, ".claude", "worktrees", "wt")
    file(join(wt, "a"))
    expect(quarantine(wt, opts, roots)).toMatchObject({
      refused: expect.stringContaining("--worktree"),
    })
    const plain = file(join(roots.home, "plain"))
    const holders = {
      clones: () => [],
      discard: false,
      live: ["working"],
      merged: () => true,
      places: () => [],
      procs: [],
      roster: join(roots.root, "roster.json"),
    }
    expect(quarantine(plain, { ...opts, worktree: holders }, roots)).toHaveProperty("refused")
  })

  // PG-1066: the route the refusal names is the one a big tree still takes: the lead's cleanup, past what plain rm moves
  test("--worktree on a plain folder past the tripwire names its cap and the lead's cleanup, as plain rm then refuses it", () => {
    const roots = machine()
    const big = join(roots.home, "scratch", "big")
    mkdirSync(big, { recursive: true })
    for (let i = 0; i <= 5000; i++) writeFileSync(join(big, String(i)), "")
    const holders = {
      clones: () => [],
      discard: true,
      live: ["working"],
      merged: () => true,
      places: () => [],
      procs: [],
      roster: join(roots.root, "roster.json"),
    }
    const worktrees = join(roots.main, ".claude", "worktrees")
    expect(quarantine(big, { ...opts, worktree: holders }, roots, { now: NOW })).toEqual({
      kind: "refused",
      refused: `--worktree takes a folder in ${worktrees} or a git worktree in another repo's .claude/worktrees, not ${big}: playground rm ${big} moves a folder outside it to the trash, with no --worktree or --discard, up to 5,000 files or 2 GB; leave a bigger tree in place for your lead's cleanup`,
    })
    expect(quarantine(big, opts, roots, { now: NOW })).toMatchObject({ kind: "tripwire" })
    expect(existsSync(big)).toBe(true)
  })
})

describe("the tripwire", () => {
  test("refuses a path of more than 5,000 files", () => {
    const roots = machine()
    const big = join(roots.home, "big")
    mkdirSync(big)
    for (let i = 0; i <= 5000; i++) writeFileSync(join(big, String(i)), "")
    expect(quarantine(big, opts, roots, { now: NOW })).toMatchObject({ kind: "tripwire" })
    expect(existsSync(big)).toBe(true)
  })

  // #2407: an end moves the session's own temp folder, which hook test data fills past 5,000 files, whole under the 2 GB cap alone, and a refusal past the cap pages no one
  test("the session's own temp folder moves whole past 5,000 files, a plain refusal past 2 GB; another's and a longer name's keep the alert, and a link in its name moves alone", () => {
    const roots = machine()
    const tmp = join(roots.root, "tmp")
    const big = (name: string) => {
      mkdirSync(join(tmp, name, "deep"), { recursive: true })
      for (let i = 0; i <= 5000; i++) writeFileSync(join(tmp, name, "deep", String(i)), "")
      return join(tmp, name)
    }
    const own = big(`playground-${opts.session}.AbC123`)
    expect(quarantine(own, opts, roots, { now: NOW, tmp })).toMatchObject({ files: 5001 })
    expect(existsSync(own)).toBe(false)
    for (const name of ["playground-a4b5c6-worker.Q1", `playground-${opts.session}2.Q2`])
      expect(quarantine(big(name), opts, roots, { now: NOW, tmp })).toMatchObject({
        kind: "tripwire",
      })
    const target = big("elsewhere")
    const link = join(tmp, `playground-${opts.session}.L1`)
    symlinkSync(target, link)
    expect(quarantine(link, opts, roots, { now: NOW, tmp })).toMatchObject({ files: 1 })
    expect(readdirSync(join(target, "deep"))).toHaveLength(5001)
    const huge = join(tmp, `playground-${opts.session}.H1`)
    mkdirSync(huge)
    truncateSync(file(join(huge, "data.bin"), ""), 2 * 1024 ** 3 + 1)
    expect(quarantine(huge, opts, roots, { now: NOW, tmp })).toEqual({
      kind: "refused",
      refused: `${huge} holds over 2 GB, past the tripwire: it stays in place`,
    })
  })

  // #4116: a path inside the caller's own temp folder skips the file count and keeps the 2 GB cap, as the temp folder itself does, so a session clears its own venv harness whole, and past the cap takes a plain refusal that pages no one; a subfolder of another session's or a longer name's folder keeps its alert, and a link or a `..` inside the own folder that leads outside is judged where it really is and meets the file count
  test("a subfolder of the caller's own temp folder moves past 5,000 files and is refused past 2 GB with no page; another session's and a longer name's subfolders stay refused, and a link or a `..` leading out gets no pass", () => {
    const roots = machine()
    const tmp = join(roots.root, "tmp")
    const fill = (folder: string) => {
      mkdirSync(folder, { recursive: true })
      for (let i = 0; i <= 5000; i++) writeFileSync(join(folder, String(i)), "")
      return folder
    }
    const own = join(tmp, `playground-${opts.session}.Own1`)
    mkdirSync(own, { recursive: true })
    const sub = fill(join(own, "venv", "site-packages"))
    expect(quarantine(sub, opts, roots, { now: NOW, tmp })).toMatchObject({ files: 5001 })
    expect(existsSync(sub)).toBe(false)
    const huge = join(own, "big")
    mkdirSync(huge)
    truncateSync(file(join(huge, "data.bin"), ""), 2 * 1024 ** 3 + 1)
    expect(quarantine(huge, opts, roots, { now: NOW, tmp })).toEqual({
      kind: "refused",
      refused: `${huge} holds over 2 GB, past the tripwire: it stays in place`,
    })
    expect(existsSync(huge)).toBe(true)
    const other = fill(join(tmp, "playground-a4b5c6-worker.Q", "deep"))
    expect(quarantine(other, opts, roots, { now: NOW, tmp })).toMatchObject({ kind: "tripwire" })
    const longer = fill(join(tmp, `playground-${opts.session}2.Q2`, "deep"))
    expect(quarantine(longer, opts, roots, { now: NOW, tmp })).toMatchObject({ kind: "tripwire" })
    const elsewhere = fill(join(tmp, "elsewhere", "deep"))
    symlinkSync(join(tmp, "elsewhere"), join(own, "escape"))
    const viaLink = join(own, "escape", "deep")
    expect(quarantine(viaLink, opts, roots, { now: NOW, tmp })).toMatchObject({ kind: "tripwire" })
    expect(existsSync(viaLink)).toBe(true)
    expect(existsSync(elsewhere)).toBe(true)
    // A `..` that leads out of the own folder meets the file count too: built as a plain string, since join would fold the `..` away before the call.
    const viaDotdot = `${own}/../elsewhere/deep`
    expect(quarantine(viaDotdot, opts, roots, { now: NOW, tmp })).toMatchObject({
      kind: "tripwire",
    })
    expect(existsSync(elsewhere)).toBe(true)
  })

  // #2088: the nightly clean's gone option moves an entry directly in scratch/ whole, a loose file included, past the file count; without it a session's own scratch folder keeps the file count
  test("a gone session's entry directly in scratch/ moves whole past 5,000 files and comes back; without gone it is refused, and gone reaches nothing else", () => {
    const roots = machine()
    const dir = join(roots.home, ".playground", "scratch")
    const big = (name: string) => {
      mkdirSync(join(dir, name, "deep"), { recursive: true })
      for (let i = 0; i <= 5000; i++) writeFileSync(join(dir, name, "deep", String(i)), "")
      return join(dir, name)
    }
    const own = big("j6rjgy-worker")
    expect(quarantine(own, opts, roots, { now: NOW })).toMatchObject({ kind: "refused" })
    expect(existsSync(own)).toBe(true)
    const gone = { gone: true as const, reason: "test", session: "q1w2e3-worker" }
    const folder = big("q1w2e3-worker")
    expect(quarantine(folder, gone, roots, { now: NOW })).toHaveProperty("id")
    expect(existsSync(folder)).toBe(false)
    const loose = file(join(dir, "q1w2e3-page.html"))
    const moved = quarantine(loose, { ...gone, session: "q1w2e3-page-html" }, roots, { now: NOW })
    expect(existsSync(loose)).toBe(false)
    expect(restore((moved as Quarantined).id, roots)).toEqual({ path: loose })
    expect(existsSync(loose)).toBe(true)
    symlinkSync(join(roots.home, ".ssh"), join(dir, "q1w2e3-keys"))
    for (const path of [
      join(own, "deep", "1"),
      join(dir, "q1w2e3-keys"),
      file(join(roots.home, ".playground", "roster.json")),
      join(roots.home, ".ssh", "id_ed25519"),
    ])
      expect(
        quarantine(path, { ...gone, session: "q1w2e3-other" }, roots, { now: NOW }),
      ).toMatchObject({
        kind: "protected",
      })
  })

  // #3142: a gone session's entry directly in scratch/ over 2 GB moves whole with its manifest line, so a bench folder leaves; the 2 GB tripwire holds for the same folder without gone, and for gone anywhere else
  test("a gone session's entry directly in scratch/ over 2 GB moves whole with its manifest line; without gone, or outside scratch/, it is refused", () => {
    const roots = machine()
    const dir = join(roots.home, ".playground", "scratch")
    const huge = (folder: string) => {
      mkdirSync(join(folder, "bench"), { recursive: true })
      truncateSync(file(join(folder, "bench", "cache.bin"), ""), 2 * 1024 ** 3 + 1)
      return folder
    }
    const gone = { gone: true as const, reason: "test", session: "q1w2e3-tester" }
    const bench = huge(join(dir, "q1w2e3-tester"))
    expect(
      quarantine(bench, { ...opts, session: "q1w2e3-tester" }, roots, { now: NOW }),
    ).toHaveProperty(
      "refused",
      `${bench} holds over 5000 files or 2 GB, past the tripwire: leave it in place whole, never split, for the nightly clean (scratch/) or your lead's cleanup (scratchpad/)`,
    )
    expect(existsSync(bench)).toBe(true)
    const moved = quarantine(bench, gone, roots, { now: NOW }) as Quarantined
    expect(moved).toHaveProperty("id")
    expect(moved.size).toBeGreaterThan(LIMITS.bytes)
    expect(existsSync(bench)).toBe(false)
    expect(listTrash(roots.trash)).toMatchObject([
      { ended: join(realpathSync(dir), "q1w2e3-tester"), id: moved.id, path: bench },
    ])
    const loose = file(join(dir, "q1w2e3-huge.bin"), "")
    truncateSync(loose, 2 * 1024 ** 3 + 1)
    expect(
      quarantine(loose, { ...gone, session: "q1w2e3-huge" }, roots, { now: NOW }),
    ).toHaveProperty("id")
    const pad = huge(join(roots.home, ".playground", "scratchpad", "q1w2e3-tester"))
    expect(quarantine(pad, gone, roots, { now: NOW })).toHaveProperty(
      "refused",
      `${pad} holds over 5000 files or 2 GB, past the tripwire: leave it in place whole, never split, for the nightly clean (scratch/) or your lead's cleanup (scratchpad/)`,
    )
    const outside = huge(join(roots.home, "bench"))
    expect(quarantine(outside, { ...gone, session: "q1w2e3-other" }, roots, { now: NOW })).toEqual({
      kind: "tripwire",
      refused: `${outside} holds over 5000 files or 2 GB, past the tripwire`,
    })
    for (const path of [pad, outside]) expect(existsSync(path)).toBe(true)
  })

  test("a skill snapshot moves whole with the snapshot option and comes back; without it, or for any other path in the data folder, it is refused", () => {
    const roots = machine()
    const data = join(roots.home, ".playground")
    const id = "0123456789abcdef"
    const set = join(data, "orgs", "home")
    const skill = file(join(set, id, "skills", "pr", "SKILL.md"))
    const snapshot = { reason: "test", session: id, snapshot: true as const }
    expect(quarantine(join(set, id), opts, roots, { now: NOW })).toMatchObject({
      kind: "protected",
    })
    const other = join(roots.home, "other", ".playground", "orgs", "home", id)
    file(join(other, "SKILL.md"))
    const linked = "fedcba9876543210"
    symlinkSync(join(set, id), join(set, linked))
    symlinkSync(set, join(data, "orgs", "linked"))
    symlinkSync(join(other, ".."), join(data, "orgs", "elsewhere"))
    file(join(set, "00000000000000000", "SKILL.md"))
    file(join(set, "0123456789ABCDEF", "SKILL.md"))
    file(join(set, "notes", "SKILL.md"))
    file(join(set, "aaaaaaaaaaaaaaaa"))
    file(join(data, "orgs", ".claude-plugin", "marketplace.json"))
    file(join(data, "orgs", id, "SKILL.md"))
    file(join(data, "ops", "home", id, "SKILL.md"))
    for (const path of [
      join(set, "00000000000000000"),
      join(set, "0123456789ABCDEF"),
      join(set, "notes"),
      join(set, "aaaaaaaaaaaaaaaa"),
      join(set, linked),
      join(data, "orgs", "linked", id),
      join(data, "orgs", "elsewhere", id),
      join(set, id, "skills"),
      `${set}/${id}/..`,
      `${set}/${id}/../../../ops`,
      set,
      join(data, "orgs"),
      join(data, "orgs", ".claude-plugin"),
      join(data, "orgs", id),
      join(data, "ops", "home", id),
    ])
      expect({ got: quarantine(path, snapshot, roots, { now: NOW }), path }).toMatchObject({
        got: { kind: "protected" },
        path,
      })
    expect(existsSync(join(other, "SKILL.md"))).toBe(true)
    const moved = quarantine(join(set, id), snapshot, roots, { now: NOW }) as Quarantined
    expect(existsSync(join(set, id))).toBe(false)
    expect(listTrash(roots.trash)).toMatchObject([{ id: moved.id, snapshot: true }])
    expect(restore(moved.id, roots)).toEqual({ path: join(set, id) })
    expect(existsSync(skill)).toBe(true)
  })

  test("a skill snapshot under a symlink in orgs/'s own place is refused, and what the link leads to stays", () => {
    const roots = machine()
    const id = "0123456789abcdef"
    const outside = join(roots.home, "outside")
    const skill = file(join(outside, "home", id, "SKILL.md"))
    symlinkSync(outside, join(roots.home, ".playground", "orgs"))
    const path = join(roots.home, ".playground", "orgs", "home", id)
    expect(
      quarantine(path, { reason: "test", session: id, snapshot: true }, roots, { now: NOW }),
    ).toMatchObject({ kind: "protected" })
    expect(existsSync(skill)).toBe(true)
  })

  test("a skill snapshot does not come back through a symlink in its set's place", () => {
    const roots = machine()
    const set = join(roots.home, ".playground", "orgs", "home")
    const id = "0123456789abcdef"
    file(join(set, id, "SKILL.md"))
    const moved = quarantine(
      join(set, id),
      { reason: "test", session: id, snapshot: true },
      roots,
      {
        now: NOW,
      },
    ) as Quarantined
    rmSync(set, { recursive: true })
    mkdirSync(join(roots.home, "outside"))
    symlinkSync(join(roots.home, "outside"), set)
    expect(restore(moved.id, roots)).toHaveProperty("refused")
    expect(readdirSync(join(roots.home, "outside"))).toEqual([])
  })

  test("refuses a path of more than 2 GB", () => {
    const roots = machine()
    const path = file(join(roots.home, "huge.bin"), "")
    truncateSync(path, 2 * 1024 ** 3 + 1)
    expect(quarantine(path, opts, roots, { now: NOW })).toMatchObject({ kind: "tripwire" })
  })

  test("counts a quarantine whose second-cut stamp sits just outside the minute", () => {
    const roots = machine()
    const at = new Date("2026-11-02T12:00:00.900Z")
    for (const name of ["a", "b", "c"])
      expect(quarantine(file(join(roots.home, name)), opts, roots, { now: at })).toHaveProperty(
        "id",
      )
    const later = new Date("2026-11-02T12:01:00.500Z")
    expect(quarantine(file(join(roots.home, "d")), opts, roots, { now: later })).toMatchObject({
      kind: "tripwire",
    })
  })

  test("a session at the cap alerts once a burst: its first refused try is a tripwire, every later one inside it a plain refusal, and the next burst alerts again", () => {
    const roots = machine()
    for (const name of ["a", "b", "c"])
      expect(quarantine(file(join(roots.home, name)), opts, roots, { now: NOW })).toHaveProperty(
        "id",
      )
    const kinds = Array.from({ length: 11 }, (_, i) => {
      const done = quarantine(file(join(roots.home, `x${i}`)), opts, roots, {
        now: new Date(NOW.getTime() + 2_000 + i * 2_500),
      })
      return "kind" in done ? done.kind : "moved"
    })
    expect(kinds).toEqual(["tripwire", ...Array(10).fill("refused")])
    const later = new Date(NOW.getTime() + 61_000)
    for (const name of ["d", "e", "f"])
      expect(quarantine(file(join(roots.home, name)), opts, roots, { now: later })).toHaveProperty(
        "id",
      )
    expect(
      quarantine(file(join(roots.home, "g")), opts, roots, {
        now: new Date(later.getTime() + 1_000),
      }),
    ).toMatchObject({ kind: "tripwire" })
    expect(listTrash(roots.trash)).toHaveLength(6)
  })

  test("a mark another try at the same instant made makes the second a plain refusal, so two tries at one instant cannot both alert", () => {
    const roots = machine()
    for (const name of ["a", "b", "c"])
      expect(quarantine(file(join(roots.home, name)), opts, roots, { now: NOW })).toHaveProperty(
        "id",
      )
    // the winner's mark, as a concurrent try at the same instant leaves it: a file named for the burst's key
    const key = listTrash(roots.trash)
      .map((entry) => entry.at)
      .sort()
      .at(-1)!
    mkdirSync(join(roots.trash, ".cap-told", opts.session), { recursive: true })
    writeFileSync(join(roots.trash, ".cap-told", opts.session, key), "")
    expect(quarantine(file(join(roots.home, "x")), opts, roots, { now: NOW })).toMatchObject({
      kind: "refused",
    })
  })

  test("a legacy told mark, a file where the session's folder goes, does not silence the session's next burst", () => {
    const roots = machine()
    for (const name of ["a", "b", "c"])
      expect(quarantine(file(join(roots.home, name)), opts, roots, { now: NOW })).toHaveProperty(
        "id",
      )
    // a mark of the old shape, as a pre-merge night left it: a content file at the session's own path
    mkdirSync(join(roots.trash, ".cap-told"), { recursive: true })
    writeFileSync(join(roots.trash, ".cap-told", opts.session), "2026-11-01T00:00:00.000Z")
    expect(quarantine(file(join(roots.home, "x")), opts, roots, { now: NOW })).toMatchObject({
      kind: "tripwire",
    })
  })

  test("a legacy mark whose clear is refused still alerts: the folder's make answers, not its EEXIST", () => {
    const roots = machine()
    for (const name of ["a", "b", "c"])
      expect(quarantine(file(join(roots.home, name)), opts, roots, { now: NOW })).toHaveProperty(
        "id",
      )
    const toldDir = join(roots.trash, ".cap-told")
    mkdirSync(toldDir, { recursive: true })
    writeFileSync(join(toldDir, opts.session), "2026-11-01T00:00:00.000Z")
    chmodSync(toldDir, 0o555)
    try {
      expect(quarantine(file(join(roots.home, "x")), opts, roots, { now: NOW })).toMatchObject({
        kind: "tripwire",
      })
    } finally {
      chmodSync(toldDir, 0o755)
    }
  })

  test("a .cap-told that is a file does not throw out of quarantine: the burst alerts", () => {
    const roots = machine()
    for (const name of ["a", "b", "c"])
      expect(quarantine(file(join(roots.home, name)), opts, roots, { now: NOW })).toHaveProperty(
        "id",
      )
    writeFileSync(join(roots.trash, ".cap-told"), "not a folder")
    expect(quarantine(file(join(roots.home, "x")), opts, roots, { now: NOW })).toMatchObject({
      kind: "tripwire",
    })
  })

  test("two processes refusing at the same instant alert once: the folder's recovery never removes a concurrent try's folder", async () => {
    const roots = machine()
    for (const name of ["a", "b", "c"])
      expect(quarantine(file(join(roots.home, name)), opts, roots, { now: NOW })).toHaveProperty(
        "id",
      )
    const src = join(import.meta.dir, "../../../../packages/safe-delete/src/index.ts")
    const driver = join(roots.root, "driver.ts")
    writeFileSync(
      driver,
      `import { quarantine } from ${JSON.stringify(src)}
const [home, main, trash, path] = process.argv.slice(2)
const done = quarantine(path, { reason: "test", session: "j6rjgy-worker" }, { home, main, trash }, { now: new Date("2026-11-02T12:00:00Z") })
console.log("kind" in done ? done.kind : "moved")`,
    )
    const paths = ["d", "e"].map((name) => file(join(roots.home, name)))
    const kids = paths.map((path) =>
      Bun.spawn(["bun", driver, roots.home, roots.main, roots.trash, path]),
    )
    const kinds = await Promise.all(
      kids.map(async (kid) => (await new Response(kid.stdout).text()).trim()),
    )
    await Promise.all(kids.map((kid) => kid.exited))
    expect([...kinds].sort()).toEqual(["refused", "tripwire"])
  })

  test("refuses a fourth quarantine within a minute from one session, and lets another go", () => {
    const roots = machine()
    for (const name of ["a", "b", "c"])
      expect(quarantine(file(join(roots.home, name)), opts, roots, { now: NOW })).toHaveProperty(
        "id",
      )
    const fourth = file(join(roots.home, "d"))
    const later = new Date(NOW.getTime() + 30_000)
    expect(quarantine(fourth, opts, roots, { now: later })).toMatchObject({ kind: "tripwire" })
    expect(quarantine(fourth, { ...opts, session: "other" }, roots, { now: later })).toHaveProperty(
      "id",
    )
    const fifth = file(join(roots.home, "e"))
    const minuteOn = new Date(NOW.getTime() + 61_000)
    expect(quarantine(fifth, opts, roots, { now: minuteOn })).toHaveProperty("id")
  })
})

const git = (cwd: string, ...args: string[]) => {
  const run = Bun.spawnSync(["git", "-c", "user.email=t@t", "-c", "user.name=t", ...args], { cwd })
  if (run.exitCode !== 0) throw new Error(run.stderr.toString())
  return run.stdout.toString().trim()
}

// A main checkout with a remote, and a worktree on branch PG-1-thing whose one commit is not pushed; its holders call that commit's PR merged, so a test of the holders meets no landed check.
const withWorktree = (name = "pg-1", branch = "PG-1-thing") => {
  const roots = machine()
  const remote = join(roots.root, "remote.git")
  git(roots.root, "init", "--bare", "-q", remote)
  git(roots.main, "init", "-q", "-b", "canary")
  file(join(roots.main, "README.md"))
  git(roots.main, "add", ".")
  git(roots.main, "commit", "-qm", "init")
  git(roots.main, "remote", "add", "origin", remote)
  git(roots.main, "push", "-q", "origin", "canary")
  const wt = join(roots.main, ".claude", "worktrees", name)
  git(roots.main, "worktree", "add", "-q", "-b", branch, wt)
  file(join(wt, "new.txt"))
  git(wt, "add", ".")
  git(wt, "commit", "-qm", "work")
  const roster = join(roots.root, "roster.json")
  writeFileSync(roster, JSON.stringify({ agents: [] }))
  const holders = {
    clones: (): Clone[] => [],
    discard: false,
    live: ["working"],
    merged: (_sha: string, _at: string): boolean | null => true,
    places: (): string[] => [],
    procs: [] as Proc[] | null,
    roster,
  }
  return { holders, roots, wt }
}

// A carve-out table for the mechanism's own cases: one script's builds folder, under a cap of 3 files and 100 bytes.
const TABLE: Record<string, CarveOut> = {
  builder: { bytes: 100, files: 3, folder: "ops/builds" },
  trashy: { bytes: 100, files: 3, folder: "." },
}
const carved = { ...opts, carveOut: "builder" }

describe("a carve-out", () => {
  test("lets an entry directly in its folder through, records it, and restore puts it back", () => {
    const roots = machine()
    const path = file(join(roots.home, ".playground", "ops", "builds", "abc", "web"))
    const moved = quarantine(join(path, ".."), carved, roots, { carveOuts: TABLE, now: NOW })
    expect(moved).toMatchObject({ files: 1 })
    expect(existsSync(path)).toBe(false)
    const [entry] = listTrash(roots.trash)
    expect(entry).toMatchObject({ carveOut: "builder", path: join(path, "..") })
    expect(restore(entry!.id, roots, TABLE)).toEqual({ path: join(path, "..") })
    expect(readFileSync(path, "utf8")).toBe("x")
  })

  test("without its name the same entry stays protected", () => {
    const roots = machine()
    const path = file(join(roots.home, ".playground", "ops", "builds", "abc"))
    expect(quarantine(path, opts, roots, { carveOuts: TABLE, now: NOW })).toMatchObject({
      kind: "protected",
    })
    expect(existsSync(path)).toBe(true)
  })

  test.each([
    ["its folder itself", (home: string) => join(home, ".playground", "ops", "builds")],
    ["its parent", (home: string) => join(home, ".playground", "ops")],
    [
      "a sibling folder's entry",
      (home: string) => join(home, ".playground", "ops", "other", "abc"),
    ],
    [
      "an entry deeper in its folder",
      (home: string) => join(home, ".playground", "ops", "builds", "abc", "web"),
    ],
  ])("refuses %s and moves nothing", (_, pathOf) => {
    const roots = machine()
    file(join(roots.home, ".playground", "ops", "builds", "abc", "web", "x"))
    file(join(roots.home, ".playground", "ops", "other", "abc", "x"))
    const path = pathOf(roots.home)
    expect(quarantine(path, carved, roots, { carveOuts: TABLE, now: NOW })).toMatchObject({
      kind: "protected",
    })
    expect(existsSync(path)).toBe(true)
    expect(listTrash(roots.trash)).toEqual([])
  })

  test.each([
    ["files", (dir: string) => ["a", "b", "c", "d"].forEach((name) => file(join(dir, name)))],
    ["bytes", (dir: string) => void file(join(dir, "big"), "x".repeat(101))],
  ])("refuses an entry over its cap in %s as a tripwire", (_, fill) => {
    const roots = machine()
    const dir = join(roots.home, ".playground", "ops", "builds", "abc")
    fill(dir)
    expect(quarantine(dir, carved, roots, { carveOuts: TABLE, now: NOW })).toMatchObject({
      kind: "tripwire",
      refused: expect.stringContaining("builder carve-out's cap"),
    })
    expect(existsSync(dir)).toBe(true)
  })

  test("follows a data folder outside HOME", () => {
    const roots = { ...machine(), trash: "" }
    roots.trash = join(roots.root, "data", "trash")
    const path = file(join(roots.root, "data", "ops", "builds", "abc"))
    expect(quarantine(path, carved, roots, { carveOuts: TABLE, now: NOW })).toMatchObject({
      files: 1,
    })
    const home = file(join(roots.home, ".playground", "ops", "builds", "abc"))
    expect(quarantine(home, carved, roots, { carveOuts: TABLE, now: NOW })).toMatchObject({
      kind: "protected",
    })
  })

  test("refuses a name no carve-out has, a link out of its folder, and the trash in its folder", () => {
    const roots = machine()
    const path = file(join(roots.home, ".playground", "ops", "builds", "abc"))
    expect(
      quarantine(path, { ...opts, carveOut: "nobody" }, roots, { carveOuts: TABLE, now: NOW }),
    ).toMatchObject({
      kind: "protected",
      refused: expect.stringContaining("no carve-out is named"),
    })
    const link = join(roots.home, ".playground", "ops", "builds", "ssh")
    symlinkSync(join(roots.home, ".ssh"), link)
    expect(quarantine(link, carved, roots, { carveOuts: TABLE, now: NOW })).toMatchObject({
      kind: "protected",
    })
    mkdirSync(roots.trash, { recursive: true })
    expect(
      quarantine(roots.trash, { ...opts, carveOut: "trashy" }, roots, {
        carveOuts: TABLE,
        now: NOW,
      }),
    ).toMatchObject({ kind: "protected" })
    expect(existsSync(join(roots.home, ".ssh", "id_ed25519"))).toBe(true)
    expect(existsSync(roots.trash)).toBe(true)
  })
})

// Every real carve-out: one exact folder in the data folder or HOME, a cap within the tripwire's, its own entry let through, and its parent, a sibling and an entry over its cap refused.
describe.each(Object.entries(CARVE_OUTS))("the %s carve-out", (name, carve) => {
  test("names one exact folder in the data folder or HOME, beside the trash, under a cap within the tripwire's", () => {
    const parts = carve.folder.split("/")
    expect(parts.every((part) => part && part !== "." && part !== "..")).toBe(true)
    expect(parts[0]).not.toBe("trash")
    expect(carve.files).toBeLessThanOrEqual(LIMITS.files)
    expect(carve.bytes).toBeLessThanOrEqual(LIMITS.bytes)
  })

  test("lets its own entry through and refuses its parent, a sibling and an entry over its cap", () => {
    const roots = machine()
    const folder = join(roots.home, carve.home ? "" : ".playground", carve.folder)
    // a named carve-out's own entry is the file its pattern takes: a Playground plist or unit, a kept page or a WhatsApp file
    const named = (stem: string) =>
      [
        `com.playground.${stem}.plist`,
        `com.playground.${stem}.service`,
        `${stem}.html`,
        `2026-11-11T19-00-00-000Z-0a1b2c3d.${stem}`,
      ].find((n) => carve.name!.test(n))!
    const own = file(join(folder, carve.name ? named("own") : "own"))
    const sibling = file(join(folder, "..", "sibling-of-carve-out", "own"))
    const over = join(folder, carve.name ? named("over") : "over")
    // sparse, since a carve-out's cap can be 2 GB
    if (carve.name) truncateSync(file(over), carve.bytes + 1)
    else file(join(over, "big"), "x".repeat(Math.min(carve.bytes + 1, 4096)))
    if (!carve.name && carve.bytes >= 4096)
      for (let i = 0; i <= carve.files; i++) file(join(over, `f${i}`))
    const carved = { ...opts, carveOut: name }
    expect(quarantine(own, carved, roots, { now: NOW })).toMatchObject({ files: 1 })
    expect(quarantine(join(folder, ".."), carved, roots, { now: NOW })).toMatchObject({
      kind: "protected",
    })
    expect(quarantine(sibling, carved, roots, { now: NOW })).toMatchObject({ kind: "protected" })
    expect(quarantine(over, { ...carved, session: "over-cap" }, roots, { now: NOW })).toMatchObject(
      {
        kind: "tripwire",
      },
    )
  })

  // #2238: a carve-out whose folder is a symlink into a protected folder would move a file out of the link's target, so every carve-out takes its folder only as a real one, and its refusal names the link and where it leads.
  test.each([".ssh", ".config"])(
    "refuses its folder as a symlink into %s, and the target keeps its file",
    (target) => {
      const roots = machine()
      const folder = join(roots.home, carve.home ? "" : ".playground", carve.folder)
      const into = join(roots.home, target)
      const entry = carve.name
        ? [
            `com.playground.x.plist`,
            `com.playground.x.service`,
            `notes.html`,
            `2026-11-11T19-00-00-000Z-0a1b2c3d.ogg`,
          ].find((n) => carve.name!.test(n))!
        : "notes"
      const kept = file(join(into, entry), "secret")
      mkdirSync(dirname(folder), { recursive: true })
      symlinkSync(into, folder)
      const moved = quarantine(join(folder, entry), { ...opts, carveOut: name }, roots, {
        now: NOW,
      })
      expect(moved).toMatchObject({
        kind: "protected",
        refused: expect.stringContaining(
          `${folder}, the ${name} carve-out's folder, goes through the symlink ${folder} and leads to ${into}`,
        ),
      })
      expect(readFileSync(kept, "utf8")).toBe("secret")
    },
  )
})

// jobs.ts boots out a turned-off launchd job and moves its installed plist from HOME's LaunchAgents, which holds every other app's agents too.
test("the jobs-installed carve-out moves only a plain com.playground plist, and restore puts it back", () => {
  const roots = machine()
  const agents = join(roots.home, "Library", "LaunchAgents")
  const named = { ...opts, carveOut: "jobs-installed" }
  const ours = file(join(agents, "com.playground.ops-x.plist"), "ours")
  const theirs = file(join(agents, "com.other.agent.plist"), "theirs")
  const folder = join(agents, "com.playground.ops-dir.plist")
  file(join(folder, "a"))
  const link = join(agents, "com.playground.ops-link.plist")
  symlinkSync(theirs, link)
  for (const path of [theirs, folder, link])
    expect(quarantine(path, named, roots, { now: NOW })).toMatchObject({
      kind: "protected",
      refused: expect.stringContaining("not a file the jobs-installed carve-out names"),
    })
  expect(readFileSync(theirs, "utf8")).toBe("theirs")
  expect(existsSync(join(folder, "a"))).toBe(true)
  expect(quarantine(ours, named, roots, { now: NOW })).toMatchObject({ files: 1 })
  expect(existsSync(ours)).toBe(false)
  const [entry] = listTrash(roots.trash)
  expect(restore(entry!.id, roots)).toEqual({ path: ours })
  expect(readFileSync(ours, "utf8")).toBe("ours")
})

// #2238: on Linux ~/.config is often a dotfiles link. Into a protected folder the jobs-units refusal names the link on the way and where it leads, for Ops to act on; into a folder nothing protects, the unit moves as before.
test("the jobs-units carve-out names the link and its real path behind a linked parent, and a link to an unprotected folder still moves", () => {
  const roots = machine()
  const link = join(roots.home, ".config", "systemd")
  const folder = join(link, "user")
  const unit = "com.playground.x.service"
  const units = { ...opts, carveOut: "jobs-units" }
  const protectedDots = join(roots.home, ".playground", "dotfiles", "systemd")
  const kept = file(join(protectedDots, "user", unit), "unit")
  symlinkSync(protectedDots, link)
  expect(quarantine(join(folder, unit), units, roots, { now: NOW })).toMatchObject({
    kind: "protected",
    refused: expect.stringContaining(
      `${folder}, the jobs-units carve-out's folder, goes through the symlink ${link} and leads to ${join(protectedDots, "user")}`,
    ),
  })
  expect(readFileSync(kept, "utf8")).toBe("unit")
  const plainDots = join(roots.root, "dotfiles", "systemd")
  file(join(plainDots, "user", unit), "unit")
  rmSync(link)
  symlinkSync(plainDots, link)
  expect(quarantine(join(folder, unit), units, roots, { now: NOW })).toMatchObject({ files: 1 })
  expect(existsSync(join(plainDots, "user", unit))).toBe(false)
})

// #2203: on Linux jobs.ts disables a turned-off job and moves its unit from ~/.config/systemd/user, which holds every other user unit too.
test("the jobs-units carve-out moves only a plain com.playground unit, and restore puts it back", () => {
  const roots = machine()
  const units = join(roots.home, ".config", "systemd", "user")
  const named = { ...opts, carveOut: "jobs-units" }
  const ours = file(join(units, "com.playground.ops-x.service"), "ours")
  const theirs = file(join(units, "syncthing.service"), "theirs")
  const plist = file(join(units, "com.playground.ops-x.plist"), "plist")
  const folder = join(units, "com.playground.ops-dir.service")
  file(join(folder, "a"))
  const link = join(units, "com.playground.ops-link.service")
  symlinkSync(theirs, link)
  const deeper = file(join(units, "default.target.wants", "com.playground.ops-x.service"))
  for (const path of [theirs, plist, folder, link])
    expect(quarantine(path, named, roots, { now: NOW })).toMatchObject({
      kind: "protected",
      refused: expect.stringContaining("not a file the jobs-units carve-out names"),
    })
  expect(quarantine(deeper, named, roots, { now: NOW })).toMatchObject({ kind: "protected" })
  expect(readFileSync(theirs, "utf8")).toBe("theirs")
  expect(existsSync(join(folder, "a"))).toBe(true)
  expect(existsSync(deeper)).toBe(true)
  expect(quarantine(ours, named, roots, { now: NOW })).toMatchObject({ files: 1 })
  expect(existsSync(ours)).toBe(false)
  const [entry] = listTrash(roots.trash)
  expect(restore(entry!.id, roots)).toEqual({ path: ours })
  expect(readFileSync(ours, "utf8")).toBe("ours")
})

test("linkPlaces lists each marked scratch folder in a temp folder, and each session's scratchpad with the folders directly in it", () => {
  const roots = machine()
  const tmp = join(roots.root, "tmp")
  mkdirSync(tmp)
  const marked = makeScratch("audit-base-", tmp)
  mkdirSync(join(tmp, "unmarked"))
  const pad = join(roots.root, "claude-501", "-Users-x-playground", "session-1", "scratchpad")
  mkdirSync(join(pad, "canary"), { recursive: true })
  file(join(pad, "notes.md"))
  mkdirSync(join(roots.root, "claude-501", "-Users-x-playground", "session-2"))
  expect(linkPlaces([tmp, tmp], join(roots.root, "claude-501"))).toEqual([
    marked,
    pad,
    join(pad, "canary"),
  ])
  expect(linkPlaces([join(roots.root, "none")], join(roots.root, "none"))).toEqual([])
})

describe("worktreeRefusal", () => {
  test("refuses when the roster cannot be read", () => {
    const { holders, roots, wt } = withWorktree()
    writeFileSync(holders.roster, "{not json")
    expect(worktreeRefusal(wt, roots, holders)).toContain("roster")
    expect(worktreeRefusal(wt, roots, { ...holders, roster: join(roots.root, "none") })).toContain(
      "roster",
    )
  })

  test("refuses a folder outside .claude/worktrees", () => {
    const { holders, roots } = withWorktree()
    expect(worktreeRefusal(join(roots.home, "x"), roots, holders)).toContain(".claude/worktrees")
  })

  // PG-1419: a merged or closed PR frees its worktree from a row naming its branch or that PR's own number, and says so
  test("a freed worktree passes a live row naming it by branch or by the freed PR, and a row by name or by another PR still holds it", () => {
    const { holders, roots, wt } = withWorktree()
    git(wt, "push", "-q", "origin", "PG-1-thing")
    const rosterOf = (agents: object[]) => writeFileSync(holders.roster, JSON.stringify({ agents }))
    const said: string[] = []
    const freedBy = (number: number, head = git(wt, "rev-parse", "HEAD")) => ({
      ...holders,
      freed: { head, number, state: "MERGED" as const },
      note: (line: string) => void said.push(line.slice(line.indexOf(" is freed"))),
    })
    rosterOf([{ branch: "PG-1-thing", name: "abc123-worker", status: "working" }])
    expect(worktreeRefusal(wt, roots, freedBy(1))).toBeNull()
    rosterOf([{ name: "x9y8z7-reviewer", pr: "https://github.com/o/r/pull/1", status: "working" }])
    expect(worktreeRefusal(wt, roots, freedBy(1))).toBeNull()
    expect(said).toEqual([
      " is freed by #1, which reads MERGED, past abc123-worker's roster row (working)",
      " is freed by #1, which reads MERGED, past x9y8z7-reviewer's roster row (working)",
    ])
    expect(worktreeRefusal(wt, roots, freedBy(2))).toContain("x9y8z7-reviewer")
    rosterOf([{ name: "pg-1", status: "working" }])
    expect(worktreeRefusal(wt, roots, freedBy(1))).toContain("pg-1")
  })

  // PG-1419: commits past the merged PR's head keep the row's hold, named with them, so a discard cannot take unmerged work
  test("a freed PR whose head the worktree has moved past keeps a row naming its branch, its commit named, and a row by name still holds it plainly", () => {
    const { holders, roots, wt } = withWorktree()
    git(wt, "push", "-q", "origin", "PG-1-thing")
    const freed = { head: git(wt, "rev-parse", "HEAD~1"), number: 1, state: "MERGED" as const }
    const rosterOf = (agents: object[]) => writeFileSync(holders.roster, JSON.stringify({ agents }))
    rosterOf([{ branch: "PG-1-thing", name: "abc123-worker", status: "working" }])
    expect(worktreeRefusal(wt, roots, { ...holders, freed })).toBe(
      `${wt} is held by abc123-worker, which the roster lists as working, and its commits past merged PR #1's head stay: ${git(wt, "rev-parse", "--short", "HEAD")}`,
    )
    rosterOf([{ name: "pg-1", status: "working" }])
    expect(worktreeRefusal(wt, roots, { ...holders, freed })).toBe(
      `${wt} is held by pg-1, which the roster lists as working, by its name`,
    )
  })

  // PG-2017: a clean detached checkout at a commit origin/canary holds is a reader of canary, not the row's work; each broken condition keeps the hold. The row holds by the folder's name, since a detached tree reads no branch.
  test("a clean detached checkout at a commit origin/canary holds passes a live row whole, and a dirty, untracked, branched or past-canary one keeps it", () => {
    const row = [{ name: "pg-1", status: "working" }]
    const withRow = () => {
      const w = withWorktree()
      writeFileSync(w.holders.roster, JSON.stringify({ agents: row }))
      return w
    }
    const clean = withRow()
    git(clean.wt, "checkout", "-q", "--detach", "origin/canary")
    expect(worktreeRefusal(clean.wt, clean.roots, clean.holders)).toBeNull()
    const dirty = withRow()
    git(dirty.wt, "checkout", "-q", "--detach", "origin/canary")
    file(join(dirty.wt, "README.md"), "dirty")
    expect(worktreeRefusal(dirty.wt, dirty.roots, dirty.holders)).toContain("is held by pg-1")
    const untracked = withRow()
    git(untracked.wt, "checkout", "-q", "--detach", "origin/canary")
    file(join(untracked.wt, "extra.txt"), "x")
    expect(worktreeRefusal(untracked.wt, untracked.roots, untracked.holders)).toContain(
      "is held by pg-1",
    )
    const branched = withRow()
    git(branched.wt, "checkout", "-q", "-B", "PG-1-thing", "origin/canary")
    expect(worktreeRefusal(branched.wt, branched.roots, branched.holders)).toContain(
      "is held by pg-1",
    )
    const past = withRow()
    git(past.wt, "checkout", "-q", "--detach", "PG-1-thing")
    expect(worktreeRefusal(past.wt, past.roots, past.holders)).toContain("is held by pg-1")
  })

  // status.showUntrackedFiles=no hides an untracked file from a plain git status --porcelain, so both clean-tree reads name every untracked file themselves.
  test("an untracked file counts under status.showUntrackedFiles=no: it keeps a live row's hold on a detached canary checkout, and is named as an uncommitted change", () => {
    const held = withWorktree()
    git(held.roots.main, "config", "status.showUntrackedFiles", "no")
    writeFileSync(
      held.holders.roster,
      JSON.stringify({ agents: [{ name: "pg-1", status: "working" }] }),
    )
    git(held.wt, "checkout", "-q", "--detach", "origin/canary")
    file(join(held.wt, "extra.txt"), "x")
    expect(worktreeRefusal(held.wt, held.roots, held.holders)).toContain("is held by pg-1")
    const changed = withWorktree()
    git(changed.roots.main, "config", "status.showUntrackedFiles", "no")
    file(join(changed.wt, "extra.txt"), "x")
    expect(worktreeRefusal(changed.wt, changed.roots, changed.holders)).toContain(
      "holds 1 uncommitted change (extra.txt)",
    )
  })

  test("refuses a worktree a live session holds by branch, by name, or by a process's folder", () => {
    const { holders, roots, wt } = withWorktree()
    git(wt, "push", "-q", "origin", "PG-1-thing")
    const rosterOf = (agents: object[]) => writeFileSync(holders.roster, JSON.stringify({ agents }))
    rosterOf([{ branch: "PG-1-thing", name: "abc123-worker", status: "working" }])
    expect(worktreeRefusal(wt, roots, holders)).toContain("abc123-worker")
    rosterOf([{ name: "pg-1", status: "working" }])
    expect(worktreeRefusal(wt, roots, holders)).toContain("pg-1")
    rosterOf([
      null,
      { name: "x9y8z7-reviewer", pr: "https://github.com/o/r/pull/1", status: "working" },
    ])
    expect(worktreeRefusal(wt, roots, holders)).toContain("x9y8z7-reviewer")
    rosterOf([{ name: "x9y8z7-reviewer", pr: "https://github.com/o/r/pull/11", status: "working" }])
    expect(worktreeRefusal(wt, roots, holders)).toBeNull()
    // the merging worker of the PR whose checker used the worktree holds it by that PR's number alone, which counts for any other PR
    rosterOf([{ name: "abc123-worker", pr: "https://github.com/o/r/pull/1", status: "working" }])
    const of = (pr: string) => worktreeRefusal(wt, roots, { ...holders, pr })
    expect(of("https://github.com/o/r/pull/1")).toBeNull()
    expect(of("https://github.com/o/r/pull/2")).toContain("abc123-worker")
    rosterOf([
      {
        branch: "PG-1-thing",
        name: "abc123-worker",
        pr: "https://github.com/o/r/pull/1",
        status: "working",
      },
    ])
    expect(of("https://github.com/o/r/pull/1")).toContain("abc123-worker")
    rosterOf([{ branch: "PG-1-thing", name: "abc123-worker", status: "ended" }])
    expect(worktreeRefusal(wt, roots, holders)).toBeNull()
    expect(
      worktreeRefusal(wt, roots, { ...holders, procs: [proc(7, "zsh", join(wt, "packages"))] }),
    ).toContain("pid 7")
    expect(worktreeRefusal(wt, roots, { ...holders, procs: null })).toContain("process")
  })

  // PG-3719: a row holds by its PR only on the worktree's repo and at the worktree's own number, so a fork's PR 3 never holds PG-3699-text3 by the digit its slug ends in
  test("a row on another repo, or with a number that is not the worktree's, does not hold it; the same repo's matching PR does", () => {
    const { holders, roots, wt } = withWorktree("PG-3699-text3", "PG-3699-text3")
    git(wt, "push", "-q", "origin", "PG-3699-text3")
    git(roots.main, "remote", "set-url", "origin", "https://github.com/o/r.git")
    const rosterOf = (pr: string) =>
      writeFileSync(
        holders.roster,
        JSON.stringify({ agents: [{ name: "k3m9qa-reviewer", pr, status: "working" }] }),
      )
    rosterOf("https://github.com/x/fork/pull/3")
    expect(worktreeRefusal(wt, roots, holders)).toBeNull()
    rosterOf("https://github.com/o/r/pull/3")
    expect(worktreeRefusal(wt, roots, holders)).toBeNull()
    rosterOf("https://github.com/x/fork/pull/3699")
    expect(worktreeRefusal(wt, roots, holders)).toBeNull()
    rosterOf("https://github.com/o/r/pull/3699")
    expect(worktreeRefusal(wt, roots, holders)).toContain("k3m9qa-reviewer")
    rosterOf("https://github.com/o/r/pull/3721")
    expect(worktreeRefusal(wt, roots, { ...holders, ownPr: 3721 })).toContain("k3m9qa-reviewer")
    // a fork's clone reviews its upstream's PRs, so any remote's repo counts
    git(roots.main, "remote", "add", "upstream", "git@github.com:x/fork.git")
    rosterOf("https://github.com/x/fork/pull/3699")
    expect(worktreeRefusal(wt, roots, holders)).toContain("k3m9qa-reviewer")
  })

  // PG-2154: a checker serves every PR in its prs list, so a PR there holds the clone as its pr does, and --pr lifts it the same way
  test("a live row holds a worktree by a PR in its prs list, a row whose pr and prs leave it out does not, and --pr lifts a prs hold as it lifts a pr one", () => {
    const { holders, roots, wt } = withWorktree()
    git(wt, "push", "-q", "origin", "PG-1-thing")
    const rosterOf = (agents: object[]) => writeFileSync(holders.roster, JSON.stringify({ agents }))
    const url = (n: number) => `https://github.com/o/r/pull/${n}`
    rosterOf([{ name: "x9y8z7-reviewer", pr: url(11), prs: [url(11), url(1)], status: "working" }])
    expect(worktreeRefusal(wt, roots, holders)).toContain("x9y8z7-reviewer")
    rosterOf([{ name: "x9y8z7-reviewer", prs: [url(1)], status: "working" }])
    expect(worktreeRefusal(wt, roots, holders)).toContain("x9y8z7-reviewer")
    rosterOf([{ name: "x9y8z7-reviewer", pr: url(11), prs: [url(11), url(12)], status: "working" }])
    expect(worktreeRefusal(wt, roots, holders)).toBeNull()
    rosterOf([{ name: "abc123-worker", pr: url(11), prs: [url(11), url(1)], status: "working" }])
    const of = (pr: string) => worktreeRefusal(wt, roots, { ...holders, pr })
    expect(of(url(1))).toBeNull()
    expect(of(url(2))).toContain("abc123-worker")
    // the lift frees the one PR it names: another PR in the same prs list that names the folder still holds it
    const other = "https://github.com/o/other/pull/1"
    rosterOf([{ name: "abc123-worker", prs: [url(1), other], status: "working" }])
    expect(of(url(1))).toContain("abc123-worker")
    expect(of(other)).toContain("abc123-worker")
  })

  test("rowPullRequests reads a row's pr and every pull request in its prs once each, leaving out an issue's URL, an extension item and a non-string", () => {
    const url = (n: number) => `https://github.com/o/r/pull/${n}`
    expect(
      rowPullRequests({
        pr: url(1),
        prs: [url(1), url(2), "https://github.com/o/r/issues/3", "home/doc/plan-x", 4],
      }),
    ).toEqual([url(1), url(2)])
    expect(rowPullRequests({ prs: "not a list" })).toEqual([])
    expect(rowPullRequests({})).toEqual([])
  })

  test("a live session holds a folder by its name only when the slug after PG-<n>- is that name or starts with it and a dash", () => {
    const { holders, roots } = withWorktree()
    // [folder, branch, live session, held]
    const cases: [string, string, string, boolean][] = [
      ["PG-864-second-dispatcher", "PG-864-second-dispatcher", "dispatcher", false],
      ["PG-5-splint", "PG-5-splint", "lint", false],
      ["PG-6-lintdesk", "PG-6-lintdesk", "lint", false],
      ["PG-12-lint", "PG-12-lint", "lint", true],
      ["PG-13-lint-job", "PG-13-lint-job", "lint", true],
      ["PG-14-misc", "PG-14-lint-fix", "lint", true],
    ]
    const seen = cases.map(([folder, branch, name]) => {
      const at = join(roots.main, ".claude", "worktrees", folder)
      git(roots.main, "worktree", "add", "-q", "-b", branch, at)
      writeFileSync(holders.roster, JSON.stringify({ agents: [{ name, status: "working" }] }))
      const holds = `${at} is held by ${name}, which the roster lists as working, by its name`
      return [folder, worktreeRefusal(at, roots, holders) === holds]
    })
    expect(seen).toEqual(cases.map(([folder, , , held]) => [folder, held]))
  })

  // A manager seat names the work it routes, not a worktree, so its name holds none, while its branch or PR still does
  describe("a manager seat's name", () => {
    const seat = (folder: string, agent: object) => {
      const { holders, roots } = withWorktree()
      const at = join(roots.main, ".claude", "worktrees", folder)
      git(roots.main, "worktree", "add", "-q", "-b", folder, at)
      writeFileSync(holders.roster, JSON.stringify({ agents: [agent] }))
      return { at, holders, roots }
    }

    test.each(ROSTER_KINDS.filter(hasManagerRole))(
      "a live %s row holds no worktree by its name alone",
      (kind) => {
        const { at, holders, roots } = seat(`PG-9-${kind}-thing`, {
          kind,
          name: kind,
          status: "working",
        })
        const freed = { head: git(at, "rev-parse", "HEAD"), number: 9, state: "MERGED" as const }
        expect(worktreeRefusal(at, roots, { ...holders, freed })).toBeNull()
      },
    )

    test("a live ops row whose branch is the worktree's still holds it", () => {
      const { at, holders, roots } = seat("PG-9-ops-thing", {
        branch: "PG-9-ops-thing",
        kind: "ops",
        name: "ops",
        status: "working",
      })
      expect(worktreeRefusal(at, roots, holders)).toBe(
        `${at} is held by ops, which the roster lists as working, by its branch PG-9-ops-thing`,
      )
    })

    test("a live worker row still holds a worktree by its name", () => {
      const { at, holders, roots } = seat("PG-9-ab12cd-worker-x", {
        kind: "worker",
        name: "ab12cd-worker",
        status: "working",
      })
      expect(worktreeRefusal(at, roots, holders)).toBe(
        `${at} is held by ab12cd-worker, which the roster lists as working, by its name`,
      )
    })
  })

  test("refuses a worktree a running node_modules clone reads from or copies into, naming the clone, and lets it go once the clone is gone", () => {
    const { holders, roots, wt } = withWorktree()
    git(wt, "push", "-q", "origin", "PG-1-thing")
    const other = join(roots.main, ".claude", "worktrees", "pg-2")
    const clone = (source: string, destination: string): Clone => ({
      destination,
      pid: 4242,
      source,
      who: "k3m9px-worker",
    })
    expect(worktreeRefusal(wt, roots, { ...holders, clones: () => [clone(wt, other)] })).toBe(
      `${wt} is held by k3m9px-worker's node_modules clone (pid 4242) from ${wt} into ${other}`,
    )
    expect(worktreeRefusal(wt, roots, { ...holders, clones: () => [clone(other, wt)] })).toContain(
      `from ${other} into ${wt}`,
    )
    expect(
      worktreeRefusal(wt, roots, { ...holders, clones: () => [clone(other, roots.main)] }),
    ).toBeNull()
    expect(worktreeRefusal(wt, roots, holders)).toBeNull()
  })

  test("names a holder's pid and command, and an agent-browser daemon's session and the close that frees it", () => {
    const { holders, roots, wt } = withWorktree()
    git(wt, "push", "-q", "origin", "PG-1-thing")
    const refusal = (...procs: Proc[]) => worktreeRefusal(wt, roots, { ...holders, procs })
    const away = proc(3, "zsh", roots.home)
    expect(refusal(away)).toBeNull()
    expect(refusal(away, proc(41, "bun run dev", join(wt, "api")))).toBe(
      `${wt} is held by pid 41 (bun run dev) working in ${join(wt, "api")}`,
    )
    const long = `/opt/chrome/Google Chrome for Testing --type=renderer ${"--flag ".repeat(30)}`
    expect(refusal(proc(42, long, wt))).toBe(
      `${wt} is held by pid 42 (${long.slice(0, 117)}...) working in ${wt}`,
    )
    const daemon = "/x/node_modules/agent-browser/bin/agent-browser-darwin-arm64"
    const bySocket = proc(43, daemon, wt, ["/h/.agent-browser/verify-1-shots.sock"])
    expect(refusal(proc(42, long, wt), bySocket)).toBe(
      `${wt} is held by pid 43 (${daemon}) working in ${wt}: agent-browser session verify-1-shots, which agent-browser --session verify-1-shots close frees`,
    )
    expect(refusal(proc(44, "agent-browser --session s2 open http://x", wt))).toContain(
      "agent-browser --session s2 close",
    )
    // a bare daemon with no --session and no .sock shows no name, so the line names none and has the reader close their own
    const bare = refusal(proc(45, daemon, wt))
    expect(bare).toBe(
      `${wt} is held by pid 45 (${daemon}) working in ${wt}: an agent-browser session whose name it does not show, so close your own by its name: agent-browser --session <your-name> close`,
    )
    expect(bare).not.toContain("default")
  })

  test("refuses a worktree another worktree's node_modules links into, naming the link", () => {
    const { holders, roots, wt } = withWorktree()
    mkdirSync(join(wt, "node_modules"))
    const sibling = join(roots.main, ".claude", "worktrees", "pg-2")
    mkdirSync(sibling)
    const link = join(sibling, "node_modules")
    symlinkSync(join(wt, "node_modules"), link)
    expect(worktreeRefusal(wt, roots, holders)).toBe(
      `${wt} is linked into by ${link} -> ${join(wt, "node_modules")}: repoint or remove each link first`,
    )
    expect(worktreeRefusal(wt, roots, { ...holders, discard: true })).toContain("is linked into by")
  })

  test("refuses a worktree a scratch folder's copy links into, one level down its node_modules", () => {
    const { holders, roots, wt } = withWorktree()
    mkdirSync(join(wt, "node_modules", "zod"), { recursive: true })
    const copy = join(roots.root, "scratch", "canary")
    mkdirSync(join(copy, "node_modules"), { recursive: true })
    const link = join(copy, "node_modules", "zod")
    symlinkSync(join(wt, "node_modules", "zod"), link)
    expect(worktreeRefusal(wt, roots, { ...holders, places: () => [copy] })).toBe(
      `${wt} is linked into by ${link} -> ${join(wt, "node_modules", "zod")}: repoint or remove each link first`,
    )
  })

  test("names the first three links and counts the rest", () => {
    const { holders, roots, wt } = withWorktree()
    const copy = join(roots.root, "scratch", "canary")
    mkdirSync(copy, { recursive: true })
    for (const n of [1, 2, 3, 4, 5]) symlinkSync(wt, join(copy, `l${n}`))
    const refusal = worktreeRefusal(wt, roots, { ...holders, places: () => [copy] })
    expect(refusal).toStartWith(`${wt} is linked into by ${join(copy, "l1")} -> ${wt}, `)
    expect(refusal).toEndWith(", and 2 more: repoint or remove each link first")
  })

  test("moves a worktree no link points into: a missing target, another worktree and its own links pass", () => {
    const { holders, roots, wt } = withWorktree()
    writeFileSync(join(roots.main, ".git", "info", "exclude"), "node_modules\n")
    mkdirSync(join(wt, "node_modules"))
    symlinkSync(join(wt, "README.md"), join(wt, "node_modules", "own"))
    const other = join(roots.main, ".claude", "worktrees", "pg-3")
    mkdirSync(join(other, "node_modules"), { recursive: true })
    const sibling = join(roots.main, ".claude", "worktrees", "pg-2")
    mkdirSync(sibling)
    symlinkSync(join(other, "node_modules"), join(sibling, "node_modules"))
    symlinkSync(join(wt, "gone"), join(sibling, "dangling"))
    const copy = join(roots.root, "scratch", "canary")
    mkdirSync(copy, { recursive: true })
    symlinkSync(join(roots.root, "remote.git"), join(copy, "remote"))
    const places = () => [copy, join(roots.root, "missing")]
    expect(worktreeRefusal(wt, roots, { ...holders, places })).toBeNull()
    expect(quarantine(wt, { ...opts, worktree: { ...holders, places } }, roots)).toHaveProperty(
      "id",
    )
  })

  test("quarantine runs the holder check itself, so a held worktree stays", () => {
    const { holders, roots, wt } = withWorktree()
    git(wt, "push", "-q", "origin", "PG-1-thing")
    writeFileSync(
      holders.roster,
      JSON.stringify({
        agents: [
          { name: "x9y8z7-reviewer", pr: "https://github.com/o/r/pull/1", status: "working" },
        ],
      }),
    )
    expect(quarantine(wt, { ...opts, worktree: holders }, roots, { now: NOW })).toMatchObject({
      refused: expect.stringContaining("x9y8z7-reviewer"),
    })
    expect(existsSync(wt)).toBe(true)
  })

  test("quarantine reads the clones again right before the move, so a clone that starts during the walk keeps the worktree", () => {
    const { holders, roots, wt } = withWorktree()
    git(wt, "push", "-q", "origin", "PG-1-thing")
    const other = join(roots.main, ".claude", "worktrees", "pg-2")
    const running: Clone[] = []
    const late = { ...holders, clones: () => running }
    // the volume check runs after the walk and before the move, so a clone registered there started inside the window
    const dev = () => {
      running.splice(0, running.length, {
        destination: other,
        pid: 4242,
        source: wt,
        who: "k3m9px-worker",
      })
      return 1
    }
    expect(quarantine(wt, { ...opts, worktree: late }, roots, { dev, now: NOW })).toEqual({
      kind: "refused",
      refused: `${wt} is held by k3m9px-worker's node_modules clone (pid 4242) from ${wt} into ${other}`,
    })
    expect(existsSync(wt)).toBe(true)
    const moved = quarantine(wt, { ...opts, worktree: holders }, roots, { dev: () => 1, now: NOW })
    expect("refused" in moved ? moved.refused : "moved").toBe("moved")
    const { files, size } = moved as Quarantined
    expect(files).toBeGreaterThan(1)
    expect(size).toBeGreaterThan(0)
    expect(listTrash(roots.trash).find((e) => e.path === wt)).toMatchObject({ files, size })
  })

  test("refuses a dirty worktree, naming its changes and --discard, and --discard lets it go", () => {
    const { holders, roots, wt } = withWorktree()
    file(join(wt, "wip.txt"))
    expect(worktreeRefusal(wt, roots, holders)).toBe(
      `${wt} holds 1 uncommitted change (wip.txt): playground rm --worktree ${wt} --discard removes it anyway, its commits no remote holds kept first in a git bundle beside it in the trash`,
    )
    for (const name of ["new.txt", "b", "c", "d"]) file(join(wt, name), "changed")
    expect(worktreeRefusal(wt, roots, holders)).toBe(
      `${wt} holds 5 uncommitted changes (new.txt, b, c, and 2 more): playground rm --worktree ${wt} --discard removes it anyway, its commits no remote holds kept first in a git bundle beside it in the trash`,
    )
    expect(worktreeRefusal(wt, roots, { ...holders, discard: true })).toBeNull()
    const moved = quarantine(wt, { ...opts, worktree: { ...holders, discard: true } }, roots, {
      now: NOW,
    })
    expect(moved).toHaveProperty("id")
    expect(existsSync(wt)).toBe(false)
  })

  test("refuses a worktree whose branch has not landed on canary or been pushed, and --discard lets it go", () => {
    const { holders, roots, wt } = withWorktree()
    const unmerged = { ...holders, merged: () => false }
    expect(worktreeRefusal(wt, roots, unmerged)).toBe(
      `${wt}'s HEAD holds work not landed on origin/canary or on any remote branch (fetch origin if it merged or was pushed since): playground rm --worktree ${wt} --discard removes it anyway, its commits no remote holds kept first in a git bundle beside it in the trash`,
    )
    expect(worktreeRefusal(wt, roots, { ...holders, merged: () => null })).toContain("not landed")
    expect(worktreeRefusal(wt, roots, { ...unmerged, discard: true })).toBeNull()
    expect(quarantine(wt, { ...opts, worktree: unmerged }, roots, { now: NOW })).toHaveProperty(
      "refused",
    )
    expect(existsSync(wt)).toBe(true)
  })

  // #1348
  test("--discard keeps a worktree's commits no remote holds in a bundle beside its move, named in its trash entry, which brings HEAD back at its sha", () => {
    const { holders, roots, wt } = withWorktree()
    const head = git(wt, "rev-parse", "HEAD")
    const discard = { ...holders, discard: true, merged: () => false }
    const moved = quarantine(wt, { ...opts, worktree: discard }, roots, { now: NOW }) as Quarantined
    const batch = dirname(dirname(moved.to))
    expect(moved.bundle).toBe(join(batch, "pg-1.bundle"))
    expect(readFileSync(join(batch, "pg-1.shas"), "utf8")).toBe(`${head} HEAD\n`)
    expect(listTrash(roots.trash).find((e) => e.path === wt)?.bundle).toBe(moved.bundle)
    git(roots.main, "worktree", "prune")
    git(roots.main, "branch", "-D", "PG-1-thing")
    git(roots.main, "fetch", "-q", moved.bundle!, "HEAD:refs/heads/back")
    expect(git(roots.main, "rev-parse", "back")).toBe(head)
  })

  test("--discard writes no bundle for a worktree whose every commit a remote holds", () => {
    const { holders, roots, wt } = withWorktree()
    git(wt, "push", "-q", "origin", "PG-1-thing")
    const discard = { ...holders, discard: true, merged: () => false }
    const moved = quarantine(wt, { ...opts, worktree: discard }, roots, { now: NOW }) as Quarantined
    expect(moved.id).toBeDefined()
    expect(moved.bundle).toBeUndefined()
    expect(readdirSync(dirname(dirname(moved.to))).filter((f) => f.endsWith(".bundle"))).toEqual([])
  })

  // #2132: a remote-tracking ref is the remote's branch as last fetched, so --discard reads the remote itself: a branch deleted there since, its tracking ref kept, and a remote that cannot be read each hold no commit
  test.each([
    [
      "whose remote branch was deleted since, its tracking ref kept",
      (roots: Roots) =>
        git(roots.root, "--git-dir", join(roots.root, "remote.git"), "branch", "-D", "PG-1-thing"),
    ],
    [
      "whose remote cannot be read",
      (roots: Roots & { root: string }) =>
        git(roots.main, "remote", "set-url", "origin", join(roots.root, "gone.git")),
    ],
  ])("--discard bundles the commits of a pushed worktree %s, which bring HEAD back", (_, arm) => {
    const { holders, roots, wt } = withWorktree()
    git(wt, "push", "-q", "origin", "PG-1-thing")
    arm(roots)
    expect(git(wt, "rev-parse", "--verify", "-q", "refs/remotes/origin/PG-1-thing")).not.toBe("")
    const head = git(wt, "rev-parse", "HEAD")
    const discard = { ...holders, discard: true, merged: () => false }
    const moved = quarantine(wt, { ...opts, worktree: discard }, roots, { now: NOW }) as Quarantined
    expect(existsSync(wt)).toBe(false)
    expect(moved.bundle).toBe(join(dirname(dirname(moved.to)), "pg-1.bundle"))
    git(roots.main, "worktree", "prune")
    git(roots.main, "branch", "-D", "PG-1-thing")
    git(roots.main, "fetch", "-q", moved.bundle!, "HEAD:refs/heads/back")
    expect(git(roots.main, "rev-parse", "back")).toBe(head)
  })

  // #2132: archiveUnlanded counts a commit as held only when the remote itself holds it now
  test("archiveUnlanded archives a commit whose remote branch was deleted since, its tracking ref kept, and leaves out one the remote holds", () => {
    const { roots, wt } = withWorktree()
    const archive = join(roots.root, "archive")
    const work = git(wt, "rev-parse", "HEAD")
    git(wt, "push", "-q", "origin", "PG-1-thing")
    expect(archiveUnlanded(wt, archive)).toEqual({
      refused: "it holds no commit past its remotes to archive",
    })
    git(roots.root, "--git-dir", join(roots.root, "remote.git"), "branch", "-D", "PG-1-thing")
    const path = join(archive, "playground", `pg-1-${work.slice(0, 7)}`)
    expect(archiveUnlanded(wt, archive)).toEqual({ count: 1, path })
    expect(
      readdirSync(path).map(
        (f) => /^From ([0-9a-f]+) /.exec(readFileSync(join(path, f), "utf8"))?.[1],
      ),
    ).toEqual([work])
  })

  // #2139: a remote that cannot be read gives no tip to archive past, so archiveUnlanded writes nothing and keeps the tree, then archives only what no remote holds once it reads
  test("archiveUnlanded refuses, writing no archive, while a remote cannot be read, then archives only the commits no remote holds once it reads", () => {
    const { roots, wt } = withWorktree()
    const archive = join(roots.root, "archive")
    git(wt, "push", "-q", "origin", "PG-1-thing")
    file(join(wt, "late.txt"))
    git(wt, "add", ".")
    git(wt, "commit", "-qm", "late")
    const late = git(wt, "rev-parse", "HEAD")
    const path = join(archive, "playground", `pg-1-${late.slice(0, 7)}`)
    git(roots.main, "remote", "set-url", "origin", join(roots.root, "gone.git"))
    expect(archiveUnlanded(wt, archive)).toEqual({
      refused: "its remote origin could not be read, so its work stays until it answers",
    })
    expect(existsSync(archive)).toBe(false)
    git(roots.main, "remote", "set-url", "origin", join(roots.root, "remote.git"))
    expect(archiveUnlanded(wt, archive)).toEqual({ count: 1, path })
    expect(
      readdirSync(path).map(
        (f) => /^From ([0-9a-f]+) /.exec(readFileSync(join(path, f), "utf8"))?.[1],
      ),
    ).toEqual([late])
  })

  // #2132: ssh's options go on the command git would run, so a configured core.sshCommand still reads the remote
  test("unpushed reads an ssh remote through core.sshCommand, with BatchMode and a connect limit added", () => {
    const { roots, wt } = withWorktree()
    const said = join(roots.root, "ssh-args")
    const ssh = file(join(roots.root, "fake-ssh"), `#!/bin/sh\necho "$@" > '${said}'\nexit 1\n`)
    chmodSync(ssh, 0o755)
    git(roots.main, "config", "core.sshCommand", ssh)
    // the test sandbox's git refuses ssh, so the repo allows it for this fake alone
    git(roots.main, "config", "protocol.ssh.allow", "always")
    git(roots.main, "remote", "set-url", "origin", "ssh://git@example.invalid/remote.git")
    expect(unpushed(wt)).toMatchObject({ unread: ["origin"] })
    expect(readFileSync(said, "utf8")).toStartWith("-o BatchMode=yes -o ConnectTimeout=10 ")
  })

  test("bundleToTrash holds each ref at its sha past the excluded ones, its sha list beside it, and leaves out a ref the exclusion holds", () => {
    const { roots, wt } = withWorktree()
    const head = git(wt, "rev-parse", "HEAD")
    const base = git(roots.main, "rev-parse", "canary")
    const made = bundleToTrash(
      roots.main,
      [
        { ref: "refs/heads/PG-1-thing", sha: head },
        { ref: "refs/heads/canary", sha: base },
      ],
      ["origin/canary"],
      { name: "branches", now: NOW, session: "nightly-clean", trash: roots.trash },
    )
    const path = join(roots.trash, "20261102T120000Z-nightly-clean", "branches.bundle")
    expect(made).toEqual({ held: ["refs/heads/PG-1-thing"], path })
    expect(readFileSync(join(dirname(path), "branches.shas"), "utf8")).toBe(
      `${head} refs/heads/PG-1-thing\n${base} refs/heads/canary\n`,
    )
    expect(
      bundleToTrash(roots.main, [{ ref: "refs/heads/PG-1-thing", sha: head }], ["origin/canary"], {
        name: "branches",
        now: NOW,
        session: "nightly-clean",
        trash: roots.trash,
      }),
    ).toEqual({ refused: `its bundle ${path} is taken or not a trash path` })
  })

  test("removes a clean worktree whose branch canary squash-merged, and asks for a merged PR once canary changes its files again", () => {
    const { holders, roots, wt } = withWorktree()
    const head = git(wt, "rev-parse", "HEAD")
    const asked: string[] = []
    const merged = (sha: string, at: string) => {
      asked.push(at)
      return sha === head
    }
    const unmerged = { ...holders, merged: () => false }
    file(join(roots.main, "new.txt"))
    git(roots.main, "add", ".")
    git(roots.main, "commit", "-qm", "the squash of PG-1-thing")
    git(roots.main, "push", "-q", "origin", "canary")
    expect(worktreeRefusal(wt, roots, unmerged)).toBeNull()
    file(join(roots.main, "new.txt"), "changed on canary since")
    git(roots.main, "commit", "-qam", "a later change")
    git(roots.main, "push", "-q", "origin", "canary")
    expect(worktreeRefusal(wt, roots, unmerged)).toContain("not landed")
    expect(worktreeRefusal(wt, roots, { ...holders, merged })).toBeNull()
    expect(asked).toEqual([wt])
    const moved = quarantine(wt, { ...opts, worktree: { ...holders, merged } }, roots, { now: NOW })
    expect(moved).toHaveProperty("id")
    expect(existsSync(wt)).toBe(false)
  })

  test("refuses unlanded work in a file whose name git quotes, and names a dirty one as it is", () => {
    const { holders, roots, wt } = withWorktree()
    const unmerged = { ...holders, merged: () => false }
    file(join(roots.main, "new.txt"))
    git(roots.main, "add", ".")
    git(roots.main, "commit", "-qm", "the squash of PG-1-thing")
    git(roots.main, "push", "-q", "origin", "canary")
    expect(worktreeRefusal(wt, roots, unmerged)).toBeNull()
    file(join(wt, "caf\u00e9.txt"))
    expect(worktreeRefusal(wt, roots, unmerged)).toContain("1 uncommitted change (caf\u00e9.txt)")
    git(wt, "add", ".")
    git(wt, "commit", "-qm", "more work")
    expect(worktreeRefusal(wt, roots, unmerged)).toContain("not landed")
  })

  test("removes a review clone detached at a merged PR's head, and a branch with no work of its own", () => {
    const { holders, roots, wt } = withWorktree()
    const unmerged = { ...holders, merged: () => false }
    git(wt, "checkout", "-q", "--detach")
    expect(worktreeRefusal(wt, roots, unmerged)).toContain("not landed")
    file(join(roots.main, "new.txt"))
    git(roots.main, "add", ".")
    git(roots.main, "commit", "-qm", "the squash of PG-1-thing")
    git(roots.main, "push", "-q", "origin", "canary")
    expect(worktreeRefusal(wt, roots, unmerged)).toBeNull()
    const fresh = join(roots.main, ".claude", "worktrees", "pg-2")
    git(roots.main, "worktree", "add", "-q", "-b", "PG-2-next", fresh, "HEAD~1")
    file(join(roots.main, "later.txt"))
    git(roots.main, "add", ".")
    git(roots.main, "commit", "-qm", "canary moves on")
    git(roots.main, "push", "-q", "origin", "canary")
    expect(worktreeRefusal(fresh, roots, unmerged)).toBeNull()
  })

  // A tester's before-clone sat clean on canary, held by a live row whose one tie was its merged PR's number in the folder name, since the clone lacked that PR's head, while the clone at the head went
  test("a merged PR frees a clean checkout its base holds that lacks the PR's head, and holds it while the PR is open or the tree has changes", () => {
    const { holders, roots } = withWorktree()
    const before = join(roots.main, ".claude", "worktrees", "test-zs-1135-before")
    git(roots.main, "worktree", "add", "-q", "-b", "test-zs-1135-before", before, "canary")
    const row = { name: "bwbhk4-worker", pr: "https://github.com/o/r/pull/1135", status: "working" }
    writeFileSync(holders.roster, JSON.stringify({ agents: [row] }))
    const held = `${before} is held by bwbhk4-worker, which the roster lists as working, by its PR ${row.pr}`
    // a merged head no clone here holds, as the before-clone lacked the PR's later head
    const lacked = { ...holders, mergedHead: () => "1".repeat(40) }
    expect(worktreeRefusal(before, roots, { ...holders, mergedHead: () => null })).toBe(held)
    file(join(before, "notes.txt"))
    expect(worktreeRefusal(before, roots, lacked)).toBe(held)
    rmSync(join(before, "notes.txt"))
    expect(worktreeRefusal(before, roots, lacked)).toBeNull()
  })
})

// #3693, #3583: a half-removed clone keeps no .git, so git run in it answers for the main checkout around it, and both modes of playground rm sent the caller to the other.
describe("a folder with no .git directly in .claude/worktrees", () => {
  const withBare = (name = "review-7") => {
    const { holders, roots, wt } = withWorktree()
    const bare = join(roots.main, ".claude", "worktrees", name)
    file(join(bare, "web", "next", "page.tsx"), "page")
    const move = (path: string, more: object = {}) =>
      quarantine(path, { ...opts, worktree: { ...holders, ...more } }, roots, { now: NOW })
    const rosterOf = (...agents: object[]) =>
      writeFileSync(holders.roster, JSON.stringify({ agents }))
    return { bare, holders, move, rosterOf, roots, wt }
  }

  test("goes to the trash by --worktree, whose restore puts it back, and the plain form refuses it naming --worktree", () => {
    const { bare, move, roots } = withBare()
    expect(quarantine(bare, opts, roots, { now: NOW })).toMatchObject({
      refused: expect.stringContaining("playground rm --worktree removes it"),
    })
    expect(existsSync(bare)).toBe(true)
    const done = move(bare)
    expect(done).toMatchObject({ files: 1 })
    expect(existsSync(bare)).toBe(false)
    expect(restore((done as Quarantined).id, roots)).toEqual({ path: bare })
    expect(readFileSync(join(bare, "web", "next", "page.tsx"), "utf8")).toBe("page")
  })

  test("stays while a live row names it, whatever its PR reads and whatever --pr or --discard says, and goes once the row has ended", () => {
    const { bare, move, rosterOf } = withBare()
    const pr = "https://github.com/o/r/pull/7"
    const row = { name: "x9y8z7-reviewer", pr, status: "working" }
    rosterOf(row)
    const freed = { head: "", number: 7, state: "MERGED" as const }
    const held = expect.stringContaining("is held by x9y8z7-reviewer")
    const mergedHead = () => expect.unreachable("it asked GitHub for the PR's head")
    for (const more of [{}, { pr }, { discard: true, freed, pr }, { mergedHead }])
      expect(move(bare, more)).toMatchObject({ refused: held })
    expect(existsSync(bare)).toBe(true)
    rosterOf({ ...row, status: "ended" })
    expect(move(bare)).toMatchObject({ files: 1 })
  })

  test.each(["test-7", "test-7-before"])(
    "%s, which a live tester is still setting up with no .git yet, stays by the PR in its row's prs or by its process there",
    (name) => {
      const { bare, move, rosterOf } = withBare(name)
      const prs = ["https://github.com/o/r/pull/6", "https://github.com/o/r/pull/7"]
      rosterOf({ name: "x9y8z7-tester", prs, status: "working" })
      expect(move(bare)).toMatchObject({
        refused: expect.stringContaining(`is held by x9y8z7-tester`),
      })
      rosterOf({ name: "x9y8z7-tester", status: "working" })
      expect(move(bare, { procs: [proc(7, "git clone", bare)] })).toMatchObject({
        refused: expect.stringContaining("pid 7"),
      })
      expect(existsSync(bare)).toBe(true)
    },
  )

  test("stays while the roster cannot be read, a process works in it, or a clone copies into it", () => {
    const { bare, holders, move, wt } = withBare()
    expect(move(bare, { procs: [proc(7, "zsh", join(bare, "web"))] })).toMatchObject({
      refused: expect.stringContaining("pid 7"),
    })
    const clones = () => [{ destination: bare, pid: 8, source: wt, who: "abc123-worker" }]
    expect(move(bare, { clones })).toMatchObject({ refused: expect.stringContaining("pid 8") })
    writeFileSync(holders.roster, "{not json")
    expect(move(bare)).toMatchObject({ refused: expect.stringContaining("cannot be read") })
    expect(existsSync(bare)).toBe(true)
  })

  test("a link in its place, a folder in it, one beside the worktrees folder and one whose .git is empty stay refused", () => {
    const { bare, move, roots } = withBare()
    const folder = dirname(bare)
    const link = join(folder, "review-8")
    symlinkSync(bare, link)
    const beside = join(roots.main, ".claude", "worktrees-old")
    file(join(beside, "a"))
    const emptied = join(folder, "review-9")
    mkdirSync(join(emptied, ".git"), { recursive: true })
    for (const path of [link, join(bare, "web"), beside, emptied, `${bare}/../..`])
      expect(move(path)).toHaveProperty("refused")
    expect(existsSync(join(bare, "web", "next", "page.tsx"))).toBe(true)
    expect(existsSync(join(beside, "a"))).toBe(true)
    expect(existsSync(emptied)).toBe(true)
  })

  test("keeps the tripwire, --discard included, since nothing proves its work is held elsewhere", () => {
    const { bare, move } = withBare()
    truncateSync(file(join(bare, "big.bin")), LIMITS.bytes + 1)
    for (const discard of [false, true])
      expect(move(bare, { discard })).toMatchObject({ kind: "tripwire" })
    expect(existsSync(bare)).toBe(true)
  })

  test("a real linked worktree still needs --worktree, and a path in the main checkout outside .claude/worktrees stays refused", () => {
    const { move, roots, wt } = withBare()
    expect(quarantine(wt, opts, roots, { now: NOW })).toMatchObject({
      refused: expect.stringContaining("playground rm --worktree removes it"),
    })
    expect(quarantine(join(roots.main, "README.md"), opts, roots, { now: NOW })).toMatchObject({
      kind: "protected",
    })
    expect(move(join(roots.main, ".claude"))).toHaveProperty("refused")
    expect(move(wt)).toHaveProperty("id")
  })
})

// #3744: a hold that named only the session left its reader to find in the code which link had matched.
test("a hold names each link that matched: the branch, the PR, the name or the id", () => {
  const { holders, roots, wt } = withWorktree("PG-1-ab12cd-worker-x")
  const pr = "https://github.com/o/r/pull/1"
  const held = (row: object) => {
    writeFileSync(holders.roster, JSON.stringify({ agents: [{ ...row, status: "working" }] }))
    return worktreeRefusal(wt, roots, holders)?.split("which the roster lists as working, ")[1]
  }
  expect(held({ branch: "PG-1-thing", name: "zz99zz-worker" })).toBe("by its branch PG-1-thing")
  expect(held({ name: "zz99zz-reviewer", pr })).toBe(`by its PR ${pr}`)
  expect(held({ name: "ab12cd-worker" })).toBe("by its name")
  expect(held({ name: "ab12cd-tester" })).toBe("by its id ab12cd")
  expect(held({ branch: "PG-1-thing", name: "ab12cd-tester", pr })).toBe(
    `by its branch PG-1-thing and its PR ${pr} and its id ab12cd`,
  )
})

// #3790: a folder a one-off job left in ops/ had no way out, while every other entry there is a running job's own.
describe("a listed one-off folder in ops/", () => {
  const withOps = () => {
    const roots = machine()
    const ops = join(roots.home, ".playground", "ops")
    const searxng = join(ops, "searxng")
    file(join(searxng, "settings.yml"), "settings")
    const as = (session: string, path: string) =>
      quarantine(path, { ...opts, session }, roots, { now: NOW })
    return { as, ops, roots, searxng }
  }

  test("moves for the ops session, and restore puts it back", () => {
    const { as, roots, searxng } = withOps()
    const done = as("ops", searxng)
    expect(done).toMatchObject({ files: 1 })
    expect(existsSync(searxng)).toBe(false)
    expect(restore((done as Quarantined).id, roots)).toEqual({ path: searxng })
    expect(readFileSync(join(searxng, "settings.yml"), "utf8")).toBe("settings")
  })

  test("stays for every other session, as do an unlisted folder, a path in it, ops/ itself and a .. out of it", () => {
    const { as, ops, searxng } = withOps()
    file(join(ops, "tick", "state.json"))
    for (const session of ["j6rjgy-worker", "builder", "dispatcher", "ops-tick"])
      expect(as(session, searxng)).toMatchObject({ kind: "protected" })
    for (const path of [
      join(ops, "tick"),
      join(searxng, "settings.yml"),
      ops,
      `${searxng}/../tick`,
    ])
      expect(as("ops", path)).toMatchObject({ kind: "protected" })
    expect(existsSync(join(ops, "tick", "state.json"))).toBe(true)
    expect(existsSync(join(searxng, "settings.yml"))).toBe(true)
  })

  test("a link named for it, and one reached through an ops/ that is a link, stay", () => {
    const { as, ops, roots, searxng } = withOps()
    const away = join(roots.root, "away")
    renameSync(searxng, away)
    symlinkSync(away, searxng)
    expect(as("ops", searxng)).toMatchObject({ kind: "protected" })
    rmSync(searxng)
    renameSync(away, searxng)
    const moved = join(roots.home, ".playground", "ops-moved")
    renameSync(ops, moved)
    symlinkSync(moved, ops)
    expect(as("ops", searxng)).toMatchObject({ kind: "protected" })
    expect(existsSync(join(moved, "searxng", "settings.yml"))).toBe(true)
  })

  test("keeps the tripwire, by its size and by its file count", () => {
    const { as, searxng } = withOps()
    const big = file(join(searxng, "big.bin"))
    truncateSync(big, LIMITS.bytes + 1)
    expect(as("ops", searxng)).toMatchObject({ kind: "tripwire" })
    truncateSync(big, 0)
    for (let i = 0; i < LIMITS.files; i++) writeFileSync(join(searxng, `f${i}`), "")
    expect(as("ops", searxng)).toMatchObject({ kind: "tripwire" })
    expect(existsSync(searxng)).toBe(true)
  })
})

// #2995: the refusal says how long is left, and comes after every other one, so a wait is never slept for a move something else refuses.
test("the per-minute cap's refusal gives the seconds left, and any other refusal comes first", () => {
  const roots = machine()
  const at = (s: number) => ({ now: new Date(NOW.getTime() + s * 1000) })
  for (const [i, s] of [0, 10, 20].entries())
    expect(quarantine(file(join(roots.root, `a${i}`)), opts, roots, at(s))).toHaveProperty("id")
  const next = file(join(roots.root, "next"))
  expect(quarantine(next, opts, roots, at(25))).toMatchObject({
    refused: expect.stringContaining("the next may go in 35 s"),
    waitMs: 35_000,
  })
  const big = join(roots.root, "big")
  truncateSync(file(join(big, "x")), LIMITS.bytes + 1)
  const over = quarantine(big, opts, roots, at(25))
  expect(over).toMatchObject({ kind: "tripwire", refused: expect.stringContaining("2 GB") })
  expect(over).not.toHaveProperty("waitMs")
  expect(quarantine(next, opts, roots, at(60))).toHaveProperty("id")
})

describe("removeScratch", () => {
  test("removes a folder makeScratch made in the temp folder", () => {
    const { root } = machine()
    const tmp = join(root, "tmp")
    mkdirSync(tmp)
    const dir = makeScratch("job-", tmp)
    file(join(dir, "deep", "x"))
    expect(existsSync(join(dir, MARKER))).toBe(true)
    expect(removeScratch(dir, tmp)).toBeNull()
    expect(existsSync(dir)).toBe(false)
  })

  test("keeps the marker of a folder it could not finish, so a second call removes it", () => {
    const { root } = machine()
    const tmp = join(root, "tmp")
    mkdirSync(tmp)
    // each file system lists names in an order of its own, so ten names, and the marker written last too
    for (let n = 0; n < 10; n++) {
      const dir = makeScratch("job-", tmp)
      const held = join(dir, `held-${n}`)
      file(join(held, "x"))
      rmSync(join(dir, MARKER))
      file(join(dir, MARKER))
      chmodSync(held, 0o555)
      expect(() => removeScratch(dir, tmp)).toThrow()
      chmodSync(held, 0o755)
      expect(removeScratch(dir, tmp)).toBeNull()
    }
  })

  test("refuses a folder with no marker, one outside the temp folder, and a symlink", () => {
    const { home, root } = machine()
    const tmp = join(root, "tmp")
    mkdirSync(join(tmp, "plain"), { recursive: true })
    expect(removeScratch(join(tmp, "plain"), tmp)).toContain(MARKER)
    const away = join(home, "away")
    file(join(away, MARKER))
    expect(removeScratch(away, tmp)).toContain("temp folder")
    const made = makeScratch("job-", tmp)
    symlinkSync(made, join(tmp, "link"))
    expect(removeScratch(join(tmp, "link"), tmp)).toBeString()
    expect(existsSync(made)).toBe(true)
  })
})

describe("removeStale", () => {
  test("removes an old marked folder with the prefix, and keeps a young one, an unmarked one and a link to an old one", () => {
    const { root } = machine()
    const tmp = join(root, "tmp")
    mkdirSync(tmp)
    const now = new Date("2026-11-17T03:00:00Z")
    const at = (dir: string, h: number) => {
      const when = new Date(now.getTime() - h * 3_600_000)
      utimesSync(dir, when, when)
      return dir
    }
    const old = at(makeScratch("job-", tmp), 25)
    file(join(old, "deep", "x"))
    at(old, 25)
    const young = at(makeScratch("job-", tmp), 1)
    mkdirSync(join(tmp, "job-plain"))
    const plain = at(join(tmp, "job-plain"), 25)
    const away = join(root, "away")
    mkdirSync(away)
    const target = at(makeScratch("job-", away), 25)
    symlinkSync(target, join(tmp, "job-link"))
    expect(removeStale("job-", tmp, 86_400_000, now)).toEqual([{ bytes: 1, path: old }])
    expect(existsSync(old)).toBe(false)
    for (const dir of [young, plain, target]) expect(existsSync(dir)).toBe(true)
  })
})

describe("purgeTrash", () => {
  const DAY = 86_400_000
  const GB = 1e9
  const batchAt = (trash: string, at: Date, session = "s") => {
    const stamp = at.toISOString().replace(/[-:]|\.\d{3}/g, "")
    file(join(trash, `${stamp}-${session}`, "1", "item"))
    return `${stamp}-${session}`
  }

  test("removes batches over 7 days old and keeps the rest while space is plenty", () => {
    const { trash } = machine()
    const old = batchAt(trash, new Date(NOW.getTime() - 8 * DAY))
    const young = batchAt(trash, new Date(NOW.getTime() - 6 * DAY))
    const done = purgeTrash(trash, { free: () => 100 * GB, now: NOW })
    expect(done.removed).toEqual([old])
    expect(existsSync(join(trash, old))).toBe(false)
    expect(existsSync(join(trash, young))).toBe(true)
  })

  test("clears a told mark older than the cap's window and keeps a fresh one", () => {
    const { trash } = machine()
    const told = join(trash, ".cap-told", "j6rjgy-worker")
    mkdirSync(told, { recursive: true })
    const old = join(told, "2026-11-01T00:00:00.000Z")
    const fresh = join(told, "2026-11-02T12:00:00.000Z")
    writeFileSync(old, "")
    writeFileSync(fresh, "")
    utimesSync(old, new Date(NOW.getTime() - 61_000), new Date(NOW.getTime() - 61_000))
    utimesSync(fresh, new Date(NOW.getTime() - 30_000), new Date(NOW.getTime() - 30_000))
    purgeTrash(trash, { free: () => 100 * GB, now: NOW })
    expect(existsSync(old)).toBe(false)
    expect(existsSync(fresh)).toBe(true)
  })

  test("keeps a session's empty folder, which a concurrent try may be about to fill", () => {
    const { trash } = machine()
    const told = join(trash, ".cap-told", "j6rjgy-worker")
    mkdirSync(told, { recursive: true })
    purgeTrash(trash, { free: () => 100 * GB, now: NOW })
    expect(existsSync(told)).toBe(true)
  })

  test("carries on past a told mark it cannot remove", () => {
    const { trash } = machine()
    const toldDir = join(trash, ".cap-told", "j6rjgy-worker")
    mkdirSync(toldDir, { recursive: true })
    const old = join(toldDir, "2026-11-01T00:00:00.000Z")
    writeFileSync(old, "")
    utimesSync(old, new Date(NOW.getTime() - 61_000), new Date(NOW.getTime() - 61_000))
    chmodSync(toldDir, 0o555)
    try {
      const done = purgeTrash(trash, { free: () => 100 * GB, now: NOW })
      expect(done.removed).toEqual([])
    } finally {
      chmodSync(toldDir, 0o755)
    }
  })

  // a file flagged immutable (macOS chflags uchg), or on Linux a folder with no write bit, which rmSync cannot clear
  const lock = (item: string, on: boolean) =>
    process.platform === "darwin"
      ? Bun.spawnSync(["chflags", on ? "uchg" : "nouchg", item])
      : chmodSync(dirname(item), on ? 0o555 : 0o755)

  test("skips a batch it cannot remove, removes the rest, and names it once until it goes (#2918)", () => {
    const { trash } = machine()
    const stuck = batchAt(trash, new Date(NOW.getTime() - 9 * DAY), "x")
    const old = batchAt(trash, new Date(NOW.getTime() - 8 * DAY))
    const item = join(trash, stuck, "1", "item")
    lock(item, true)
    try {
      const first = purgeTrash(trash, { free: () => 100 * GB, now: NOW })
      expect(first.removed).toEqual([old])
      expect(first.stuck).toEqual([expect.stringMatching(new RegExp(`^${stuck} \\(E[A-Z]+\\)$`))])
      const second = purgeTrash(trash, { free: () => 100 * GB, now: NOW })
      expect(second).toEqual({ held: [], removed: [], skipped: [], stuck: [] })
      expect(existsSync(item)).toBe(true)
    } finally {
      lock(item, false)
    }
    expect(purgeTrash(trash, { free: () => 100 * GB, now: NOW }).removed).toEqual([stuck])
    expect(existsSync(join(trash, stuck))).toBe(false)
    expect(existsSync(join(trash, ".purge-stuck", stuck))).toBe(false)
  })

  test("removes the oldest batches early while free space is under 50 GB", () => {
    const { trash } = machine()
    const first = batchAt(trash, new Date(NOW.getTime() - 3 * DAY))
    const second = batchAt(trash, new Date(NOW.getTime() - 2 * DAY))
    const third = batchAt(trash, new Date(NOW.getTime() - DAY))
    const free = () => (existsSync(join(trash, second)) ? 40 * GB : 60 * GB)
    const done = purgeTrash(trash, { free, now: NOW })
    expect(done.removed).toEqual([first, second])
    expect(existsSync(join(trash, third))).toBe(true)
  })

  // a batch the given hours old whose manifest names path as the place its item came from
  const batchFrom = (trash: string, hours: number, session: string, path: string) => {
    const batch = batchAt(trash, new Date(NOW.getTime() - hours * 3_600_000), session)
    file(join(trash, batch, "manifest.jsonl"), `${JSON.stringify({ id: `${batch}/1`, path })}\n`)
    return batch
  }

  test("keeps a session's scratchpad for its first day while free space is under 50 GB, names it, and removes any other batch", () => {
    const { home, trash } = machine()
    const data = join(home, ".playground")
    const padBatch = (hours: number, session: string, path: string) =>
      batchFrom(trash, hours, session, path)
    const past = padBatch(25, "a", join(data, "scratchpad", "a"))
    const fresh = padBatch(23, "b", join(data, "scratchpad", "b"))
    const inPad = padBatch(22, "c", join(data, "scratchpad", "c", "clone"))
    const scratch = padBatch(21, "d", join(data, "scratch", "d"))
    const bare = batchAt(trash, new Date(NOW.getTime() - DAY / 2))
    const done = purgeTrash(trash, { free: () => 40 * GB, now: NOW })
    expect(done).toMatchObject({ held: [fresh], removed: [past, inPad, scratch, bare] })
    expect(existsSync(join(trash, fresh, "1", "item"))).toBe(true)
  })

  test("removes nothing and names what it kept when only scratchpads in their first day are left on a low disk", () => {
    const { home, trash } = machine()
    const pads = ["a", "b"].map((s, i) =>
      batchFrom(trash, 2 - i, s, join(home, ".playground", "scratchpad", s)),
    )
    const low = purgeTrash(trash, { free: () => 40 * GB, now: NOW })
    expect(low).toMatchObject({ held: pads, removed: [] })
    const plenty = purgeTrash(trash, { free: () => 60 * GB, now: NOW })
    expect(plenty).toMatchObject({ held: [], removed: [] })
  })

  test("names no kept scratchpad once a younger batch's removal frees enough", () => {
    const { home, trash } = machine()
    const pad = batchFrom(trash, 2, "a", join(home, ".playground", "scratchpad", "a"))
    const plain = batchAt(trash, new Date(NOW.getTime() - 3_600_000))
    const free = () => (existsSync(join(trash, plain)) ? 40 : 60) * GB
    expect(purgeTrash(trash, { free, now: NOW })).toMatchObject({ held: [], removed: [plain] })
    expect(existsSync(join(trash, pad, "1", "item"))).toBe(true)
  })

  test("keeps a first-day scratchpad on a low disk when the trash folder is a link to another place", () => {
    const { home, root, trash } = machine()
    const away = join(root, "disk", "trash")
    mkdirSync(away, { recursive: true })
    symlinkSync(away, trash)
    const pad = batchFrom(trash, 1, "a", join(home, ".playground", "scratchpad", "a"))
    const done = purgeTrash(trash, { free: () => 40 * GB, now: NOW })
    expect(done).toMatchObject({ held: [pad], removed: [] })
    expect(existsSync(join(away, pad, "1", "item"))).toBe(true)
  })

  test("keeps a scratchpad batch whose time does not read on a low disk, and names it", () => {
    const { home, trash } = machine()
    const batch = "20269999T999999Z-a"
    file(join(trash, batch, "1", "item"))
    const path = join(home, ".playground", "scratchpad", "a")
    file(join(trash, batch, "manifest.jsonl"), `${JSON.stringify({ id: `${batch}/1`, path })}\n`)
    const done = purgeTrash(trash, { free: () => 40 * GB, now: NOW })
    expect(done).toMatchObject({ held: [batch], removed: [] })
    expect(existsSync(join(trash, batch, "1", "item"))).toBe(true)
  })

  test("removes nothing outside the trash: a symlinked batch is skipped", () => {
    const { home, trash } = machine()
    const keep = join(home, "keep")
    file(join(keep, "x"))
    mkdirSync(trash, { recursive: true })
    symlinkSync(keep, join(trash, "20200101T000000Z-s"))
    const done = purgeTrash(trash, { free: () => 100 * GB, now: NOW })
    expect(done.removed).toEqual([])
    expect(done.skipped).toEqual(["20200101T000000Z-s"])
    expect(existsSync(join(keep, "x"))).toBe(true)
  })

  test("a missing trash folder purges nothing", () => {
    const { trash } = machine()
    expect(purgeTrash(trash, { free: () => 0, now: NOW }).removed).toEqual([])
  })

  // deleting the trash is cheap, so no load holds a batch, whatever the cap reads
  test("removes its batches at any load", () => {
    const { trash } = machine()
    const old = batchAt(trash, new Date(NOW.getTime() - 8 * DAY))
    const done = purgeTrash(trash, { free: () => 20 * GB, now: NOW })
    expect(done).toEqual({ held: [], removed: [old], skipped: [], stuck: [] })
    expect(existsSync(join(trash, old))).toBe(false)
  })
})

describe("stripTrash", () => {
  const DAY = 86_400_000
  const batchTree = (roots: Roots, at: Date, session: string) => {
    const stamp = at.toISOString().replace(/[-:]|\.\d{3}/g, "")
    const batch = `${stamp}-${session}`
    const tree = join(roots.trash, batch, "1", "review-clone")
    file(join(tree, "node_modules", "left-pad", "index.js"))
    file(join(tree, "packages", "web", "node_modules", "react", "index.js"))
    file(join(tree, "web", "next", ".next", "build-manifest.json"))
    file(join(tree, "src", "index.ts"))
    writeFileSync(
      join(roots.trash, batch, "manifest.jsonl"),
      `${JSON.stringify({
        at: at.toISOString(),
        files: 4,
        id: `${batch}/1`,
        path: join(roots.home, "review-clone"),
        reason: "playground rm",
        session,
        size: 40,
      })}\n`,
    )
    return batch
  }

  test("strips node_modules (root and a workspace's) and web/next/.next from a trashed batch, keeps the rest and the manifest, and a restore still works", async () => {
    const roots = machine()
    const old = batchTree(roots, new Date(NOW.getTime() - 2 * DAY), "s")
    const young = batchTree(roots, new Date(NOW.getTime() - DAY), "t")
    const slept: number[] = []
    const done = await stripTrash(roots.trash, { sleep: async (ms) => void slept.push(ms) })
    expect(done.batches).toEqual([old, young])
    expect(done.folders).toBe(6)
    expect(slept).toHaveLength(2)
    for (const batch of [old, young]) {
      const tree = join(roots.trash, batch, "1", "review-clone")
      expect(existsSync(join(tree, "node_modules"))).toBe(false)
      expect(existsSync(join(tree, "packages", "web", "node_modules"))).toBe(false)
      expect(existsSync(join(tree, "web", "next", ".next"))).toBe(false)
      expect(existsSync(join(tree, "src", "index.ts"))).toBe(true)
      const entry = JSON.parse(
        readFileSync(join(roots.trash, batch, "manifest.jsonl"), "utf8").trim(),
      ) as { stripped?: number }
      expect(entry.stripped).toBe(3)
    }
    expect(restore(`${old}/1`, roots)).toEqual({ path: join(roots.home, "review-clone") })
    expect(existsSync(join(roots.home, "review-clone", "src", "index.ts"))).toBe(true)
  })

  test("a manifest it cannot rewrite leaves the strip's folders gone and names the batch in failed", async () => {
    const roots = machine()
    const batch = batchTree(roots, new Date(NOW.getTime() - DAY), "s")
    chmodSync(join(roots.trash, batch), 0o555)
    const done = await stripTrash(roots.trash, { sleep: async () => {} })
    chmodSync(join(roots.trash, batch), 0o755)
    expect(done.failed).toEqual([batch])
    expect(done.folders).toBe(3)
    expect(existsSync(join(roots.trash, batch, "1", "review-clone", "node_modules"))).toBe(false)
  })

  test("a batch the strip cannot finish names itself in failed and holds no later batch back", async () => {
    const roots = machine()
    const bad = batchTree(roots, new Date(NOW.getTime() - 2 * DAY), "s")
    file(join(roots.trash, bad, "1", "review-clone", "node_modules", "locked", "child.js"))
    chmodSync(join(roots.trash, bad, "1", "review-clone", "node_modules", "locked"), 0o555)
    const good = batchTree(roots, new Date(NOW.getTime() - DAY), "t")
    const done = await stripTrash(roots.trash, { sleep: async () => {} })
    expect(done.batches).toEqual([good])
    expect(done.folders).toBe(3)
    expect(done.failed).toEqual([bad])
    expect(existsSync(join(roots.trash, bad, "1", "review-clone", "node_modules", "locked"))).toBe(
      true,
    )
    expect(existsSync(join(roots.trash, good, "1", "review-clone", "node_modules"))).toBe(false)
    const entry = JSON.parse(
      readFileSync(join(roots.trash, bad, "manifest.jsonl"), "utf8").trim(),
    ) as { stripped?: number }
    expect(entry.stripped).toBeUndefined()
    chmodSync(join(roots.trash, bad, "1", "review-clone", "node_modules", "locked"), 0o755)
  })

  test("a carve-out batch keeps its tree whole at the strip", async () => {
    const roots = machine()
    const batch = batchTree(roots, new Date(NOW.getTime() - DAY), "s")
    const manifest = JSON.parse(
      readFileSync(join(roots.trash, batch, "manifest.jsonl"), "utf8").trim(),
    ) as { carveOut?: string }
    manifest.carveOut = "dashboard-supervisor"
    writeFileSync(join(roots.trash, batch, "manifest.jsonl"), `${JSON.stringify(manifest)}\n`)
    const done = await stripTrash(roots.trash, { sleep: async () => {} })
    expect(done.batches).toEqual([])
    expect(done.folders).toBe(0)
    expect(existsSync(join(roots.trash, batch, "1", "review-clone", "node_modules"))).toBe(true)
  })

  test("the strip skips an item its entry marks stripped", async () => {
    const roots = machine()
    const batch = batchTree(roots, new Date(NOW.getTime() - DAY), "s")
    const manifest = JSON.parse(
      readFileSync(join(roots.trash, batch, "manifest.jsonl"), "utf8").trim(),
    ) as { stripped?: number }
    manifest.stripped = 3
    writeFileSync(join(roots.trash, batch, "manifest.jsonl"), `${JSON.stringify(manifest)}\n`)
    const done = await stripTrash(roots.trash, { sleep: async () => {} })
    expect(done.batches).toEqual([])
    expect(done.folders).toBe(0)
    expect(existsSync(join(roots.trash, batch, "1", "review-clone", "node_modules"))).toBe(true)
  })

  test("an rm refused at the tripwire leaves node_modules in place", () => {
    const roots = machine()
    const tree = join(roots.home, "review-clone")
    file(join(tree, "node_modules", "left-pad", "index.js"))
    for (let i = 0; i < LIMITS.files + 1; i++) file(join(tree, "src", `f${i}`))
    const done = quarantine(tree, opts, roots)
    expect("refused" in done && done.refused).toContain("tripwire")
    expect(existsSync(join(tree, "node_modules", "left-pad", "index.js"))).toBe(true)
  })

  test("a tree that passes the tripwire only because its node_modules is skipped still moves", () => {
    const roots = machine()
    const tree = join(roots.home, "review-clone")
    for (let i = 0; i < LIMITS.files - 1; i++) file(join(tree, "src", `f${i}`))
    for (let i = 0; i < 100; i++) file(join(tree, "node_modules", `f${i}`))
    const done = quarantine(tree, opts, roots)
    if (!("id" in done)) throw new Error(`quarantine refused: ${done.refused}`)
    const [batch] = done.id.split("/")
    expect(existsSync(join(roots.trash, batch, "1", "review-clone", "src", "f0"))).toBe(true)
  })

  test("a strip that throws leaves the item reachable, its entry unmarked, and names the failure", () => {
    const roots = machine()
    const tree = join(roots.home, "review-clone")
    file(join(tree, "node_modules", "locked", "child.js"))
    file(join(tree, "node_modules", "ok", "child.js"))
    file(join(tree, "src", "index.ts"))
    chmodSync(join(tree, "node_modules", "locked"), 0o555)
    const done = quarantine(tree, opts, roots)
    if (!("id" in done)) throw new Error(`quarantine refused: ${done.refused}`)
    expect(typeof done.stripFailed).toBe("string")
    expect("stripped" in done).toBe(false)
    const [batch] = done.id.split("/")
    const entry = JSON.parse(
      readFileSync(join(roots.trash, batch, "manifest.jsonl"), "utf8").trim(),
    ) as { stripped?: number }
    expect(entry.stripped).toBeUndefined()
    expect(existsSync(join(roots.trash, batch, "1", "review-clone", "src", "index.ts"))).toBe(true)
    expect(
      existsSync(join(roots.trash, batch, "1", "review-clone", "node_modules", "locked")),
    ).toBe(true)
    chmodSync(join(roots.trash, batch, "1", "review-clone", "node_modules", "locked"), 0o755)
  })
})

test("a path outside a tree's node_modules and web/next/.next is never removed outright", () => {
  const roots = machine()
  const tree = join(roots.home, "review-clone")
  file(join(tree, "node_modules", "left-pad", "index.js"))
  file(join(tree, "web", "next", ".next", "build-manifest.json"))
  file(join(tree, "web", "next", ".next-cache", "y.js"))
  file(join(tree, "packages", "app", ".next", "y.js"))
  file(join(tree, "src", "index.ts"))
  const done = quarantine(tree, opts, roots)
  if (!("id" in done)) throw new Error(`quarantine refused: ${done.refused}`)
  expect(restore(done.id, roots)).toEqual({ path: tree })
  expect(existsSync(join(tree, "web", "next", ".next-cache", "y.js"))).toBe(true)
  expect(existsSync(join(tree, "packages", "app", ".next", "y.js"))).toBe(true)
  expect(existsSync(join(tree, "src", "index.ts"))).toBe(true)
})

// #2191: playground page --remove moves one kept page's files out of the previews folder in the data folder, which holds pages.jsonl and every other preview beside them.
test("the page carve-out moves only a plain HTML, caption or PDF directly in previews, never pages.jsonl, and restore puts it back; with no carve-out each stays refused", () => {
  const roots = machine()
  const previews = join(roots.home, ".playground", "previews")
  const named = { ...opts, carveOut: "page" }
  const html = file(join(previews, "report.html"), "page")
  const caption = file(join(previews, "report.txt"), "caption")
  const pdf = file(join(previews, "report.pdf"), "pdf")
  const index = file(join(previews, "pages.jsonl"), "{}\n")
  const image = file(join(previews, "shot.png"), "png")
  const deeper = file(join(previews, "sub", "deep.html"))
  for (const path of [html, caption, pdf, index])
    expect(quarantine(path, opts, roots, { now: NOW })).toMatchObject({ kind: "protected" })
  for (const path of [index, image])
    expect(quarantine(path, named, roots, { now: NOW })).toMatchObject({
      kind: "protected",
      refused: expect.stringContaining("not a file the page carve-out names"),
    })
  expect(quarantine(deeper, named, roots, { now: NOW })).toMatchObject({
    kind: "protected",
    refused: expect.stringContaining("not directly in"),
  })
  for (const path of [html, caption, pdf])
    expect(quarantine(path, named, roots, { now: NOW })).toMatchObject({ files: 1 })
  expect(readdirSync(previews).sort()).toEqual(["pages.jsonl", "shot.png", "sub"])
  for (const entry of listTrash(roots.trash))
    expect(restore(entry.id, roots)).toEqual({ path: entry.path })
  expect(readFileSync(html, "utf8")).toBe("page")
  expect(readFileSync(caption, "utf8")).toBe("caption")
  expect(readFileSync(pdf, "utf8")).toBe("pdf")
})

test("the wa-media carve-out moves only a file ops-wa named, directly in wa/media, and restore puts it back", () => {
  const roots = machine()
  const media = join(roots.home, ".playground", "wa", "media")
  const named = { ...opts, carveOut: "wa-media" }
  const note = file(join(media, "2026-11-11T19-00-00-000Z-0a1b2c3d.ogg"), "note")
  const wav = file(join(media, "2026-11-11T19-00-00-000Z-0a1b2c3d.ogg.wav"), "wav")
  const other = file(join(media, "plan.pdf"), "pdf")
  const outbox = file(join(media, "..", "outbox", "2026-11-11T19-00-00-000Z-0a1b2c3d.pdf"))
  const deeper = file(join(media, "sub", "2026-11-11T19-00-00-000Z-0a1b2c3d.pdf"))
  const link = join(media, "2026-11-11T19-00-00-000Z-0a1b2c3e.pdf")
  symlinkSync(other, link)
  for (const path of [note, wav])
    expect(quarantine(path, opts, roots, { now: NOW })).toMatchObject({ kind: "protected" })
  for (const path of [other, outbox, deeper, link, join(media, "sub")])
    expect(quarantine(path, named, roots, { now: NOW })).toMatchObject({ kind: "protected" })
  for (const path of [note, wav])
    expect(quarantine(path, named, roots, { now: NOW })).toMatchObject({ files: 1 })
  expect(readdirSync(media).sort()).toEqual([basename(link), "plan.pdf", "sub"])
  for (const entry of listTrash(roots.trash))
    expect(restore(entry.id, roots)).toEqual({ path: entry.path })
  expect(readFileSync(note, "utf8")).toBe("note")
})

// #2191: playground page --remove asks how many moves a session has left before it moves a page's first file, so the per-minute cap never stops a page partway.
test("movesLeft counts a session's own moves inside the minute and changes nothing", () => {
  const roots = machine()
  expect(movesLeft(roots.trash, opts.session, NOW)).toBe(LIMITS.perMinute)
  for (const name of ["a", "b"])
    expect(quarantine(file(join(roots.root, name)), opts, roots, { now: NOW })).toMatchObject({
      files: 1,
    })
  const before = readdirSync(roots.trash).sort()
  expect(movesLeft(roots.trash, opts.session, NOW)).toBe(LIMITS.perMinute - 2)
  expect(movesLeft(roots.trash, "other-worker", NOW)).toBe(LIMITS.perMinute)
  expect(movesLeft(roots.trash, opts.session, new Date(NOW.getTime() + 61_000))).toBe(
    LIMITS.perMinute,
  )
  expect(readdirSync(roots.trash).sort()).toEqual(before)
})

describe("an approved card's removal", () => {
  const card = "11111111-2222-3333-4444-555555555555"
  const weightsOf = () => {
    const roots = machine()
    const repo = join(roots.home, "models", "hf", "hub", "models--nvidia--Qwen-27B")
    file(join(repo, "blobs", "b"), "weights")
    symlinkSync(
      join(repo, "blobs", "b"),
      join(dirname(file(join(repo, "snapshots", "s", "x"))), "model.safetensors"),
    )
    const gguf = file(join(roots.home, "probe-local-model", "gguf", "GLM-Flash.gguf"), "gguf")
    return { gguf, repo, roots }
  }
  const at = (bytes: number) => ({ bytes, card })

  test("approved weights are deleted outright at the card's size, logged in deleted.jsonl, never trashed", () => {
    const { gguf, repo, roots } = weightsOf()
    expect(bytesOf(repo)).toBe(8)
    const folders = [dirname(gguf)]
    expect(
      deleteWeights(
        repo,
        { approved: at(8), folders, reason: "nightly-clean", session: "shell" },
        roots,
        NOW,
      ),
    ).toEqual({ size: 8 })
    expect(
      deleteWeights(
        gguf,
        { approved: at(4), folders, reason: "nightly-clean", session: "shell" },
        roots,
        NOW,
      ),
    ).toEqual({ size: 4 })
    expect(existsSync(repo) || existsSync(gguf)).toBe(false)
    const log = readFileSync(join(roots.trash, "deleted.jsonl"), "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l))
    expect(log.map((l) => [l.path, l.bytes, l.card])).toEqual([
      [repo, 8, card],
      [gguf, 4, card],
    ])
    expect(listTrash(roots.trash)).toEqual([])
  })

  test("weights whose size changed since the card, a symlink, the models folder itself and a file outside the folders are refused, each left in place", () => {
    const { gguf, repo, roots } = weightsOf()
    const folders = [dirname(gguf)]
    const del = (path: string, bytes: number) =>
      deleteWeights(
        path,
        { approved: at(bytes), folders, reason: "t", session: "shell" },
        roots,
        NOW,
      )
    expect(del(repo, 7)).toMatchObject({ refused: expect.stringContaining("its size changed") })
    const link = join(roots.home, "models", "link.gguf")
    symlinkSync(gguf, link)
    expect(del(link, 4)).toMatchObject({ refused: expect.stringContaining("is a symlink") })
    const models = join(roots.home, "models")
    expect(del(models, bytesOf(models))).toMatchObject({
      refused: expect.stringContaining("is not model weights"),
    })
    const outside = file(join(roots.home, "Downloads", "x.gguf"), "abcd")
    expect(isWeights(outside, roots.home, folders)).toBe(false)
    expect(del(outside, 4)).toMatchObject({
      refused: expect.stringContaining("is not model weights"),
    })
    expect(del(`${dirname(gguf)}/../gguf/GLM-Flash.gguf`, 4)).toMatchObject({
      refused: expect.stringContaining("no .."),
    })
    for (const path of [repo, gguf, link, outside]) expect(existsSync(path)).toBe(true)
  })

  test("an approved rehearsal in Ops' scratchpad moves whole past the caps, and --restore puts it back; unapproved it stays protected", () => {
    const roots = machine()
    const rehearsal = join(roots.home, ".playground", "scratchpad", "ops", "rehearse142")
    for (let i = 0; i < LIMITS.files + 1; i++) file(join(rehearsal, "clone", String(i)), "")
    expect(quarantine(rehearsal, opts, roots, { now: NOW })).toMatchObject({ kind: "protected" })
    expect(quarantine(rehearsal, { ...opts, approved: at(1) }, roots, { now: NOW })).toMatchObject({
      refused: expect.stringContaining("its size changed"),
    })
    const moved = quarantine(rehearsal, { ...opts, approved: at(0) }, roots, {
      now: NOW,
    }) as Quarantined
    expect(moved.files).toBe(LIMITS.files + 1)
    expect(existsSync(rehearsal)).toBe(false)
    expect(listTrash(roots.trash)[0]).toMatchObject({ approved: card, path: rehearsal })
    expect(restore(moved.id, roots)).toEqual({ path: rehearsal })
    expect(existsSync(join(rehearsal, "clone", "0"))).toBe(true)
  })
})

describe("a model test's replay worktree", () => {
  // A main checkout pushed to origin/canary, with one replay worktree detached at canary's commit under ~/models/kit/runs, holding a tracked edit and an untracked file.
  const replay = () => {
    const roots = machine()
    const remote = join(roots.root, "remote.git")
    git(roots.root, "init", "--bare", "-q", remote)
    git(roots.main, "init", "-q", "-b", "canary")
    file(join(roots.main, "README.md"), "one\n")
    git(roots.main, "add", ".")
    git(roots.main, "commit", "-qm", "init")
    git(roots.main, "remote", "add", "origin", remote)
    git(roots.main, "push", "-q", "origin", "canary")
    const add = (wt: string) => {
      mkdirSync(dirname(wt), { recursive: true })
      git(roots.main, "worktree", "add", "-q", "--detach", wt, "HEAD")
      writeFileSync(join(wt, "README.md"), "two\n")
      file(join(wt, "answer.ts"), "export const a = 1\n")
      return wt
    }
    const wt = add(join(roots.home, "models", "kit", "runs", "MB-1", "pr0001"))
    return { add, roots, wt }
  }

  test("one under kit/runs at a canary commit goes through git worktree remove, its work written to <name>.diff first", () => {
    const { roots, wt } = replay()
    expect(removeReplay(wt, { folders: [], procs: [] }, roots)).toEqual({ diff: `${wt}.diff` })
    expect(existsSync(wt)).toBe(false)
    const diff = readFileSync(`${wt}.diff`, "utf8")
    expect(diff).toContain("+two")
    expect(diff).toContain("+export const a = 1")
    expect(git(roots.main, "worktree", "list")).not.toContain(wt)
  })

  test("the diff is written before the worktree goes: a remove git refuses leaves both, naming the diff", () => {
    const { roots, wt } = replay()
    git(roots.main, "worktree", "lock", wt)
    expect(removeReplay(wt, { folders: [], procs: [] }, roots)).toMatchObject({
      refused: expect.stringContaining(`its work is kept in ${wt}.diff`),
    })
    expect(existsSync(wt)).toBe(true)
    expect(readFileSync(`${wt}.diff`, "utf8")).toContain("+two")
  })

  test("a recorded folder outside kit/runs with a tracked edit, a commit canary lacks, and a folder no rule names are refused, each left in place", () => {
    const { add, roots, wt } = replay()
    const recorded = join(roots.home, "trials")
    const outside = add(join(recorded, "pr0002"))
    expect(removeReplay(outside, { folders: [recorded], procs: [] }, roots)).toMatchObject({
      refused: expect.stringContaining("has a tracked edit"),
    })
    git(wt, "commit", "-qam", "test output")
    expect(removeReplay(wt, { folders: [], procs: [] }, roots)).toMatchObject({
      refused: expect.stringContaining("a commit origin/canary does not hold"),
    })
    const loose = add(join(roots.home, "elsewhere", "pr0003"))
    expect(removeReplay(loose, { folders: [], procs: [] }, roots)).toMatchObject({
      refused: expect.stringContaining("is not a replay worktree's place"),
    })
    for (const path of [outside, wt, loose]) expect(existsSync(path)).toBe(true)
    expect(existsSync(`${outside}.diff`) || existsSync(`${wt}.diff`)).toBe(false)
  })

  test("a process working in it holds it, as one holds any worktree, and an unreadable process list keeps it", () => {
    const { roots, wt } = replay()
    const running = proc(4242, "bun run kit replay", join(wt, "src"))
    expect(removeReplay(wt, { folders: [], procs: [running] }, roots)).toMatchObject({
      refused: `${wt} is held by pid 4242 (bun run kit replay) working in ${join(wt, "src")}`,
    })
    expect(removeReplay(wt, { folders: [], procs: null }, roots)).toMatchObject({
      refused: expect.stringContaining("cannot be listed"),
    })
    expect(existsSync(wt) || existsSync(`${wt}.diff`)).toBe(true)
    expect(existsSync(`${wt}.diff`)).toBe(false)
  })

  test("a recorded folder outside kit/runs with no tracked edit goes too", () => {
    const { roots } = replay()
    const recorded = join(roots.home, "trials")
    mkdirSync(recorded, { recursive: true })
    git(roots.main, "worktree", "add", "-q", "--detach", join(recorded, "pr0004"), "HEAD")
    file(join(recorded, "pr0004", "out.log"), "graded\n")
    expect(
      removeReplay(join(recorded, "pr0004"), { folders: [recorded], procs: [] }, roots),
    ).toEqual({
      diff: join(recorded, "pr0004.diff"),
    })
  })
})

// #3412: safe-delete read a session's own scratch folders from HOME/.playground, while the trash, and so every scratch folder, sits in the data folder an absolute PLAYGROUND_DATA_DIR names
describe("a data folder away from HOME/.playground", () => {
  // the trash sits in the data folder, as every caller's roots put it
  const away = () => {
    const roots = machine()
    const data = join(roots.root, "data")
    mkdirSync(data)
    return { ...roots, data, trash: join(data, "trash") }
  }
  const many = (folder: string) => {
    mkdirSync(folder, { recursive: true })
    for (let i = 0; i <= LIMITS.files; i++) writeFileSync(join(folder, String(i)), "")
    return folder
  }

  test("a folder in the session's own scratchpad moves whole past 5,000 files", () => {
    const roots = away()
    const clone = many(join(roots.data, "scratchpad", opts.session, "clone"))
    expect(quarantine(clone, opts, roots, { now: NOW })).toMatchObject({ files: LIMITS.files + 1 })
    expect(existsSync(clone)).toBe(false)
  })

  test("the session's own scratchpad past the tripwire is a plain refusal to leave it whole", () => {
    const roots = away()
    const pad = join(roots.data, "scratchpad", opts.session)
    truncateSync(file(join(pad, "cache.bin"), ""), 2 * 1024 ** 3 + 1)
    expect(quarantine(pad, opts, roots, { now: NOW })).toEqual({
      kind: "refused",
      refused: `${pad} holds over 5000 files or 2 GB, past the tripwire: leave it in place whole, never split, for the nightly clean (scratch/) or your lead's cleanup (scratchpad/)`,
    })
  })

  test("an ended session's scratchpad moves whole past 5,000 files and comes back", () => {
    const roots = away()
    const roster = file(join(roots.root, "roster.json"), JSON.stringify({ agents: [] }))
    const pad = many(join(roots.data, "scratchpad", "q1w2e3-tester"))
    const moved = quarantine(pad, { ...opts, ended: { live: ["working"], roster } }, roots, {
      now: NOW,
    }) as Quarantined
    expect(moved).toMatchObject({ files: LIMITS.files + 1 })
    expect(restore(moved.id, roots)).toEqual({ path: pad })
    expect(existsSync(join(pad, "0"))).toBe(true)
  })
})

// #3035: a --sandbox session's memory settings file carries spawn.sh's sandbox tag, and the exemption named the untagged file alone
describe("a session's own settings files", () => {
  const SPAWN = readFileSync(join(import.meta.dir, "../../../../scripts/spawn.sh"), "utf8")

  test("each name spawn.sh builds for one session is that session's own, and another's is refused", () => {
    const roots = machine()
    const data = join(roots.home, ".playground")
    const names = [
      `factory-settings-400k-memory-${opts.session}.json`,
      `factory-settings-sandbox-closed-400k-memory-${opts.session}.json`,
      `factory-settings-sandbox-closed-400k-${opts.session}.json`,
      `factory-settings-glm-sandbox-closed-400k-memory-${opts.session}.json`,
      `factory-settings-manager-sandbox-400k-${opts.session}.json`,
      `factory-settings-sandbox-400k-${opts.session}.json`,
    ]
    for (const name of names) {
      const own = file(join(data, name), "{}")
      expect(isProtected(own, roots, opts.session)).toBeNull()
      expect(isProtected(own, roots, "a4b5c6-worker")).toBeString()
    }
    for (const name of [
      "factory-settings-sandbox-closed-400k-memory-a4b5c6-worker.json",
      "factory-settings-sandbox-closed-400k.json",
      "factory-settings-manager-400k.json",
      `factory-settings-400k-${opts.session}.json`,
      `factory-settings-manager-400k-${opts.session}.json`,
    ])
      expect(isProtected(file(join(data, name), "{}"), roots, opts.session)).toBeString()
  })

  test("only the memory form goes without a sandbox tag, so session memory-foo never reads foo's memory file as its own", () => {
    const roots = machine()
    const data = join(roots.home, ".playground")
    const foos = file(join(data, "factory-settings-400k-memory-foo.json"), "{}")
    expect(isProtected(foos, roots, "memory-foo")).toBeString()
    expect(isProtected(foos, roots, "foo")).toBeNull()
  })

  test("a --sandbox session's memory note goes, as the untagged one's does", () => {
    const roots = machine()
    const data = join(roots.home, ".playground")
    const memory = join(data, "memory", "worker-b")
    file(
      join(data, `factory-settings-sandbox-closed-400k-memory-${opts.session}.json`),
      JSON.stringify({ autoMemoryDirectory: memory, autoMemoryEnabled: true }),
    )
    expect(isProtected(file(join(memory, "a-note.md"), "note"), roots, opts.session)).toBeNull()
  })

  test("the names are the per-session settings files spawn.sh builds, read from one list", () => {
    const built = [...SPAWN.matchAll(/BUILT="\$DATA\/(factory-settings-[^"]*-\$NAME\.json)"/g)].map(
      ([, name]) => name,
    )
    expect(built).toEqual(SESSION_SETTINGS.map((form) => form.spawn))
  })
})

// #2946: an unfinished model download leaves one .incomplete file under .cache/huggingface/download/, which no card could remove
describe("an unfinished download's .incomplete file", () => {
  const card = "11111111-2222-3333-4444-555555555555"

  test("counts as weights under ~/models or a recorded folder, at any depth below download/", () => {
    const roots = machine()
    const recorded = join(roots.home, "probe-local-model", "gguf")
    const folders = [recorded]
    for (const path of [
      join(recorded, ".cache", "huggingface", "download", "a.incomplete"),
      join(recorded, ".cache", "huggingface", "download", "x", "y", "b.incomplete"),
      join(roots.home, "models", ".cache", "huggingface", "download", "c.incomplete"),
    ])
      expect(isWeights(file(path, "part"), roots.home, folders)).toBe(true)
  })

  test("a .incomplete elsewhere, under another root, the .cache folder, a lock or metadata file and a symlink stay out", () => {
    const roots = machine()
    const recorded = join(roots.home, "probe-local-model", "gguf")
    const folders = [recorded]
    const download = join(recorded, ".cache", "huggingface", "download")
    const real = file(join(download, "a.incomplete"), "part")
    const link = join(download, "link.incomplete")
    symlinkSync(real, link)
    for (const path of [
      file(join(recorded, "stray.incomplete"), "part"),
      file(join(roots.home, "other", ".cache", "huggingface", "download", "d.incomplete"), "part"),
      join(recorded, ".cache"),
      file(join(download, "a.lock"), ""),
      file(join(download, "a.metadata"), ""),
      link,
    ])
      expect(isWeights(path, roots.home, folders)).toBe(false)
  })

  test("an approved .incomplete is deleted at its exact size", () => {
    const roots = machine()
    const recorded = join(roots.home, "probe-local-model", "gguf")
    const part = file(
      join(recorded, ".cache", "huggingface", "download", "a.incomplete"),
      "partial",
    )
    expect(
      deleteWeights(
        part,
        { approved: { bytes: 7, card }, folders: [recorded], reason: "t", session: "shell" },
        roots,
        NOW,
      ),
    ).toEqual({ size: 7 })
    expect(existsSync(part)).toBe(false)
  })
})
