// The archive rule of no-env-dump: an unzip or a tar -x that would extract a private path (login state, a token) is refused, its archive listed first by the program itself with the call's own members and excludes, so what the call leaves out is read as that program reads it.

import { parseFlags, pathOf, places, unreadable, type Visit, type Word } from "./shell"

// What a private path is, and the patterns that leave it out.
const PRIVATE: { name: RegExp; tar: string; zip: string[] }[] = [
  { name: /credential/, tar: "*credential*", zip: ["*credential*"] },
  { name: /(?:^|\/)\.env/, tar: ".env*", zip: [".env*", "*/.env*"] },
  { name: /token/, tar: "*token*", zip: ["*token*"] },
  { name: /(?:^|\/)wa-/, tar: "wa-*", zip: ["wa-*", "*/wa-*"] },
  { name: /(?:^|\/)whatsapp\//, tar: "whatsapp", zip: ["whatsapp/*", "*/whatsapp/*"] },
]
// A source file, which its name's words make no secret, the template .env.example and the one migration of this repo a word of the list names; a wa-* name stays private whatever it ends in
const SOURCE =
  /\.(?:[cm]?[jt]s|[jt]sx|map|md)$|(?:^|\/)\.env\.example$|(?:^|\/)packages\/db\/drizzle\/0010_claude_entry_token_index\.sql$/
// A folder's own entry holds nothing, so its files are judged alone
const isPrivate = (name: string, kind: (typeof PRIVATE)[number]) =>
  !name.endsWith("/") && kind.name.test(name) && (kind.tar === "wa-*" || !SOURCE.test(name))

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

type Extraction = { archive?: Word; list: (path: string) => string[] }

// A word the hook reads whole; a glob the shell may expand is not one
const literal = (word: Word) => !word.glob && !unreadable(word)
// The members a call names, none (the whole archive) when one of them is not read whole
const chosen = (members: Word[]) => (members.every(literal) ? members.map((w) => w.value) : [])

// An unzip's archive and listing: options, the archive, members, then -x with excludes and -d with a folder in any order. Undefined when it extracts nothing: -l, -p, -t, -v or -Z before the archive, or no archive at all.
function unzipped(args: Word[]): Extraction | undefined {
  let k = 0
  let anyCase = false
  for (; /^-./.test(args[k]?.value ?? ""); k++) {
    // -d and -P take the rest of their word, or the next one
    const [, letters, takes, value] = /^-([^dP]*)([dP]?)(.*)$/.exec(args[k].value) ?? []
    if (/[lptvZ]/.test(letters)) return
    if (letters.includes("C")) anyCase = true
    if (takes && !value) k++
  }
  const archive = args[k]
  if (!archive) return
  const members: Word[] = []
  const excludes: Word[] = []
  let into = members
  for (k++; k < args.length; k++) {
    if (args[k].value === "-x") into = excludes
    else if (args[k].value === "-d") k++
    else if (!args[k].value.startsWith("-d")) into.push(args[k])
  }
  const kept = excludes.filter(literal).map((w) => w.value)
  return {
    archive,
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

// The names a listing prints, or undefined when the program cannot list the archive in time. The program gets a bare environment, since tar and unzip read options from it.
async function names(command: string[]): Promise<string | undefined> {
  try {
    const proc = Bun.spawn(command, {
      env: { LC_ALL: "C", PATH: process.env.PATH },
      stderr: "ignore",
      stdin: "ignore",
      timeout: LIST_MS,
    })
    const [listed, code] = await Promise.all([new Response(proc.stdout).text(), proc.exited])
    // unzip exits 1 on a warning, and 11 when no member matches
    return code === 0 || (command[0] === "unzip" && (code === 1 || code === 11))
      ? listed
      : undefined
  } catch {
    return undefined
  }
}

export const extraction: Visit = async (cmd, { args: typed, name, xargs }, env) => {
  const zip = name === "unzip"
  if (!zip && name !== "bsdtar" && name !== "tar") return
  // a variable the line sets once reads as its value
  const args = typed.map((w) => (unreadable(w) ? (env.hold?.(w, cmd, env) ?? w) : w))
  const call = zip ? unzipped(args) : untarred(name, args)
  if (!call && !(zip && xargs && args.length === 0)) return
  const { archive, list } = call ?? {}
  const paths = places(env).map((at) => archive && literal(archive) && pathOf(archive, at))
  const listed = await Promise.all(
    paths.map((path) => (path && list ? names(list(path)) : undefined)),
  )
  if (listed.every((text) => text === undefined))
    return `no-env-dump hook refuses an extraction by ${name} of an archive it cannot list, since it may hold login state or a token: save the archive with a call of its own, then extract it by its literal path.`
  const found = PRIVATE.filter((kind) =>
    listed.some((text) => text?.split("\n").some((n) => isPrivate(n, kind))),
  )
  if (found.length === 0) return
  const quoted = (patterns: string[]) => patterns.map((p) => `'${p}'`).join(" ")
  const excludes = zip
    ? `-x ${quoted(found.flatMap((kind) => kind.zip))}`
    : found.map((kind) => `--exclude='${kind.tar}'`).join(" ")
  return `no-env-dump hook refuses this extraction by ${name}: the archive holds a private path (login state or a token). Extract only the members you need, or add ${excludes}.`
}
