// The archive rule of no-env-dump: an unzip or a tar -x that would extract a private path (login state, a token) is refused, its archive listed first by the program itself with the call's own members and excludes, so what the call leaves out is read as that program reads it.

import { basename, isAbsolute } from "node:path"

import {
  type Command,
  type Env,
  examine,
  parseFlags,
  pathOf,
  places,
  slotWords,
  unknown,
  unreadable,
  type Visit,
  type Word,
} from "./shell"

// What a private path is, in any case, and the patterns that leave out the word as the archive spells it
type Kind = { name: RegExp; tar: (word: string) => string; zip: (word: string) => string[] }
const anywhere = { tar: (w: string) => `*${w}*`, zip: (w: string) => [`*${w}*`] }
const leading = { tar: (w: string) => `${w}*`, zip: (w: string) => [`${w}*`, `*/${w}*`] }
const PRIVATE: Kind[] = [
  { name: /credential/i, ...anywhere },
  { name: /(?<=^|\/)\.env/i, ...leading },
  { name: /token/i, ...anywhere },
  { name: /(?<=^|\/)wa-/i, ...leading },
  { name: /(?<=^|\/)whatsapp(?=\/)/i, tar: (w) => w, zip: (w) => [`${w}/*`, `*/${w}/*`] },
]
// A source file, which its name's words make no secret, the template .env.example and the one migration of this repo a word of the list names; a wa-* name stays private whatever it ends in
const SOURCE =
  /\.(?:[cm]?[jt]s|[jt]sx|map|md)$|(?:^|\/)\.env\.example$|(?:^|\/)packages\/db\/drizzle\/0010_claude_entry_token_index\.sql$/i
// The word that makes a name private by one kind; a folder's own entry holds nothing, so its files are judged alone
function privateWord(name: string, kind: Kind): string | undefined {
  const word = kind.name.exec(name)?.[0]
  if (!word || name.endsWith("/")) return
  return word.toLowerCase() === "wa-" || !SOURCE.test(name) ? word : undefined
}

// The text of a call the reader threw on, when it may extract: unzip, or tar with a later word that may hold an x among its letters
export const READS_AS_EXTRACTION = /\bunzip\b|\b(?:bsd)?tar\b[^;|&]*\s-{0,2}(?:\w*x|get\b)/
// find's actions that run the words after them as a command, up to a ; or +
const FIND_RUNS = new Set(["-exec", "-execdir", "-ok", "-okdir"])
// The programs that do not write the archive they name; any other one that names the archive before the extraction may have written it
const READERS = new Set([
  "[",
  "[[",
  "du",
  "echo",
  "file",
  "ls",
  "md5sum",
  "sha256sum",
  "shasum",
  "stat",
  "test",
  "unzip",
  "wc",
])

// Inside the hook's 13 s deadline
const LIST_MS = 8000

// Tar's options that take a value; one missing here leaves its value a member the archive does not hold, so the listing fails and the call is refused.
const TAR_LETTERS = "bCfFgHIKLNTVX"
const TAR_TAKES = new Set([
  ...[...TAR_LETTERS].map((letter) => `-${letter}`),
  "--directory",
  "--exclude",
  "--exclude-from",
  "--file",
  "--files-from",
  "--strip-components",
  "--transform",
  "--use-compress-program",
])
// The options that change which members a pattern matches, in the order the call gives them
const TAR_MATCHES = /^--(?:(?:no-)?(?:anchored|ignore-case|wildcards|wildcards-match-slash))$/

// `excludes` is set on an unzip that already has its one -x, `unlike` on one whose options make its listing differ from what it extracts
type Extraction = {
  archive?: Word
  excludes?: boolean
  list: (path: string) => string[]
  unlike?: boolean
}

// A word the hook reads whole; a glob the shell may expand is not one
const literal = (word: Word) => !word.glob && !unreadable(word)
// The members a call names, none (the whole archive) when one of them is not read whole
const chosen = (members: Word[]) => (members.every(literal) ? members.map((w) => w.value) : [])

// An unzip's archive and listing: options, the archive, members, then -x with excludes and -d with a folder, which ends the excludes. Undefined when it extracts nothing: -l, -p, -t, -v or -Z before the archive.
function unzipped(args: Word[]): Extraction | undefined {
  let k = 0
  let anyCase = false
  // -W changes what a pattern matches, and a second -x is no exclude to unzip, so the listing cannot stand for either call
  let unlike = false
  for (; /^-./.test(args[k]?.value ?? ""); k++) {
    // -d and -P take the rest of their word, or the next one
    const [, letters, takes, value] = /^-([^dP]*)([dP]?)(.*)$/.exec(args[k].value) ?? []
    if (/[lptvZ]/.test(letters)) return
    if (letters.includes("C")) anyCase = true
    if (letters.includes("W")) unlike = true
    if (takes && !value) k++
  }
  const archive: Word | undefined = args[k]
  const members: Word[] = []
  const excludes: Word[] = []
  let into = members
  for (k++; k < args.length; k++) {
    if (args[k].value === "-x") {
      if (into === excludes || excludes.length > 0) unlike = true
      into = excludes
    } else if (args[k].value.startsWith("-d")) {
      if (args[k].value === "-d") k++
      into = members
    } else into.push(args[k])
  }
  const kept = excludes.filter(literal).map((w) => w.value)
  return {
    archive,
    excludes: excludes.length > 0,
    unlike: unlike && !!archive,
    list: (path) => [
      "unzip",
      anyCase ? "-Z1C" : "-Z1",
      path,
      ...chosen(members),
      ...(kept.length > 0 ? ["-x", ...kept] : []),
    ],
  }
}

// A tar's archive and listing, undefined when it does not extract.
function untarred(name: string, args: Word[]): Extraction | undefined {
  // tar's old style: a first word of letters with no dash, whose values are the next words in turn
  const old = args[0] && !args[0].value.startsWith("-") ? args[0] : undefined
  let rest = args
  let archive: Word | undefined
  if (old) {
    const values = [...old.value].filter((letter) => TAR_LETTERS.includes(letter))
    archive = values.includes("f") ? args[1 + values.indexOf("f")] : undefined
    rest = args.slice(1 + values.length)
  }
  const { flags, positionals } = parseFlags(rest, TAR_TAKES)
  if (!old?.value.includes("x") && !flags.some((f) => /^(?:-x|--ext\w*|--get)$/.test(f.name)))
    return
  archive = flags.find((f) => f.name === "-f" || f.name === "--file")?.value ?? archive
  const matching = flags.flatMap((f) => {
    if (TAR_MATCHES.test(f.name)) return [f.name]
    return f.name === "--exclude" && f.value && literal(f.value)
      ? [`--exclude=${f.value.value}`]
      : []
  })
  return {
    archive: archive?.value === "-" ? undefined : archive,
    list: (path) => [name, "-tf", path, ...matching, "--", ...chosen(positionals)],
  }
}

// The names a listing prints, "slow" when the archive takes longer than the time it has, or undefined when the program cannot list it. The program gets a bare environment, since tar and unzip read options from it.
async function names(command: string[]): Promise<string[] | "slow" | undefined> {
  try {
    const proc = Bun.spawn(command, {
      env: { LC_ALL: "C", PATH: process.env.PATH },
      stderr: "ignore",
      stdin: "ignore",
      timeout: LIST_MS,
    })
    const [listed, code] = await Promise.all([new Response(proc.stdout).text(), proc.exited])
    if (proc.signalCode) return "slow"
    // unzip exits 1 on a warning, and 11 when no member matches
    const read = code === 0 || (command[0] === "unzip" && (code === 1 || code === 11))
    return read ? listed.split("\n") : undefined
  } catch {
    return undefined
  }
}

// The verdict on one extraction, its archive listed in every folder the shell may be in; `written` holds each word of a command before it that may name a file it wrote, whose listing now is not what the call extracts.
async function judged(
  name: string,
  { archive, excludes, list, unlike }: Extraction,
  env: Env,
  written: string[],
): Promise<string | undefined> {
  if (unlike)
    return `no-env-dump hook refuses this extraction by ${name}: with -W or a second -x its listing can differ from what it extracts, so it may bring out login state or a token. Drop -W, and put every exclude after one -x.`
  const known =
    archive &&
    literal(archive) &&
    !written.some((word) => word.endsWith(basename(archive.value))) &&
    (isAbsolute(archive.value) || !(env.cwdUnread || env.cwdAnywhere))
  const paths = known ? places(env).map((at) => pathOf(archive, at)) : []
  const listed = await Promise.all(paths.map((path) => (path ? names(list(path)) : undefined)))
  if (listed.includes("slow"))
    return `no-env-dump hook refuses this extraction by ${name}: its archive took over ${LIST_MS / 1000} s to list, so it may hold login state or a token. Decompress it with a call of its own (gunzip, unxz or zstd -d), then extract the .tar it leaves by its literal path, which lists fast.`
  if (listed.every((entries) => entries === undefined))
    return `no-env-dump hook refuses an extraction by ${name} of an archive it cannot list, since it may hold login state or a token: save the archive with a call of its own, then extract it by its literal path, naming only members it holds and writing a long option's value with = (--owner=me).`
  const zip = name === "unzip"
  const entries = listed.flatMap((found) => found ?? [])
  const patterns = PRIVATE.flatMap((kind) =>
    entries.flatMap((entry) => {
      const word = privateWord(entry, kind)
      if (!word) return []
      return zip ? kind.zip(word).map((p) => `'${p}'`) : [`--exclude='${kind.tar(word)}'`]
    }),
  )
  if (patterns.length === 0) return
  const left = [...new Set(patterns)].join(" ")
  const add = excludes ? `${left} to its -x` : `${zip ? "-x " : ""}${left}`
  return `no-env-dump hook refuses this extraction by ${name}: the archive holds a private path (login state or a token). Extract only the members you need, or add ${add}.`
}

// One call's visit, run-slot's and find's own commands followed.
export function extractions(): Visit {
  const written: string[] = []
  // the line's command each inner command run-slot or find runs came from, whose steady variables it reads
  const outer = new WeakMap<Command, Command>()
  const visit: Visit = async (cmd, parsed, env) => {
    const { name, xargs } = parsed
    const line = outer.get(cmd) ?? cmd
    const inner = (words: Word[], at = env) => {
      const ran = { ...cmd, words }
      outer.set(ran, line)
      return examine(ran, at, visit, false)
    }
    const slot = slotWords(parsed)
    if (slot?.length) return inner(slot)
    if (name === "find")
      for (const [k, word] of parsed.args.entries()) {
        if (!FIND_RUNS.has(word.value)) continue
        const words = parsed.args.slice(k + 1)
        const end = words.findIndex((w) => w.value === ";" || w.value === "+")
        // -execdir and -okdir run in each match's own folder
        const at = word.value.endsWith("dir") ? { ...env, cwdUnread: true } : env
        const verdict = await inner(end === -1 ? words : words.slice(0, end), at)
        if (verdict) return verdict
      }
    // a variable the line sets once reads as its value, and xargs adds words the hook cannot read
    const args = parsed.args.map((w) => (unreadable(w) ? (env.hold?.(w, line, env) ?? w) : w))
    if (xargs) args.push({ quoted: true, ...unknown("xargs' input") })
    const tar = name === "bsdtar" || name === "tar"
    const call = name === "unzip" ? unzipped(args) : tar ? untarred(name, args) : undefined
    if (call && (call.archive || tar)) {
      const verdict = await judged(name, call, env, written)
      if (verdict) return verdict
    }
    const reads = READERS.has(name) || (tar && /^-?[tx]/.test(args[0]?.value ?? ""))
    for (const word of [...(reads ? [] : args), ...cmd.redirects.map((r) => r.target)])
      if (word) written.push(word.value)
  }
  return visit
}
