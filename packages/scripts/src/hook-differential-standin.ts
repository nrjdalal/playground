// The stand-in a replay judges a call from when it goes to a factory worktree, whose state at the call's time is gone even where the folder stays, or to any gone folder: a scratch clone of the run's own in three states of HEAD, each state in folders of its own, so nothing a hook keeps by folder crosses states.
import { existsSync, mkdirSync, realpathSync, statSync, writeFileSync } from "node:fs"
import { basename, join, relative, resolve } from "node:path"

export const STATES = ["own branch", "canary", "detached"] as const
export type State = (typeof STATES)[number]

// `main` stands for the main checkout, `live` for the live Dashboard's worktree, `worktrees` for the factory worktree a call works in, `seconds` for any other one it names and `others` for any other gone folder, all under `root`
export type Standin = {
  live: string
  main: string
  others: Record<State, string>
  root: string
  seconds: Record<State, string>
  worktrees: Record<State, string>
}

// The hooks that read a HEAD, a ref or the index from a file, which no program's start shows, so each of their stand-in calls is judged in every state; a test holds the list to the hooks that do, the shared helpers they import included
export const READS_HEAD_FILES = ["guards", "no-main-checkout"]

// rev-parse's words that name the repository's folders, the same in every state
const PATHS = new Set([
  "--absolute-git-dir",
  "--git-common-dir",
  "--git-dir",
  "--is-bare-repository",
  "--is-inside-work-tree",
  "--path-format=absolute",
  "--show-cdup",
  "--show-prefix",
  "--show-toplevel",
])

// Whether a program started as argv may answer otherwise in another state of the stand-in, whose HEAD and local branches alone differ: every program but git's reads of config, remotes and folders
export const readsBranch = (argv: readonly string[]) => {
  if (argv[0]?.split("/").at(-1) !== "git") return true
  let at = 1
  while (argv[at]?.startsWith("-")) at += argv[at] === "-C" || argv[at] === "-c" ? 2 : 1
  const [sub, ...rest] = argv.slice(at)
  if (sub === "rev-parse") return !rest.every((word) => PATHS.has(word))
  return !(sub === undefined || ["config", "ls-remote", "remote", "version"].includes(sub))
}

// run's value, and whether any program it started may answer otherwise in another state
export async function watched<T>(run: () => Promise<T>): Promise<{ read: boolean; value: T }> {
  const { spawn, spawnSync } = Bun
  let read = false
  const seen = <F extends (...args: never[]) => unknown>(start: F) =>
    ((...args: unknown[]) => {
      const [first] = args
      const argv = Array.isArray(first) ? first : (first as { cmd: string[] }).cmd
      read ||= readsBranch(argv.map(String))
      return (start as unknown as (...all: unknown[]) => unknown)(...args)
    }) as unknown as F
  Bun.spawn = seen(spawn)
  Bun.spawnSync = seen(spawnSync)
  try {
    return { value: await run(), read }
  } finally {
    Bun.spawn = spawn
    Bun.spawnSync = spawnSync
  }
}

const BRANCHES: Record<State, { branch?: string; folder: string }> = {
  "own branch": { branch: "standin-own", folder: "own" },
  canary: { branch: "canary", folder: "canary" },
  detached: { folder: "detached" },
}

// The environment without the GIT_ variables a git hook or alias sets, which would point a call at their repository rather than its own folder; passed to each spawn, since Bun hands a child the variables the process started with
export const ownEnv = () =>
  Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")))

const git = (cwd: string, args: string[], stdin?: string) => {
  const run = Bun.spawnSync(["git", "-c", "core.hooksPath=/dev/null", ...args], {
    cwd,
    env: ownEnv(),
    stderr: "pipe",
    stdin: stdin === undefined ? "ignore" : Buffer.from(stdin),
    stdout: "pipe",
  })
  if (run.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${run.stderr.toString().trim()}`)
  return run.stdout.toString().trim()
}

// The stand-in's folders under dir, each at sha: source is read for its objects, through alternates, and its remote-tracking refs, live is the branch of the live Dashboard's worktree, and url is the origin each one pushes to
export function makeStandin({
  dir,
  live,
  sha,
  source,
  url,
}: {
  dir: string
  live: string
  sha: string
  source: string
  url?: string
}): Standin {
  const root = realpathSync(dir)
  const common = git(source, ["rev-parse", "--path-format=absolute", "--git-common-dir"])
  const tracked = git(source, [
    "for-each-ref",
    "--format=%(refname) %(objectname) %(symref)",
    "refs/remotes/origin/",
  ])
    .split("\n")
    .filter(Boolean)
    .map((line) => line.split(" "))
  const upstream = (at: string, branch: string) => {
    git(at, ["config", `branch.${branch}.remote`, "origin"])
    git(at, ["config", `branch.${branch}.merge`, `refs/heads/${branch}`])
  }
  const repository = (name: string) => {
    const at = join(root, name)
    git(root, ["init", "-q", "-b", "main", at])
    writeFileSync(join(at, ".git", "objects", "info", "alternates"), `${join(common, "objects")}\n`)
    const refs = tracked.filter(([, , to]) => !to)
    git(at, ["update-ref", "--stdin"], refs.map(([ref, at]) => `create ${ref} ${at}\n`).join(""))
    for (const [ref, , to] of tracked) if (to) git(at, ["symbolic-ref", ref!, to])
    if (url) git(at, ["remote", "add", "origin", url])
    return at
  }
  const at = (branch?: string) => (branch ? ["-B", branch] : ["--detach"])

  const main = repository("main")
  git(main, ["checkout", "-q", "-B", "main", sha])
  upstream(main, "main")
  const worktrees = {} as Record<State, string>
  const others = {} as Record<State, string>
  for (const state of STATES) {
    const { branch, folder } = BRANCHES[state]
    worktrees[state] = join(main, ".claude", "worktrees", `standin-${folder}`)
    // no other worktree takes the live branch, as none can where the live checkout holds it
    git(main, [
      "worktree",
      "add",
      "-q",
      ...at(branch === live ? undefined : branch),
      worktrees[state],
      sha,
    ])
    others[state] = repository(`other-${folder}`)
    git(others[state], ["checkout", "-q", ...at(branch), sha])
    if (branch === "canary") upstream(main, branch)
  }
  for (const state of STATES) upstream(others[state], "canary")
  // a worktree detached, then put on a branch by its HEAD, which git allows for a branch another folder holds, as live.branch may name
  const onHead = (folder: string, branch?: string) => {
    const tree = join(main, ".claude", "worktrees", folder)
    git(main, ["worktree", "add", "-q", "--detach", tree, sha])
    if (branch) git(tree, ["symbolic-ref", "HEAD", `refs/heads/${branch}`])
    return tree
  }
  // any other worktree a call names is on the state too: its own branch, canary or detached
  git(main, ["update-ref", "refs/heads/standin-second", sha])
  const seconds = {} as Record<State, string>
  for (const state of STATES) {
    const { branch, folder } = BRANCHES[state]
    const held = state === "own branch" ? "standin-second" : branch
    seconds[state] = onHead(`standin-second-${folder}`, held === live ? undefined : held)
  }
  git(main, ["update-ref", `refs/heads/${live}`, sha])
  return { live: onHead("standin-live", live), main, others, root, seconds, worktrees }
}

// A path written out whole, from the home or from the root, in one kind of character: one that holds a variable or a glob names no folder to look for
const path = (char: string) => String.raw`(?:~|\$HOME|\$\{HOME\})(?:/${char}*)?|/${char}*`
const END = String.raw`(?=[\s'"\x60;|&()<>]|$)`
// The folder a call goes to after cd, pushd or a folder option: a bare path ends where its word does, and a quoted one at its own quote, spaces included
const TARGET = new RegExp(
  [
    String.raw`(\b(?:cd|pushd)\s+|(?<=\s)-C\s+|--(?:cwd|git-dir|work-tree)(?:\s+|=))`,
    "(?:",
    String.raw`(["'])(${path(String.raw`(?:(?!\2)[^\n\x60$*?{}[\]\\])`)})(?=\2${END})`,
    "|",
    String.raw`(${path(String.raw`[^\s'"\x60;|&()<>$*?{}[\]\\]`)})${END}`,
    ")",
  ].join(""),
  "g",
)

const expanded = (path: string, home: string) =>
  resolve(path.replace(/^(?:~|\$HOME|\$\{HOME\})/, () => home))

const isFolder = (path: string) => existsSync(path) && statSync(path).isDirectory()

// The part of a gone folder's path the clone holds, else the clone itself
const held = (path: string, clone: string) => {
  const parts = path.split("/").filter(Boolean)
  for (let i = 1; i < parts.length; i++) {
    const at = join(clone, ...parts.slice(i))
    if (isFolder(at)) return at
  }
  return clone
}

// A command's words and the separators between its commands, and the words a folder follows
const WORDS = /[;|&()<>\n]+|[^\s'"`;|&()<>=]+/g
const SEPARATOR = /^[;|&()<>\n]/
const LEADS = new Set(["--cwd", "--git-dir", "--work-tree", "-C", "cd", "pushd"])
const WHOLE = /^(?:\/|~|\$HOME(?![A-Za-z0-9_])|\$\{HOME\})/

// The command with each relative path that names a factory worktree written as to() gives that worktree, read from the call's own folder or the plain cd before it; one the call does not go to counts only where the worktree is there, as an import's "../x" names none
const fromFolder = (
  command: string,
  {
    cwd,
    home,
    main,
    to,
  }: { cwd: string; home: string; main: string; to: (name: string) => string | undefined },
) => {
  const trees = `${main}/.claude/worktrees/`
  let at: string | undefined = cwd
  let before = ""
  return command.replace(WORDS, (word) => {
    const lead = before
    before = word
    const cd = lead === "cd"
    if (SEPARATOR.test(word)) return word
    // an option of cd or pushd, past which the next word is still its folder
    if (/^-./.test(word) && (lead === "cd" || lead === "pushd")) {
      before = lead
      return word
    }
    if (!LEADS.has(lead) && !/^(?:\.\/)?\.\.(?:\/|$)/.test(word)) return word
    const whole = WHOLE.test(word)
    // after a cd to a folder the text does not name, a relative path names none
    if (/[$*?{[\\]/.test(word.replace(WHOLE, "")) || word === "-") {
      if (cd) at = undefined
      return word
    }
    if (!whole && at === undefined) return word
    const path = whole ? expanded(word, home) : resolve(at!, word)
    if (cd) at = path
    const name = path.startsWith(trees) ? path.slice(trees.length).split("/")[0]! : undefined
    // from the main checkout, a path that spells .claude/worktrees is a worktree's already
    if (whole || !name || !word.split("/").includes(name)) return word
    if (cwd === main && word.includes(".claude/worktrees/")) return word
    if (!LEADS.has(lead) && !existsSync(`${trees}${name}`)) return word
    const tree = to(name)
    if (!tree) return word
    return `${tree}${path.slice(trees.length + name.length)}${word.endsWith("/") ? "/" : ""}`
  })
}

const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")

// The call as one state's stand-in holds it, when it names a factory worktree or goes to a gone folder, else undefined: live, the live Dashboard's worktree, becomes the stand-in's, the worktree the call works in (its folder's, else the first it names) the state's, any other one that state's second, a relative path to one written whole, a gone folder the state's clone, and only then the main checkout the stand-in's, each path keeping how it was written; a folder the call goes to that the stand-in lacks, such as node_modules, is made there, empty
export function standinCall<C extends { command: string; cwd: string }>(
  call: C,
  {
    home,
    live,
    main,
    standin,
    state,
  }: { home: string; live?: string; main: string; standin: Standin; state: State },
): C | undefined {
  const spellings = [
    main,
    "$PLAYGROUND_REPO",
    "${PLAYGROUND_REPO}",
    ...(main.startsWith(`${home}/`)
      ? ["~", "$HOME", "${HOME}"].map((spelt) => spelt + main.slice(home.length))
      : []),
  ]
  const checkout = `(?:${spellings.map(escaped).join("|")})`
  // from the main checkout a worktree is also named by a relative path
  const fromMain = call.cwd === main ? `|(?<=^|[\\s"'=(])(?:\\./|\\$PWD/)?` : ""
  const tree = new RegExp(
    `(?:(${checkout})/${fromMain})\\.claude/worktrees/([A-Za-z0-9._#+-]+)(?![A-Za-z0-9._#+$*?{[-])`,
    "g",
  )
  const rest = new RegExp(`${checkout}(?![A-Za-z0-9._#+$*{-])(?!/\\.claude/worktrees/)`, "g")
  // a clone that stands among the worktrees, as another repository's review clone does, is no factory worktree
  const cloned = (name: string) => isFolder(join(main, ".claude", "worktrees", name, ".git"))
  const isLive = (name: string) => live === join(main, ".claude", "worktrees", name)
  // a spelling of the main checkout as it reaches the stand-in's: the run's own PLAYGROUND_REPO names it, and ~ or $HOME climbs out of the home
  const reaching = (spelt: string) => {
    if (spelt.includes("PLAYGROUND_REPO")) return spelt
    const lead = /^(?:~|\$HOME|\$\{HOME\})(?=\/)/.exec(spelt)?.[0]
    return lead ? `${lead}/${relative(home, standin.main)}` : standin.main
  }
  const inside = call.cwd.startsWith(`${main}/.claude/worktrees/`)
    ? call.cwd.slice(`${main}/.claude/worktrees/`.length).split("/")[0]
    : undefined
  // the worktree the call works in: its folder's, else the first one its text names whole
  let own = [inside, ...[...call.command.matchAll(tree)].map((match) => match[2])].find(
    (name) => name && !cloned(name) && !isLive(name),
  )
  let moved = false
  const stand = (name: string) =>
    isLive(name)
      ? standin.live
      : name === (own ??= name)
        ? standin.worktrees[state]
        : standin.seconds[state]
  const beside = (name: string) => {
    if (cloned(name)) return undefined
    moved = true
    return stand(name)
  }
  const trees = (text: string) =>
    text.replace(tree, (whole: string, spelt: string | undefined, name: string) => {
      if (cloned(name)) return whole
      moved = true
      const to = stand(name)
      const lead = spelt
        ? `${reaching(spelt)}/`
        : whole.slice(0, -`.claude/worktrees/${name}`.length)
      return `${lead}.claude/worktrees/${basename(to)}`
    })
  // a missing folder inside a checkout is no gone folder
  const folder = (path: string) => {
    if (existsSync(path) || [main, standin.main].some((at) => path.startsWith(`${at}/`)))
      return path
    moved = true
    return held(path, standin.others[state])
  }
  const cwd = folder(resolve(trees(call.cwd)))
  const relatively = fromFolder(call.command, { cwd: call.cwd, home, main, to: beside })
  const command = trees(relatively).replace(
    TARGET,
    (whole: string, lead: string, quote = "", quoted?: string, bare?: string) => {
      const written = quoted ?? bare!
      const at = expanded(written, home)
      const to = folder(at)
      return to === at ? whole : `${lead}${quote}${to}${written.endsWith("/") ? "/" : ""}`
    },
  )
  if (!moved) return undefined
  const to = {
    ...call,
    command: command.replace(rest, reaching),
    cwd: cwd.replace(rest, () => standin.main),
  }
  // the call's paths written out whole, so a folder the stand-in lacks is seen however it was spelt
  const whole = to.command.replace(
    /(?<=^|[\s"'=])(?:\.\/|\$PWD\/)?(?=\.claude\/worktrees\/standin-)|\$\{?PLAYGROUND_REPO\}?\//g,
    () => `${standin.main}/`,
  )
  for (const path of targets({ command: whole, cwd: to.cwd }, home))
    if (path.startsWith(`${standin.root}/`) && !existsSync(path))
      try {
        mkdirSync(path, { recursive: true })
      } catch {
        // a file stands in the way, so the folder stays missing
      }
  return to
}

// The folders a call goes to: its own, then each one its text names
const targets = ({ command, cwd }: { command: string; cwd: string }, home: string) => [
  cwd,
  ...[...command.matchAll(TARGET)].map((match) => expanded((match[3] ?? match[4])!, home)),
]

// Whether a call still goes to a folder that is not there
export const stillGone = (call: { command: string; cwd: string }, home: string) =>
  targets(call, home).some((path) => !existsSync(path))
