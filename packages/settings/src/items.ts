import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  renameSync,
  rmSync,
  statSync,
} from "node:fs"
import { basename, dirname, extname, join, relative } from "node:path"

// By relative path, as settings.ts imports, since tests outside the package import this file.
import { contentProblem } from "./content"
import { stableJson } from "./diff"
import {
  commitExt,
  deriveHooks,
  extGit,
  extLog,
  filesIn,
  mustGit,
  mustGitRaw,
  scopesIn,
  withLock,
  writeAtomically,
  writeTree,
} from "./folder"
import { canRun, namesGuard } from "./guard-keys"
import { CORE, coreDir, extensionsDir, GUARD_LISTS, itemPath, loginOf, scopeDir } from "./rendered"
import { secretIn } from "./secrets"
import { type Kind, KINDS, REVIEWED_KINDS } from "./settings"

// An extension's items as files in its scope's folder: a list as lists/<key>.json, a skill, or a script added from a folder, as <kind>s/<key>/, any other script as scripts/<key>, every other kind as <kind>s/<key>.md. A write is a whole copy, never an edit, and lands as one commit: a list accepted at once, any other kind under proposed/ until a 5/5 (but where ownerAccepts holds) or the owner's accept moves it out, but for the owner's own write, which is accepted at once. A revision is the commit that wrote it.

export type Ref = { key: string; kind: Kind; scope: string }
export type Content = {
  attachments: { bytes: string; mime: string; name: string }[]
  body: string | null
  // the files that run directly, written 755 so git stores them 100755: a name in files, or . for the body
  executable?: string[]
  files: Record<string, string> | null
  value: unknown
}
export type Who = { actor: string; author: string; inboxRef: number | null; reason: string }
export type Outcome<T> =
  | ({ ok: true } & T)
  | { message: string; ok: false; status: 400 | 404 | 409 }

// The largest attachment an extension takes: GitHub warns at 50 MB and refuses at 100 MB.
export const ATTACHMENT_LIMIT = 50 * 1024 * 1024
const PROPOSED = "proposed"

const isFolder = (kind: Kind, files: unknown) => kind === "skill" || (kind === "script" && !!files)

// The paths an item can take in a folder, the one it holds first.
const candidates = (kind: Kind, key: string): string[] => {
  const base = itemPath(kind, key)
  return kind === "list"
    ? [`${base}.json`]
    : kind === "script"
      ? [base]
      : kind === "skill"
        ? [base]
        : [`${base}.md`]
}

const safe = (path: string): boolean =>
  path.split("/").every((part) => part !== "" && part !== "." && part !== "..")

const runs = (file: string) => (statSync(file).mode & 0o100) !== 0

// The files that run in an item's copy at at, as Content's executable names: each such file of a folder, or . for a file.
const runsAt = (at: string): string[] =>
  !existsSync(at)
    ? []
    : statSync(at).isDirectory()
      ? filesIn(at).filter((file) => runs(join(at, file)))
      : runs(at)
        ? ["."]
        : []

// The item's content as the folder at dir holds it, with the files that run named, or null when it holds none.
const readIn = (dir: string, ref: Ref): Content | null => {
  const [path] = candidates(ref.kind, ref.key)
  const at = join(dir, path!)
  if (!existsSync(at)) return null
  const content: Content = { attachments: [], body: null, files: null, value: null }
  if (statSync(at).isDirectory())
    content.files = Object.fromEntries(
      filesIn(at).map((file) => [file, readFileSync(join(at, file), "utf8")]),
    )
  else if (ref.kind === "list") content.value = JSON.parse(readFileSync(at, "utf8"))
  else content.body = readFileSync(at, "utf8")
  const executable = runsAt(at)
  return executable.length ? { ...content, executable } : content
}

const place = (dir: string, ref: Ref, content: Content) => {
  const [path] = candidates(ref.kind, ref.key)
  const at = join(dir, path!)
  rmSync(at, { force: true, recursive: true })
  if (isFolder(ref.kind, content.files))
    for (const [file, text] of Object.entries(content.files ?? {}))
      writeAtomically(join(at, file), text)
  else if (ref.kind === "list") writeAtomically(at, stableJson(content.value))
  else writeAtomically(at, content.body ?? "")
  for (const name of content.executable ?? []) chmodSync(name === "." ? at : join(at, name), 0o755)
}

const trailers = (ref: Ref, who: Who, extra: [string, string][] = []): [string, string][] => [
  ["Item", `${ref.kind} ${ref.key}`],
  ["Actor", who.actor],
  ...(who.inboxRef === null ? [] : ([["Inbox", `#i${who.inboxRef}`]] as [string, string][])),
  ...extra,
]

// The guards' lists at the root, rebuilt after a list lands accepted, when the login is known.
const lists = (data: string, ref: Ref, root: string) => {
  const login = ref.kind === "list" ? loginOr(data) : undefined
  if (login) deriveHooks(data, login, root)
}

const loginOr = (data: string): string | undefined => {
  try {
    return loginOf(data)
  } catch {
    return undefined
  }
}

const refused = (error: unknown): { message: string; ok: false; status: 400 } => ({
  message: (error as Error).message,
  ok: false,
  status: 400,
})

// An item's next revision, a whole copy with a reason.
export const putItem = (
  data: string,
  ref: Ref,
  content: Content,
  who: Who,
  acceptNow: boolean,
): Outcome<{ rev: string; state: string }> => {
  const shape = contentProblem(ref.kind, { ...content, meta: null })
  if (shape) return { message: shape, ok: false, status: 400 }
  if (content.files && !Object.keys(content.files).every(safe))
    return { message: "a file of the item names a path outside its folder", ok: false, status: 400 }
  const folder = isFolder(ref.kind, content.files)
  if (
    !(content.executable ?? []).every((name) =>
      folder ? Object.hasOwn(content.files ?? {}, name) : name === ".",
    )
  )
    return { message: "executable names a file the item does not hold", ok: false, status: 400 }
  const secret = secretIn({ body: content.body, files: content.files, value: content.value })
  if (secret)
    return {
      message: `the revision holds ${secret}; keep the secret in the Keychain or the environment and name it`,
      ok: false,
      status: 400,
    }
  const files = content.attachments.map((file) => ({
    ...file,
    bytes: Buffer.from(file.bytes, "base64"),
  }))
  const large = files.find((file) => file.bytes.length > ATTACHMENT_LIMIT)
  if (large)
    return { message: `${large.name} is over 50 MB, which GitHub refuses`, ok: false, status: 400 }
  // a script's or a skill's file that starts with #! runs directly, so it is stored 755 even from a copy written without modes, as check-modes holds
  const shebang = folder
    ? Object.keys(content.files ?? {}).filter((name) => content.files![name]!.startsWith("#!"))
    : ref.kind === "script" && content.body?.startsWith("#!")
      ? ["."]
      : []
  const executable = [...new Set([...(content.executable ?? []), ...shebang])]
  const state = acceptNow || !REVIEWED_KINDS.includes(ref.kind) ? "accepted" : "proposed"
  let sha: string | undefined
  try {
    sha = commitExt(
      data,
      ref.scope,
      { author: who.author, reason: who.reason, trailers: trailers(ref, who, [["State", state]]) },
      (dir, root) => {
        place(state === "accepted" ? dir : join(dir, PROPOSED), ref, {
          ...content,
          executable,
        })
        for (const file of files) {
          const hash = new Bun.CryptoHasher("sha256").update(file.bytes).digest("hex")
          writeAtomically(join(dir, "attachments", `${hash}${extname(file.name)}`), file.bytes)
        }
        if (state === "accepted") lists(data, ref, root)
      },
      state === "accepted" && ref.kind === "list",
    )
  } catch (error) {
    return refused(error)
  }
  if (!sha) return { message: "the item already holds this content", ok: false, status: 409 }
  return { ok: true, rev: sha, state }
}

// The files of the item's copy found at a path, or . for a copy that is no folder, each with its bytes and its mode as git stores them, a link as its target and never read through: a proposal a merge brought in can hold bytes that are no text, and links, which Content does not show.
const filesAt = (at: string): Map<string, { bytes: Buffer; mode: string }> => {
  const fileAt = (path: string) =>
    lstatSync(path).isSymbolicLink()
      ? { bytes: readlinkSync(path, "buffer"), mode: "120000" }
      : { bytes: readFileSync(path), mode: runs(path) ? "100755" : "100644" }
  const stat = lstatSync(at, { throwIfNoEntry: false })
  if (!stat) return new Map()
  return new Map(
    stat.isDirectory()
      ? filesIn(at).map((file) => [file, fileAt(join(at, file))])
      : [[".", fileAt(at)]],
  )
}

// Whether the proposal of a rule or a skill adds, changes or removes a file that can run.
const changesCode = (dir: string, ref: Ref): boolean => {
  const [path] = candidates(ref.kind, ref.key)
  const [before, after] = [filesAt(join(dir, path!)), filesAt(join(dir, PROPOSED, path!))]
  return [...new Set([...before.keys(), ...after.keys()])].some((name) => {
    const [was, is] = [before.get(name), after.get(name)]
    if (was && is && was.mode === is.mode && was.bytes.equals(is.bytes)) return false
    return [was, is].some(
      (file) =>
        file &&
        canRun(name, { mode: file.mode, text: file.bytes.toString() }, ref.kind === "skill"),
    )
  })
}

// Whether the owner alone accepts the proposal of an item in the scope's folder at dir: a script, since ops jobs run them, a skill whose own code changes, a rule that can run or is a link, and a rule or a skill whose accepted copy or proposal names a guard or who may read a log or the owner's data (namesGuard), its key and file names read too.
export const ownerAccepts = (dir: string, ref: Ref): boolean =>
  ref.kind === "script" ||
  ((ref.kind === "rule" || ref.kind === "skill") &&
    (changesCode(dir, ref) ||
      namesGuard(
        [
          ref.key,
          ...[readIn(dir, ref), readIn(join(dir, PROPOSED), ref)].flatMap((copy) => [
            copy?.body ?? "",
            ...Object.entries(copy?.files ?? {}).flat(),
          ]),
        ].join("\n"),
      )))

// The commit that last wrote the item's proposal in the scope's folder at dir, or null when it has none.
const proposalHead = (dir: string, ref: Ref): string | null => {
  const proposed = join(PROPOSED, candidates(ref.kind, ref.key)[0]!)
  return existsSync(join(dir, proposed))
    ? extGit(dir, ["log", "-1", "--format=%H", "--", proposed]).out
    : null
}

// The most characters of text, old and new together, a proposal's change is shown in: past it, it is refused, never cut.
export const CHANGE_LIMIT = 200_000

// A character drawn as nothing, as a plain space or as a new line order, and the [ of such a character's code typed out, so a code always stands for the character; an emoji keeps its own style mark.
const HIDDEN =
  /(?<!\p{Extended_Pictographic})\uFE0F|(?!\uFE0F)[\p{Cf}\p{Default_Ignorable_Code_Point}\p{Zl}\p{Zp}]|(?![\t\n])\p{Cc}|(?! )\p{Zs}|[\u2800\u{1D159}]|\[(?=U\+)/gu

const codeOf = (char: string): string =>
  `[U+${char.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}]`

const coded = (text: string): string => text.replace(HIDDEN, codeOf)

const UTF8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true })

// A file's text with each hidden character as its code, or null when its bytes are no text.
const textOf = (bytes: Buffer): string | null => {
  if (bytes.includes(0)) return null
  try {
    return coded(UTF8.decode(bytes))
  } catch {
    return null
  }
}

// Whether a file that is no text is a picture, by its name and its first bytes, and cannot run.
const isPicture = (name: string, file: { bytes: Buffer; mode: string }): boolean =>
  file.mode === "100644" &&
  /\.(?:gif|jpe?g|png|webp)$/i.test(name) &&
  /^(?:\x89PNG\r\n|\xff\xd8\xff|GIF8[79]a|RIFF[^]{4}WEBP)/.test(
    file.bytes.subarray(0, 12).toString("latin1"),
  )

// One copy of a file: its size, its mode as git stores it, and its text, a link's being where it points and a picture's null.
export type ChangedCopy = { bytes: number; mode: string; text: string | null }
export type ChangedFile = { is: ChangedCopy | null; name: string; was: ChangedCopy | null }

// Whether the folder at a path holds a .git entry, its target there or not.
const holdsGit = (at: string): boolean =>
  existsSync(at) &&
  statSync(at).isDirectory() &&
  lstatSync(join(at, ".git"), { throwIfNoEntry: false }) !== undefined

// What accepting the proposal at rev changes, for its card: each file that differs between the accepted copy and the proposal, both whole, and base, git's mode and id of the accepted copy it was read against, or none. It reads the files judgeItem would move, and refuses what a card could not show in full: a proposal that is not rev's, files no commit holds, a git repository of its own in either copy, a file that is neither text nor a picture, and a change past CHANGE_LIMIT.
export const proposalChange = (
  data: string,
  ref: Ref,
  rev: string,
): Outcome<{ base: string; files: ChangedFile[] }> => {
  const dir = scopeDir(data, ref.scope)
  const path = candidates(ref.kind, ref.key)[0]!
  const item = `${ref.kind} ${ref.key}`
  const refuse = (message: string, status: 404 | 409 = 409) =>
    ({ message, ok: false, status }) as const
  const head = proposalHead(dir, ref)
  if (!head) return refuse(`no proposal of ${item} in ${ref.scope}`, 404)
  if (!rev || !head.startsWith(rev))
    return refuse(
      `the proposal of ${item} changed after this card was posted: it is at ${head.slice(0, 7)}, not ${rev.slice(0, 7)}`,
    )
  // read before the files, so a write between the two leaves the older id, which the Approve then refuses
  const base = extGit(dir, ["ls-tree", "HEAD", "--", path]).out.split("\t")[0] || "none"
  const copies = [path, join(PROPOSED, path)]
  // git keeps a repository inside this one as a single entry, so neither its status nor filesIn names what it holds
  const entries = extGit(dir, ["ls-files", "-s", "--", ...copies])
  if (
    entries.code !== 0 ||
    /^160000 /m.test(entries.out) ||
    copies.some((copy) => holdsGit(join(dir, copy)))
  )
    return refuse(`${item} holds a git repository, whose files a card cannot show`)
  const status = extGit(dir, [
    "status",
    "--porcelain",
    "--ignored",
    "--untracked-files=all",
    "--",
    ...copies,
  ])
  if (status.code !== 0 || status.out) return refuse(`${item} holds changes no commit has`)
  const [before, after] = [filesAt(join(dir, path)), filesAt(join(dir, PROPOSED, path))]
  const files: ChangedFile[] = []
  let shown = 0
  for (const at of [...new Set([...before.keys(), ...after.keys()])].sort()) {
    const [was, is] = [before.get(at), after.get(at)]
    if (was && is && was.mode === is.mode && was.bytes.equals(is.bytes)) continue
    const name = coded(at === "." ? basename(path) : at).replace(/[\t\n]/g, codeOf)
    const shows = [was, is].map((file) =>
      file ? { bytes: file.bytes.length, mode: file.mode, text: textOf(file.bytes) } : null,
    )
    if ([was, is].some((file, n) => file && shows[n]!.text === null && !isPicture(name, file)))
      return refuse(`${name} in ${item} is neither text nor a picture`)
    for (const copy of shows) shown += copy?.text?.length ?? 0
    files.push({ is: shows[1]!, name, was: shows[0]! })
  }
  return shown > CHANGE_LIMIT
    ? refuse(
        `the change to ${item} is too large to show: ${shown} characters, over the limit of ${CHANGE_LIMIT}`,
      )
    : { base, files, ok: true }
}

export type Verdict = { kind: "accept" } | { kind: "reject" } | { kind: "score"; score: number }

// A proposal judged: a score below 5 is recorded as an empty commit, as is a 5 on a proposal the owner alone accepts, any other 5 or the owner's accept moves it out of proposed/ over the accepted copy, and a reject removes it. Each refuses unless the proposal is still the revision named, so a judge never decides a proposal written after it read, and answers with that revision whole; a score is its author's, refused from the proposal's own author.
export const judgeItem = (
  data: string,
  ref: Ref,
  rev: string,
  verdict: Verdict,
  who: Who,
): Outcome<{ proposal: string; rev: string; state: string }> => {
  if (verdict.kind === "accept" && who.author !== "owner")
    return { message: "accept is the owner's call; a reviewer scores it", ok: false, status: 400 }
  const dir = scopeDir(data, ref.scope)
  const [path] = candidates(ref.kind, ref.key)
  const proposed = join(PROPOSED, path!)
  const head = proposalHead(dir, ref)
  if (!head)
    return {
      message: `no proposal of ${ref.kind} ${ref.key} in ${ref.scope}`,
      ok: false,
      status: 404,
    }
  if (!rev || !head.startsWith(rev))
    return {
      message: `the proposal is at ${head.slice(0, 12)}, not ${rev}; read it again`,
      ok: false,
      status: 409,
    }
  if (verdict.kind === "score") {
    const writer = extGit(dir, ["log", "-1", "--format=%an", head]).out
    if (who.author === writer)
      return {
        message: `${writer} wrote this proposal, so another session scores it`,
        ok: false,
        status: 400,
      }
  }
  const accepts =
    verdict.kind === "accept" ||
    (verdict.kind === "score" && verdict.score === 5 && !ownerAccepts(dir, ref))
  const state = accepts ? "accepted" : verdict.kind === "reject" ? "rejected" : "proposed"
  const extra: [string, string][] = [
    ["Verdict", verdict.kind],
    ...(verdict.kind === "score"
      ? ([
          ["Score", String(verdict.score)],
          ["Reviewer", who.author],
        ] as [string, string][])
      : []),
    ["State", state],
  ]
  let sha: string | undefined
  try {
    sha = commitExt(
      data,
      ref.scope,
      {
        allowEmpty: true,
        author: who.author,
        reason: who.reason,
        trailers: trailers(ref, who, extra),
      },
      (at, root) => {
        if (state === "rejected") rmSync(join(at, proposed), { force: true, recursive: true })
        if (state !== "accepted") return
        rmSync(join(at, path!), { force: true, recursive: true })
        mkdirSync(dirname(join(at, path!)), { recursive: true })
        renameSync(join(at, proposed), join(at, path!))
        lists(data, ref, root)
      },
      state === "accepted" && ref.kind === "list",
    )
  } catch (error) {
    return refused(error)
  }
  return { ok: true, proposal: head, rev: sha!, state }
}

const scopes = (data: string): string[] => [
  ...scopesIn(data),
  ...(existsSync(coreDir()) ? [CORE] : []),
]

const keyOf = (name: string, kind: Kind) =>
  kind === "list"
    ? name.replace(/\.json$/, "")
    : kind === "skill" || kind === "script"
      ? name
      : name.replace(/\.md$/, "")

// Every item each scope holds, accepted or proposed, by scope, kind and key, core's marked read-only since it ships with the checkout; a folder's .gitkeep is no item.
export const listItems = (data: string, filter: { kind?: Kind; scope?: string } = {}) => {
  const rows: {
    accepted: boolean
    key: string
    kind: Kind
    proposed: boolean
    readOnly: boolean
    scope: string
  }[] = []
  for (const scope of scopes(data)) {
    if (filter.scope && filter.scope !== scope) continue
    const dir = scopeDir(data, scope)
    for (const kind of KINDS) {
      if (filter.kind && filter.kind !== kind) continue
      const seen = new Map<string, { accepted: boolean; proposed: boolean }>()
      for (const [where, at] of [
        ["accepted", join(dir, `${kind}s`)],
        ["proposed", join(dir, PROPOSED, `${kind}s`)],
      ] as const)
        for (const name of existsSync(at) ? readdirSync(at).sort() : []) {
          if (name === ".gitkeep") continue
          const key = keyOf(name, kind)
          seen.set(key, {
            ...(seen.get(key) ?? { accepted: false, proposed: false }),
            [where]: true,
          })
        }
      for (const [key, found] of seen)
        rows.push({ ...found, key, kind, readOnly: scope === CORE, scope })
    }
  }
  return rows
}

// An item as it stands, its accepted copy else its proposal, or as the revision named wrote it.
export const showItem = (data: string, ref: Ref, rev?: string) => {
  const dir = scopeDir(data, ref.scope)
  if (!rev) {
    const accepted = readIn(dir, ref)
    const content = accepted ?? readIn(join(dir, PROPOSED), ref)
    return content && { ...ref, content, state: accepted ? "accepted" : "proposed" }
  }
  const [path] = candidates(ref.kind, ref.key)
  const proposed = join(PROPOSED, path!)
  // a revision that wrote or judged this item reads from the paths its trailers name: a proposal from proposed/, a reject from proposed/ just before it removed it
  const trailers = extGit(dir, [
    "log",
    "-1",
    "--format=%(trailers:key=Item,valueonly)%x00%(trailers:key=State,valueonly)",
    "--end-of-options",
    rev,
  ])
  const [item, written] = trailers.out.split("\0").map((part) => part.trim())
  const ownRead = {
    accepted: ["accepted", path!, rev],
    proposed: ["proposed", proposed, rev],
    rejected: ["rejected", proposed, `${rev}^`],
  } as const
  const ownState =
    item === `${ref.kind} ${ref.key}`
      ? written === "accepted" || written === "rejected"
        ? written
        : "proposed"
      : null
  const reads = ownState ? [ownRead[ownState]] : [ownRead.accepted, ownRead.proposed]
  // a proposal that has since landed reads accepted: the commit that next changed proposed/ is its accept, its reject, or the proposal that replaced it, since judgeItem accepts only that path's last writer
  const next =
    ownState === "proposed"
      ? extGit(dir, [
          "log",
          "--reverse",
          "--ancestry-path",
          "--format=%(trailers:key=State,valueonly)%x00",
          "--end-of-options",
          `${rev}..HEAD`,
          "--",
          proposed,
        ])
          .out.split("\0")[0]
          ?.trim()
      : undefined
  for (const [state, at, tree] of reads) {
    const listed = extGit(dir, ["ls-tree", "-r", tree, "--", at])
    if (listed.code !== 0) return null
    const entries = listed.out
      .split("\n")
      .filter(Boolean)
      .map((line) => [line.slice(line.indexOf("\t") + 1), line.startsWith("100755 ")] as const)
    const names = entries.map(([name]) => name)
    if (!names.length) continue
    const show = (name: string) => mustGitRaw(dir, ["show", `${tree}:${name}`])
    const content: Content = { attachments: [], body: null, files: null, value: null }
    if (names.length > 1 || names[0] !== at)
      content.files = Object.fromEntries(names.map((name) => [relative(at, name), show(name)]))
    else if (ref.kind === "list") content.value = JSON.parse(show(at))
    else content.body = show(at)
    const executable = entries.flatMap(([name, runs]) =>
      runs ? [name === at ? "." : relative(at, name)] : [],
    )
    return {
      ...ref,
      content: executable.length ? { ...content, executable } : content,
      rev,
      state: next === "accepted" ? "accepted" : state,
    }
  }
  return null
}

// Each script's or skill's tracked file, as <scope> <path>, that starts with #! but is stored without its executable bit, read and never changed: playground ext check-modes, run once to find what a put wrote at 644 before put kept the bit.
export const lostModes = (data: string): string[] =>
  scopesIn(data).flatMap((scope) => {
    const dir = scopeDir(data, scope)
    return mustGit(dir, ["ls-files", "-s", "-z"])
      .split("\0")
      .filter(Boolean)
      .flatMap((entry) => {
        const [info = "", path = ""] = entry.split("\t")
        const lost =
          info.startsWith("100644 ") &&
          /^(?:proposed\/)?(?:scripts|skills)\//.test(path) &&
          readFileSync(join(dir, path)).subarray(0, 2).toString() === "#!"
        return lost ? [`${scope} ${path}`] : []
      })
  })

// Every commit that wrote or judged the item, newest first: playground ext why.
export const itemHistory = (data: string, ref: Ref) =>
  extLog(data, ref.scope, ["Item", `${ref.kind} ${ref.key}`])

// The item's change between two revisions, as git's diff of its paths.
export const diffItem = (data: string, ref: Ref, from: string, to: string): string[] | null => {
  const [path] = candidates(ref.kind, ref.key)
  const diff = extGit(scopeDir(data, ref.scope), [
    "diff",
    "--end-of-options",
    from,
    to,
    "--",
    path!,
    join(PROPOSED, path!),
  ])
  return diff.code === 0 ? diff.out.split("\n").filter(Boolean) : null
}

// The words in each scope's items, by line and by key, accepted before proposed within a scope, at most 50.
export const searchItems = (data: string, words: string, kind?: Kind) => {
  type Found = { key: string; kind: Kind; line: string; scope: string; state: State }
  type State = "accepted" | "proposed"
  const found: Found[] = []
  const kinds = kind ? [kind] : KINDS
  const needle = words.toLowerCase()
  for (const scope of scopes(data)) {
    const dir = scopeDir(data, scope)
    const grep = extGit(dir, [
      "-c",
      "core.quotePath=false",
      "grep",
      "-n",
      "-I",
      "-i",
      "-F",
      "-e",
      words,
      "--",
      ...kinds.flatMap((k) => [`${k}s`, join(PROPOSED, `${k}s`)]),
    ])
    const rows: Found[] = []
    for (const line of grep.code === 0 ? grep.out.split("\n") : []) {
      const [file, number, ...text] = line.split(":")
      const state = file!.startsWith(`${PROPOSED}/`) ? "proposed" : "accepted"
      const [folder, name] = (
        state === "proposed" ? file!.slice(PROPOSED.length + 1) : file!
      ).split("/")
      const k = folder!.slice(0, -1) as Kind
      rows.push({
        key: keyOf(name!, k),
        kind: k,
        line: `${file}:${number}: ${text.join(":").trim()}`,
        scope,
        state,
      })
    }
    for (const item of listItems(data, { kind, scope }))
      for (const state of ["accepted", "proposed"] as const) {
        const hit = rows.some(
          (r) => r.kind === item.kind && r.key === item.key && r.state === state,
        )
        if (item[state] && !hit && item.key.toLowerCase().includes(needle)) {
          const [path] = candidates(item.kind, item.key)
          rows.push({
            key: item.key,
            kind: item.kind,
            line: state === "proposed" ? join(PROPOSED, path!) : path!,
            scope,
            state,
          })
        }
      }
    found.push(
      ...rows.filter((r) => r.state === "accepted"),
      ...rows.filter((r) => r.state === "proposed"),
    )
    if (found.length >= 50) return found.slice(0, 50)
  }
  return found
}

// A scope's name: a GitHub login or org, as its folder and its repository take it.
export const SCOPE_NAME = /^[A-Za-z0-9][A-Za-z0-9-]*$/

// Every scope's folder cloned into dir/<scope>, its history with it: playground ext export.
export const exportTo = (data: string, dir: string): string[] => {
  if (existsSync(dir) && readdirSync(dir).length)
    throw new Error(`${dir} is not empty: export into a new folder`)
  mkdirSync(dir, { recursive: true })
  return withLock(data, () =>
    scopesIn(data).map((scope) => {
      mustGit(dir, ["clone", "-q", scopeDir(data, scope), scope])
      return `exported ${scope} to ${join(dir, scope)}`
    }),
  )
}

// Every scope's tracked files as <scope>/<path> to its bytes, read under the lock: what the nightly backup writes until ext sync takes it over.
export const extFiles = (data: string): Map<string, Buffer> =>
  withLock(data, () => {
    const files = new Map<string, Buffer>()
    for (const scope of scopesIn(data)) {
      const dir = scopeDir(data, scope)
      for (const path of mustGit(dir, ["ls-files", "-z"]).split("\0").filter(Boolean))
        files.set(`${scope}/${path}`, readFileSync(join(dir, path)))
    }
    return files
  })

const secretsUnder = (dir: string): string[] =>
  filesIn(dir).flatMap((file) => {
    const found = secretIn(readFileSync(join(dir, file), "utf8"))
    return found ? [`${file} holds ${found}`] : []
  })

// An export brought in, each dir/<scope> on its own: a scope this machine lacks is cloned, one whose history the export carries on fast-forwards, and any other has the export's files copied over as one commit; with dryRun, only what each would do and git's stat of it. Refused whole when any file holds something secret-shaped.
export const importFrom = (
  data: string,
  dir: string,
  dryRun: boolean,
  who: Who,
): Outcome<{ lines: string[] }> => {
  const scopes = readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && SCOPE_NAME.test(entry.name))
    .map((entry) => entry.name)
    .sort()
  if (scopes.includes(CORE))
    return {
      message: "core ships with the checkout; leave it out of an import",
      ok: false,
      status: 400,
    }
  const secrets = scopes.flatMap((scope) =>
    secretsUnder(join(dir, scope)).map((line) => `${scope}/${line}`),
  )
  if (secrets.length)
    return { message: `refused, nothing imported: ${secrets.join("; ")}`, ok: false, status: 400 }
  const lines: string[] = []
  for (const scope of scopes) {
    const from = join(dir, scope)
    const into = scopeDir(data, scope)
    if (!existsSync(join(into, ".git"))) {
      lines.push(`+ ${scope}: new, ${filesIn(from).length} files`)
      if (!dryRun)
        withLock(data, () => {
          mkdirSync(extensionsDir(data), { recursive: true })
          if (existsSync(join(from, ".git"))) {
            mustGit(extensionsDir(data), ["clone", "-q", from, scope])
            mustGit(into, ["remote", "remove", "origin"])
          }
        })
      if (!dryRun && !existsSync(join(from, ".git"))) copyTree(data, scope, from, who)
      continue
    }
    const fetched =
      existsSync(join(from, ".git")) &&
      withLock(data, () => extGit(into, ["fetch", "-q", from, "HEAD"]).code === 0, {
        scopes: [scope],
      })
    const forward =
      fetched && extGit(into, ["merge-base", "--is-ancestor", "HEAD", "FETCH_HEAD"]).code === 0
    const stat = fetched
      ? mustGit(into, ["diff", "--stat", "HEAD", "FETCH_HEAD"])
      : `${filesIn(from).length} files`
    lines.push(
      `~ ${scope}: ${forward ? "fast-forward" : "copied as one commit"}`,
      ...stat.split("\n").filter(Boolean),
    )
    if (dryRun) continue
    if (forward)
      withLock(data, () => mustGit(into, ["merge", "-q", "--ff-only", "FETCH_HEAD"]), {
        scopes: [scope],
      })
    else copyTree(data, scope, from, who)
  }
  const login = dryRun ? undefined : loginOr(data)
  if (login) withLock(data, () => deriveHooks(data, login))
  return { lines, ok: true }
}

const copyTree = (data: string, scope: string, from: string, who: Who) =>
  writeTree(
    data,
    scope,
    new Map(filesIn(from).map((file) => [file, readFileSync(join(from, file))])),
    {
      author: who.author,
      reason: who.reason,
      trailers: [
        ["Actor", who.actor],
        ["Import", from],
      ],
    },
    undefined,
    (file) => (statSync(join(from, file)).mode & 0o111) !== 0,
  )

// The guards' list files of a folder (extensions/core/lists in a checkout) into the login's lists, one commit, then the root's lists derived: what a fresh machine seeds its guards with. With keep, a list the login already holds stays as it is, so a second seed changes nothing.
export const importLists = (
  data: string,
  dir: string,
  dryRun: boolean,
  who: Who,
  keep = false,
): Outcome<{ lines: string[] }> => {
  let login: string
  try {
    login = loginOf(data)
  } catch (error) {
    return refused(error)
  }
  const lines: string[] = []
  const files = new Map<string, string>()
  for (const name of GUARD_LISTS) {
    const file = join(dir, `${name}.json`)
    if (keep && existsSync(join(scopeDir(data, login), "lists", `${name}.json`))) {
      lines.push(`= list ${login} ${name} kept`)
      continue
    }
    if (!existsSync(file)) {
      lines.push(
        `- ${name}: no ${file}; add it with playground ext put ${login} list ${name} <file> --reason <why>`,
      )
      continue
    }
    const text = readFileSync(file, "utf8")
    const secret = secretIn(text)
    if (secret) return { message: `${file} holds ${secret}`, ok: false, status: 400 }
    files.set(`lists/${name}.json`, stableJson(JSON.parse(text)))
    lines.push(`+ list ${login} ${name} from ${file}`)
  }
  if (dryRun || !files.size) return { lines, ok: true }
  try {
    const sha = commitExt(
      data,
      login,
      {
        author: who.author,
        reason: who.reason,
        trailers: [
          ["Actor", who.actor],
          ["Import", dir],
        ],
      },
      (at, root) => {
        for (const [path, text] of files) writeAtomically(join(at, path), text)
        deriveHooks(data, login, root)
      },
    )
    lines.push(sha ? `committed ${sha.slice(0, 12)}` : "unchanged")
  } catch (error) {
    return refused(error)
  }
  return { lines, ok: true }
}
