// PreToolUse hook: refuses a git merge or git pull with the ours strategy or the ours strategy option, since the PR's squash onto canary then deletes whatever canary added that the merge ignored, while canary reads as merged in and every gate stays green; a git merge, pull or commit with its hooks off (--no-verify, a commit's -n), since its commit then skips commit-msg and a commit's pre-commit; a git commit, merge, pull or push with a hook manager switch in its environment, which turns its hooks off the same way; a git call that defines an alias on its own line, which can carry any of them; and a git config call that saves core.hooksPath, since every worktree shares the repository's config, so every worktree's hooks stop unseen.

import {
  BUDGET_MS,
  exceptionPath,
  exceptionProblem,
  liveDecision,
  plainLine,
  type ReadDecision,
} from "./hooks-off"
import { input } from "./input"
import { gitCall } from "./no-main-checkout"
import { gitCommand } from "./no-stash"
import { fromFactory } from "./role"
import {
  BRACE,
  EXPORTS,
  type Command,
  braceWords,
  type Env,
  GIT_TAKES,
  knownVariables,
  lex,
  marked,
  parse,
  PRINTERS,
  writesFile,
  program,
  run,
  RUNS_TEXT,
  SHELLS,
  type Text,
  visible,
  type Visit,
  type Word,
} from "./shell"

const SUBS = new Set(["merge", "pull"])
// The subcommands whose --no-verify turns off the hooks of the commit they make
const VERIFIED = new Set(["commit", "merge", "pull"])
// Short options of git merge and git pull that take a value, attached or as the next word; ATTACHED's take only an attached one.
const SHORT_TAKES = new Set(["F", "X", "m", "o", "s"])
// Short options whose value is only an attached one, so the next word is an option of its own: -S (merge, pull, commit), pull's -j, commit's -u
const ATTACHED = new Set(["S", "j", "u"])
// How deep the hook follows an alias whose text names another alias; a deeper chain is refused
const ALIAS_DEPTH = 8
// A brace sequence ({x..y}), which braceWords leaves as written
const SEQUENCE = /\{[^{}]*\.\.[^{}]*\}/
const INSTEAD =
  "Merge canary in plainly instead: git merge origin/canary, and resolve each conflict keeping both sides' meaning. With ours, the PR's squash onto canary deletes whatever canary added that the merge ignored, while every gate still reads green."

// Where the owner's dated exception for a commit lives (hooks-off.ts).
const EXCEPTION = (path: string) =>
  `A commit with its hooks off passes only once the owner answers an Inbox decision with a go and the dispatcher records it in ${path} as {"exceptions": [{"ask": "#i<n>", "branch": "<branch prefix>", "repo": "<owner>/<name>"}]} for that UTC day; ask up the chain for one.`

// core.hooksPath, its section and name read in any case, as git reads a key
const HOOKS_PATH = /^core\.hookspath$/i
// git config's options that take the next word as their value, each also by a prefix git reads as it
const CONFIG_TAKES = new Set([
  "--blob",
  "--comment",
  "--default",
  "--file",
  "--type",
  "--url",
  "--value",
  "-f",
  "-t",
])
// git config's options and subcommands that read, remove or edit a key, never save one by its words; a section rename is read on its own (renames)
const CONFIG_READS = new Set([
  "--edit",
  "--get",
  "--get-all",
  "--get-color",
  "--get-colorbool",
  "--get-regexp",
  "--get-urlmatch",
  "--list",
  "--remove-section",
  "--unset",
  "--unset-all",
  "-e",
  "-l",
  "edit",
  "get",
  "list",
  "remove-section",
  "unset",
])
// A long option git reads as one that takes a value: a CONFIG_TAKES name whole or a prefix of one, so --comm takes the next word as --comment does
const takesValue = (v: string): boolean =>
  CONFIG_TAKES.has(v) ||
  (v.startsWith("--") &&
    v.length > 2 &&
    !v.includes("=") &&
    [...CONFIG_TAKES].some((t) => t.startsWith(v)))
// --rename-section and its prefixes from --ren, the shortest git reads as it alone
const renames = (v: string): boolean => v.length >= 5 && "--rename-section".startsWith(v)
const HOOKS_PATH_WHY =
  "every worktree shares the repository's git config, so a saved core.hooksPath stops every worktree's git hooks, pre-commit and pre-push included, with no word. A factory script that needs it sets it for one call alone (git -c core.hooksPath=<path> <command>); to remove a saved one: git config --unset-all core.hooksPath, then tell Ops."

// Why a git config call is refused: it holds a brace sequence the hook cannot expand; it renames a section to core, which moves a hooksPath the section holds into core, or renames one beside a word it cannot read, which may be an option that shifts the names; on a line naming core.hooksPath, it holds another word it cannot read, which may be an option taking a read's name as its value; or it saves core.hooksPath (the set subcommand, or the key with a value after it, a lone - included, which --add and --replace-all take too), in any scope, with no read or unset
function hooksPathSave(rest: Word[], line: string): string | undefined {
  const words: Word[] = []
  let options = true
  let read = false
  let rename: string | undefined
  for (let k = 0; k < rest.length; k++) {
    const v = rest[k].value
    if (options && v === "--") options = false
    else if (options && v.startsWith("-") && v !== "-" && !marked(v)) {
      if (renames(v)) rename = v
      else if (CONFIG_READS.has(v)) read = true
      else if (takesValue(v)) k++
    } else words.push(rest[k])
  }
  const brace = rest.find((w) => w.unknown === BRACE)
  if (brace)
    return `no-ours-merge hook refuses this git config call: it cannot read ${visible(brace.source ?? brace.value)}, a brace sequence it does not expand, so it may save core.hooksPath; write the words out. Saved, ${HOOKS_PATH_WHY}`
  const unread = rest.find((w) => w.unknown !== undefined || marked(w.value))
  if (words[0]?.value === "rename-section") rename = words.shift()?.value
  if (rename) {
    const to = words.find((w) => w.value.toLowerCase() === "core") ?? words.at(-1)
    if (!unread && to && to.value.toLowerCase() !== "core") return
    return `no-ours-merge hook refuses git config ${rename} ${visible(unread?.source ?? unread?.value ?? to?.value ?? "")}: it may rename a section to core, which moves each key the section holds into core, a hooksPath among them, and ${HOOKS_PATH_WHY}`
  }
  if (unread && (/hookspath/i.test(BARE(line)) || rest.some((w) => /hookspath/i.test(w.value))))
    return `no-ours-merge hook refuses this git config call: it cannot read ${visible(unread.source ?? unread.value)} on a line that names core.hooksPath, so it may save core.hooksPath; write the words out. Saved, ${HOOKS_PATH_WHY}`
  if (read || CONFIG_READS.has(words[0]?.value ?? "")) return
  const set = words[0]?.value === "set"
  const names = set ? words.slice(1) : words
  const at = names.findIndex((w) => HOOKS_PATH.test(w.value))
  if (at !== -1 && (set || at < names.length - 1))
    return `no-ours-merge hook refuses git config ${visible(names[at].source ?? names[at].value)}: it saves core.hooksPath in a git config file, and ${HOOKS_PATH_WHY}`
}

const AGAIN =
  "Run it again without --no-verify (or a commit's -n), so git runs the hooks of the commit it makes. A reviewer's local merge of canary drops --no-verify too: git -C <clone> merge --no-edit origin/canary runs the clone's own hooks."

// The variables of the repo's hook manager that, in a git call's environment, can skip the hooks of the commit or push it makes, whatever their value
const SWITCHES = ["LEFTHOOK", "LEFTHOOK_BIN", "LEFTHOOK_CONFIG", "LEFTHOOK_EXCLUDE"]
// The subcommands whose hooks a switch can skip
const HOOKED = new Set(["commit", "merge", "pull", "push"])
const WITHOUT = "Run the same git call without the variable, so git runs its hooks."
// The switch a line holds when only a mode that exports every variable it sets may set one
const MODE = "a mode that exports every variable the line sets"
// The fix for a call run with a switch, naming the mode when the mode alone may set it
const without = (skip?: string) =>
  skip === MODE
    ? "Run the same git call without the variable, and without turning that mode on, so git runs its hooks."
    : WITHOUT

// What the hooks-off exception reads beside the call: the command visited, whether its program is git itself, the line's one command (none when it holds more), the line, the call's own assignments (GIT_DIR=x git commit -n), the clock, the Inbox reader and its budget, and the setters seen earlier on the line.
type Context = {
  budget: number
  cmd?: Command
  git?: boolean
  line: string
  local?: Map<string, Text>
  now: Date
  only?: Command
  read: ReadDecision
  seen: Seen
}

const PLAIN =
  "it is not a plain git commit, and the hook reads the branch and origin before the line runs, so anything else on it could move either first; run it as a plain git commit"

// Whether the words are git itself, typed first, with -C <folder> as its one global option before the subcommand, so no runner, assignment or git option on the line can run code or move what git loads.
const plainGit = (words: Word[]): boolean => {
  if (words[0]?.value !== "git") return false
  const sub = gitCommand(words.slice(1)).sub
  const options = words.slice(1, sub ? words.indexOf(sub) : words.length)
  return options.every((w, k) => k % 2 === 1 || w.value === "-C")
}

// Why a commit with its hooks off is not let through by today's exception (hooks-off.ts), else undefined: git [-C <folder>] commit is its line's one command, every word a plain literal (plainLine), with no variable set on the line, in a folder the reader proved.
async function excepted(args: Word[], env: Env, ctx: Context): Promise<string | undefined> {
  const alone = ctx.only && (ctx.cmd === ctx.only || ctx.cmd?.bareOf === ctx.only)
  if (
    !ctx.git ||
    !alone ||
    !plainGit(ctx.cmd?.words ?? []) ||
    !plainLine(ctx.line) ||
    ctx.local?.size ||
    env.vars.size
  )
    return PLAIN
  const { cwd } = gitCall(args, env, ctx.local)
  const sure =
    env.cwdSure !== undefined &&
    !env.cwdAnywhere &&
    !env.cwdUnread &&
    !env.cwdMaybe?.length &&
    !env.process.GIT_DIR &&
    !env.process.GIT_WORK_TREE
  return exceptionProblem(sure ? cwd : undefined, env.process, ctx.now, ctx.read, ctx.budget)
}

// The values of options a merge, pull or commit takes as the next word, so a value spelled --no-verify is read as git reads it
const TAKES: Record<string, Set<string>> = {
  commit: new Set([
    "--author",
    "--cleanup",
    "--date",
    "--file",
    "--fixup",
    "--message",
    "--pathspec-from-file",
    "--reedit-message",
    "--reuse-message",
    "--squash",
    "--template",
    "--trailer",
  ]),
  merge: new Set([
    "--cleanup",
    "--file",
    "--into-name",
    "--message",
    "--strategy",
    "--strategy-option",
  ]),
  pull: new Set(["--cleanup", "--file", "--strategy", "--strategy-option", "--upload-pack"]),
}
// A commit's short options that take a value, attached or as the next word
const COMMIT_SHORT = new Set(["C", "F", "c", "m", "t"])

// One walk of a merge's, pull's or commit's options as git reads them, past each option's value and up to --: the first word read there, an option's value included, that holds a brace list braceWords cannot expand, since its words may be options, and the option that turns the hooks off, as written, when it is the last word of --no-verify and --verify; a commit also takes -n, alone or in a cluster of short options, and an abbreviation of --no-verify longer than the ambiguous --no-ver; a merge's and a pull's -n is --no-stat.
function walk(sub: string, args: Word[]): { off?: string; unread?: Word } {
  let off: string | undefined
  let unread: Word | undefined
  const commit = sub === "commit"
  const value = (k: number) => {
    if (args[k]?.unknown === BRACE) unread ??= args[k]
    return k
  }
  for (let k = 0; k < args.length; k++) {
    const v = args[k].value
    if (v === "--") break
    if (args[k].unknown === BRACE) unread ??= args[k]
    else if (v.startsWith("--")) {
      if (v === "--verify") off = undefined
      else if (v === "--no-verify" || (commit && v.length > 8 && "--no-verify".startsWith(v)))
        off = v
      else if (TAKES[sub]?.has(v)) k = value(k + 1)
      continue
    }
    if (!v.startsWith("-") || v === "-") continue
    for (let c = 1; c < v.length; c++) {
      const letter = v[c]
      if (commit && letter === "n") off = "-n"
      else if (ATTACHED.has(letter)) break
      else if ((commit ? COMMIT_SHORT : SHORT_TAKES).has(letter)) {
        if (c === v.length - 1) k = value(k + 1)
        break
      }
    }
  }
  return { off, unread }
}

// A long option git reads as --strategy or --strategy-option: either name whole, or an abbreviation of --strategy-option longer than --strategy (a shorter one is ambiguous, which git refuses).
const strategyLong = (name: string): boolean =>
  name === "strategy" || (name.length > "strategy".length && "strategy-option".startsWith(name))

// Every -s, -X, --strategy and --strategy-option value a merge or pull names, with the option as written.
function strategies(args: Word[]): { flag: string; value?: Word }[] {
  const found: { flag: string; value?: Word }[] = []
  for (let k = 0; k < args.length; k++) {
    const v = args[k].value
    if (v === "--") break
    if (v.startsWith("--")) {
      const eq = v.indexOf("=")
      const name = v.slice(2, eq === -1 ? undefined : eq)
      if (!strategyLong(name)) continue
      if (eq !== -1)
        found.push({ flag: `--${name}`, value: { ...args[k], value: v.slice(eq + 1) } })
      else found.push({ flag: v, value: args[++k] })
      continue
    }
    if (!v.startsWith("-") || v === "-") continue
    for (let c = 1; c < v.length; c++) {
      const letter = v[c]
      if (ATTACHED.has(letter)) break
      if (!SHORT_TAKES.has(letter)) continue
      const attached = v.slice(c + 1)
      const value = attached ? { ...args[k], value: attached } : args[++k]
      if (letter === "s" || letter === "X") found.push({ flag: `-${letter}`, value })
      break
    }
  }
  return found
}

const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`

// A non-! alias's words as git's split_cmdline makes them: split at whitespace, single and double quotes grouping, a backslash outside single quotes taking the next character as written; undefined on an unclosed quote, which git refuses
function aliasWords(text: string): string[] | undefined {
  const words: string[] = []
  let word: string | undefined
  let quoted = ""
  for (let k = 0; k < text.length; k++) {
    const c = text[k]
    if (!quoted && /\s/.test(c)) {
      if (word !== undefined) words.push(word)
      word = undefined
    } else if (!quoted && (c === "'" || c === '"')) {
      quoted = c
      word ??= ""
    } else if (c === quoted) quoted = ""
    else if (c === "\\" && quoted !== "'") word = (word ?? "") + (text[++k] ?? "")
    else word = (word ?? "") + c
  }
  if (quoted) return
  if (word !== undefined) words.push(word)
  return words
}

// Whether a -c or --config-env value may define an alias: its key (the part before the first =) reads alias.<name> in any case, or, when the program is surely git, holds a part the hook cannot read
const aliasKey = (value: string, git: boolean): boolean => {
  const key = value.split("=")[0]
  return /^alias\./i.test(key) || (git && (marked(key) || key.includes("{")))
}

// The word on git's own line, before its subcommand, that defines an alias by aliasKey
function aliasDefined(args: Word[], git = true): Word | undefined {
  for (let k = 0; k < args.length && args[k].value.startsWith("-"); k++) {
    const v = args[k].value
    if (v.startsWith("--config-env=")) {
      if (aliasKey(v.slice("--config-env=".length), git)) return args[k]
    } else if (GIT_TAKES.has(v)) {
      const value = args[++k]
      if (!value || (v !== "-c" && v !== "--config-env")) continue
      if (aliasKey(value.value, git)) return value
    }
  }
}

// How a git call is read: cluster, a short option holding n beside an unread subcommand; git, the program is surely git; skip, the switch it runs with
type GitFlags = { cluster?: boolean; git?: boolean; skip?: string }

// A factory session's git call that defines an alias on its own line is refused, whatever it runs, once the reading below finds nothing more precise; git (the program is surely git) counts an unread -c value, and cluster a short option holding n beside an unread subcommand, both of which a git nested in another program's words (grep git -c "$f") leaves out
async function judgeGit(
  args: Word[],
  env: Env,
  depth: number,
  ctx: Context,
  { cluster = true, git = true, skip }: GitFlags = {},
): Promise<string | undefined> {
  const found = await readGit(args, env, depth, ctx, { cluster, skip })
  if (found) return found
  const alias = aliasDefined(args, git)
  if (alias)
    return `no-ours-merge hook refuses this git call: it defines a git alias on its own line (${visible(alias.source ?? alias.value)}), which can run a merge, pull or commit with its hooks off or with ours under a name the hook may not read. Run the git command directly, its words written out in place of the alias.`
}

async function readGit(
  args: Word[],
  env: Env,
  depth: number,
  ctx: Context,
  { cluster = true, skip }: GitFlags,
): Promise<string | undefined> {
  const { aliases, rest, sub } = gitCommand(args)
  if (!sub) return
  if (marked(sub.value)) {
    if (skip)
      return `no-ours-merge hook refuses this git call: it cannot read which git command runs (${visible(sub.value)}) with ${skip} in its environment, which can skip a commit's or a push's hooks. ${without(skip)}`
    if (rest.some((a) => a.value === "ours"))
      return `no-ours-merge hook refuses this git call: it cannot read which git command runs (${visible(sub.value)}) beside ours. ${INSTEAD}`
    const off = rest.find(
      (a) => a.value.startsWith("--no-veri") || (cluster && /^-[^-]*n/.test(a.value)),
    )
    if (off)
      return `no-ours-merge hook refuses this git call: it cannot read which git command runs (${visible(sub.value)}) beside ${visible(off.value)}, which may turn a commit's hooks off. ${AGAIN}`
    if (rest.some((a) => HOOKS_PATH.test(a.value)))
      return `no-ours-merge hook refuses this git call: it cannot read which git command runs (${visible(sub.value)}) beside core.hooksPath, which may save it in a git config file. Saved, ${HOOKS_PATH_WHY}`
    const alias = rest.find((a) => /^(?:--config-env=)?alias\./i.test(a.value))
    if (alias)
      return `no-ours-merge hook refuses this git call: it cannot read which git command runs (${visible(sub.value)}) beside ${visible(alias.value)}, which may define a git alias. Run the git command directly, its words written out in place of the alias.`
    return
  }
  // git runs an alias for any name but its own commands, which the hook applies to the three it judges, commit, merge and pull; the last -c for a name wins, its key read in any case
  const key = `alias.${sub.value.toLowerCase()}`
  const found = aliases.findLast(
    (a) => a.includes("=") && a.slice(0, a.indexOf("=")).toLowerCase() === key,
  )
  const text = found?.slice(found.indexOf("=") + 1)
  if (text !== undefined && !VERIFIED.has(sub.value)) {
    if (depth >= ALIAS_DEPTH)
      return `no-ours-merge hook refuses git ${sub.value}: it is an alias chain deeper than the ${ALIAS_DEPTH} aliases the hook follows, so it cannot read what runs. Call the git command the chain ends in. ${AGAIN}`
    // a ! alias is a shell line git runs with the typed words after it; any other is git with its own options, the alias's words and the typed words
    if (text.startsWith("!")) {
      const line = `${text.slice(1)} ${rest.map((w) => quote(w.value)).join(" ")}`
      return run(lex(line, env.known), env, visitor(depth + 1, ctx), true)
    }
    const words = aliasWords(text)
    if (!words) return
    const own = words.map((value) => ({
      ...sub,
      raw: undefined,
      source: value,
      unknown: undefined,
      value,
    }))
    return judgeGit([...args.slice(0, args.indexOf(sub)), ...own, ...rest], env, depth + 1, ctx, {
      skip,
    })
  }
  if (sub.value === "config") return hooksPathSave(rest, ctx.line)
  const switched = `no-ours-merge hook refuses git ${sub.value} with ${skip} in its environment, which can skip its hooks. ${without(skip)}`
  if (!VERIFIED.has(sub.value)) return skip && HOOKED.has(sub.value) ? switched : undefined
  // a -h or --help lets no refused call through, since the walk may read a word as help that git takes as an option's value
  const { off, unread } = walk(sub.value, rest)
  if (unread)
    return `no-ours-merge hook refuses git ${sub.value} with a brace list it cannot expand (${visible(unread.source ?? unread.value)}), which may spell --no-verify${SUBS.has(sub.value) ? " or ours" : ""}: write the words out. ${SUBS.has(sub.value) ? `${INSTEAD} ` : ""}${AGAIN}`
  if (off && sub.value === "commit" && depth === 0) {
    const problem = await excepted(args, env, ctx)
    if (problem === undefined) return
    return `no-ours-merge hook refuses git commit ${off}, which turns its hooks off, and no exception of the owner's passes it here: ${problem}. ${AGAIN}${skip ? ` It also runs with ${skip} in its environment. ${without(skip)}` : ""} ${EXCEPTION(exceptionPath(env.process, ctx.now))}`
  }
  // a commit with its hooks off keeps the exception's reason above; a switch is refused on every other hooked call
  if (skip) return switched
  if (off)
    return `no-ours-merge hook refuses git ${sub.value} ${off}, which turns its hooks off. ${AGAIN}`
  if (!SUBS.has(sub.value)) return
  for (const { flag, value } of strategies(rest)) {
    if (value && (marked(value.value) || value.unknown === BRACE))
      return `no-ours-merge hook refuses git ${sub.value} ${flag} with a value it cannot read (${visible(value.source ?? value.value)}). ${INSTEAD}`
    if (value?.value === "ours")
      return `no-ours-merge hook refuses git ${sub.value} ${flag} ours. ${INSTEAD}`
  }
}

// The subcommand the hook judges after a git it cannot read: commit, merge, pull or config
const verified = (args: Word[]) => {
  const sub = gitCommand(args).sub?.value ?? ""
  return VERIFIED.has(sub) || sub === "config"
}

// A nested git's subcommand the hook judges: commit, merge, pull, push, config, or one it cannot read
const judged = (args: Word[]) => {
  const sub = gitCommand(args).sub?.value
  return sub !== undefined && (HOOKED.has(sub) || sub === "config" || marked(sub))
}

// The switch a command's own assignments or the line's earlier ones set (SWITCHES)
const switchIn = (vars: Map<string, Text>): string | undefined =>
  SWITCHES.find((key) => vars.has(key))

// What the line's setters ran earlier, kept for every git call after it: a switch they named, its value set by any form (`export LEFTHOOK; ((LEFTHOOK=0))`), and a word whose variable name the hook cannot read
type Seen = { named?: string; unread?: Word }

// Each word as the shell's brace expansion makes it; a list past braceWords' cap or holding a sequence keeps its BRACE mark, as a word the hook cannot read
const expanded = (args: Word[]): Word[] =>
  args.flatMap((w) => {
    if (w.unknown !== BRACE) return [w]
    const words = braceWords(w.value)
    if (!words || words.some((v) => SEQUENCE.test(v))) return [w]
    return words.map((value) => ({ ...w, unknown: undefined, value }))
  })

// git itself, a name the hook cannot read with a merge, pull or commit after it, or git behind a wrapper the reader does not know (run-slot.sh <who> -- git merge ...); depth counts the aliases followed to reach it, and skip names a hook manager switch the call runs with.
const visitor =
  (depth: number, base: Context): Visit =>
  async (cmd, { args: typed, first, local, name }, env) => {
    if (cmd.bareOf || !name) return
    if (EXPORTS.has(name)) {
      base.seen.named ??= SWITCHES.find((key) => typed.some((a) => a.value.split("=")[0] === key))
      base.seen.unread ??= typed.find(
        (a) => !a.value.startsWith("-") && marked(a.value.split("=")[0]),
      )
      return
    }
    const args = expanded(typed)
    const ctx = { ...base, cmd, local }
    const unread = (word?: Word) =>
      word && `a variable whose name it cannot read (${visible(word.source ?? word.value)})`
    const skip =
      switchIn(local) ?? switchIn(env.vars) ?? base.seen.named ?? unread(base.seen.unread)
    if (name === "git") return judgeGit(args, env, depth, { ...ctx, git: true }, { skip })
    if (
      first &&
      (first.unknown || marked(first.value)) &&
      (verified(args) || aliasDefined(args, false))
    )
      return judgeGit(args, env, depth, ctx, { git: false, skip })
    if (PRINTERS.has(name)) return
    const nested = args.findIndex(
      (a, j) =>
        program(a.value) === "git" &&
        (judged(args.slice(j + 1)) || aliasDefined(args.slice(j + 1), false)),
    )
    // a switch on any other command, or held where it runs, reaches a hooked git call the command may run (a function the line defines, a child shell running one), so it is refused on a line that names a hooked verb, in any word
    const own = switchIn(local) ?? switchIn(env.vars) ?? unread(base.seen.unread)
    if (nested === -1)
      return own && HOOKED_LINE.test(BARE(base.line))
        ? `no-ours-merge hook refuses ${visible(name)} with ${own} in its environment on a line that runs a git commit, merge, pull or push, which it may run with its hooks skipped. ${WITHOUT}`
        : undefined
    // a wrapper's words before the git it runs: an env assignment of a switch, or a word it cannot read where env may take it as an assignment (the program word itself, or a word after an env)
    const before = args.slice(0, nested)
    const assigned = SWITCHES.find((key) => before.some((a) => a.value.startsWith(`${key}=`)))
    const hidden =
      first && marked(first.value)
        ? first
        : before.find(
            (a, j) => marked(a.value) && before.slice(0, j).some((w) => program(w.value) === "env"),
          )
    return judgeGit(args.slice(nested + 1), env, depth, ctx, {
      cluster: false,
      git: false,
      skip: skip ?? assigned ?? unread(hidden),
    })
  }

const BARE = (command: string) => command.replace(/[\\'"]/g, "")
// A line that names a hooked verb, which a word the hook cannot read may run as git
const HOOKED_LINE = new RegExp(`\\b(?:${[...HOOKED].join("|")})\\b`)
// A line that names git and a hooked verb, which a script the hook cannot read may run under a mode that exports every variable
const GIT_LINE = new RegExp(`\\bgit\\b[\\s\\S]*${HOOKED_LINE.source}`)
// The names that take the mode's letter as an option: set and every shell the reader follows
const SHELL_WORDS = ["set", ...SHELLS].join("|")
// The option words after such a name, up to a shell's -c cluster or set's positionals (--), each word inside its own command
const OPTIONS = String.raw`(?:\s+(?!-[^\s-]*c|--(?:\s|$))[^\s;&|()]+)*?`
// A shell's -c cluster and the option words after it, since a shell reads options up to its script, the first word that is not one
const AFTER_C = String.raw`(?:\s+-[^\s-]*c[^\s;&|()]*(?:\s+[-+][^\s;&|()]*)*?)?`
// An option's name as zsh reads it: without case, underscores or hyphens
const optionName = (word: string): string => word.toLowerCase().replace(/[_-]/g, "")
// Whether setting a name turns the mode on, or unsetting it when inverted, since a leading no turns an option off
const turnsOn = (name: string, inverted: boolean): boolean =>
  optionName(name) === (inverted ? "noallexport" : "allexport")
// Whether a word holds the mode's name standing apart from a name's characters, which a branch, folder or message does not
const holdsName = (word: string): boolean => /(?<![\w./]|[\w./]-)allexport(?![\w./-])/i.test(word)
// Whether a word read as an option's name holds the mode's name with other characters attached, a quote, an expansion or a redirection, that the reading does not unwrap
const attached = (word: string): boolean => !/^[\w-]+$/.test(word) && holdsName(word)
// Whether a word names the mode where a shell reads an option's name: after setopt or unsetopt, after a -o or +o option word, as a long option, or in SHELLOPTS, and any other word holding the name by itself counts too, since a setter this reading does not know may be the one; inside a branch, folder or message it is a name
const namesMode = (bare: string): boolean => {
  let verb: string | undefined
  let sign: string | undefined
  for (const word of bare.match(/[^\s;&|()]+|[;&|()]/g) ?? []) {
    if (/^[;&|()]$/.test(word)) verb = sign = undefined
    else if (sign) {
      if (turnsOn(word, sign === "+") || attached(word)) return true
      sign = undefined
    } else if (verb) {
      if (turnsOn(word, verb === "unsetopt") || attached(word)) return true
    } else if (word === "setopt" || word === "unsetopt") verb = word
    else if (/^[-+][A-Za-z]*o$/.test(word)) sign = word[0]
    else if (word.startsWith("--") && turnsOn(word.slice(2), false)) return true
    else if (
      /^SHELLOPTS=/i.test(word) &&
      word
        .slice(10)
        .split(/[:,]/)
        .some((name) => turnsOn(name, false))
    )
      return true
    else if (holdsName(word)) return true
  }
  return false
}
// A line that may turn on a mode exporting every variable it sets, in any spelling: the mode's name read by namesMode, a short option word holding a among set's or a shell's options, an option word there holding a part the hook cannot read, or such a part as the first word
const ALLEXPORT = [
  new RegExp(`\\b(?:${SHELL_WORDS})\\b${OPTIONS}${AFTER_C}\\s+-[^\\s-]*a`),
  new RegExp(`\\b(?:setopt|${SHELL_WORDS})\\b${OPTIONS}${AFTER_C}\\s+[-+]\\S*[$\`]`),
  new RegExp(`\\b(?:setopt|${SHELL_WORDS})\\s+[$\`]`),
]
// Under such a mode any builtin may set a switch, its name built from parts too, so every hooked git call on the line counts as run with one: the switch the line names, else the mode itself
const exported = (bare: string): string | undefined =>
  namesMode(bare) || ALLEXPORT.some((mode) => mode.test(bare))
    ? (SWITCHES.find((key) => new RegExp(`(?<!\\w)${key}(?!\\w)`).test(bare)) ?? MODE)
    : undefined

// The cheap first look: ours, veri (--no-verify and its abbreviations), a short option holding n, a brace list or sequence, alias, hookspath, a section rename, a -c or --config-env named anywhere, a hook manager switch, quotes gone so o'u'rs still counts; $'...' can spell any word, so it always counts, and so does a $ or backtick anywhere on a line that names a hooked verb, since it can set a switch.
const candidate = (command: string): boolean =>
  command.includes("$'") ||
  /ours|veri|alias|config-env|hookspath|--ren|rename-section|lefthook|(?:^|\s)-c\s|(?:^|[\s{,])-[^\s-]*n|\{[^}]*(?:,|\.\.)/i.test(
    BARE(command),
  ) ||
  (/[$`]/.test(command) && HOOKED_LINE.test(command))

// A call that reads as a merge or pull with ours, a merge, pull or commit with its hooks off, a hooked verb beside a hook manager switch, a git call that defines an alias, or a git config call naming core.hooksPath, which the hook refuses when it cannot read it
const mergeCall = (command: string): boolean => {
  const bare = BARE(command)
  if (!/\bgit\b/i.test(bare)) return false
  if (/alias\./i.test(bare)) return true
  if (/\bconfig\b/.test(bare) && /hookspath|--ren|rename-section/i.test(bare)) return true
  if (/\b(?:merge|pull)\b/.test(bare) && /ours/.test(bare)) return true
  if (/\b(?:commit|merge|pull)\b/.test(bare) && /--no-veri/.test(bare)) return true
  if (HOOKED_LINE.test(bare) && /lefthook/i.test(bare)) return true
  return /\bcommit\b/.test(bare) && /(?:^|[\s{,])-[^\s-]*n/.test(bare)
}

// The programs a pipe may feed or a heredoc may reach with text they only read, search or copy
const READERS = new Set([
  "cat",
  "cut",
  "egrep",
  "fgrep",
  "grep",
  "head",
  "jq",
  "less",
  "rg",
  "sort",
  "tail",
  "tee",
  "tr",
  "uniq",
  "wc",
])
// The programs that only search or show the files they name, so their words are patterns and names
const SEARCHERS = new Set(["cat", "cut", "egrep", "fgrep", "grep", "head", "rg", "tail", "wc"])
// The programs whose quoted heredoc is text they copy
const COPIERS = new Set(["cat", "tee"])
// The programs that run nothing and start none, so a call of them alone leaves every text they carry unread
const INERT = new Set(["cd", "ls", "pwd", "sort", "tr", "true", "uniq", ":"])

// The words the shell runs, leaving out the text a printer prints, a searcher matches and a quoted heredoc a copier copies; the whole call when a command on it is a shell or loads text, or when a pipe feeds a program that may run what it reads
const ranText = (command: string, commands: Command[]): string => {
  const parsed = commands.map((cmd) => ({ cmd, ...parse(cmd) }))
  const reading = (name: string, args: Word[]) =>
    (name === "bun" && args[0]?.value === "install") ||
    PRINTERS.has(name) ||
    SEARCHERS.has(name) ||
    COPIERS.has(name) ||
    READERS.has(name) ||
    INERT.has(name)
  const keeps =
    parsed.some(({ name }) => name === "git") && parsed.some(({ cmd }) => writesFile(cmd))
  const plain = parsed.every(
    ({ also, args, capped, cmd, name }) =>
      (reading(name, args) || name === "git") &&
      !cmd.held &&
      !cmd.kept &&
      !SHELLS.has(name) &&
      !RUNS_TEXT.has(name) &&
      !cmd.runsStdin &&
      !cmd.feedsShell &&
      also.length === 0 &&
      !capped &&
      (!cmd.stdin || READERS.has(name)),
  )
  if (!plain || keeps) return command
  return parsed
    .map(({ cmd, name }) =>
      [
        ...(PRINTERS.has(name) || SEARCHERS.has(name)
          ? []
          : cmd.words.map((w) => w.source ?? w.value)),
        ...cmd.redirects.map((r) => (r.quoted && COPIERS.has(name) ? "" : (r.body?.value ?? ""))),
      ].join(" "),
    )
    .join(" ; ")
}

async function inspect(
  raw: string,
  environment: Record<string, string | undefined>,
  now: Date,
  read: ReadDecision,
  budget: number,
) {
  let payload: unknown
  try {
    payload = JSON.parse(raw)
  } catch {
    payload = undefined
  }
  if (typeof payload !== "object" || payload === null)
    return mergeCall(raw)
      ? "no-ours-merge hook could not parse its input, which reads as a merge with ours, a git call with its hooks off, one that defines an alias or one that saves core.hooksPath, so it refuses the call."
      : undefined
  const { cwd, tool_input: toolInput, tool_name: tool } = payload as Record<string, unknown>
  if (tool !== "Bash") return
  const command = (toolInput as { command?: unknown } | null)?.command
  if (typeof command !== "string" || !candidate(command)) return
  const directory = typeof cwd === "string" ? cwd : undefined
  const env: Env = {
    cwd: directory,
    cwdSure: directory,
    files: new Map(),
    known: knownVariables(command, environment, directory),
    process: environment,
    vars: new Map(),
  }
  const lexed = lex(command, env.known)
  const only = lexed.commands.length === 1 ? lexed.commands[0] : undefined
  const ran = ranText(command, lexed.commands)
  const seen: Seen = { named: exported(BARE(ran)) }
  const verdict = await run(
    lexed,
    env,
    visitor(0, { budget, line: command, now, only, read, seen }),
    true,
  )
  if (verdict || !seen.named || !GIT_LINE.test(BARE(ran))) return verdict
  return `no-ours-merge hook refuses this call: the line sets ${seen.named} and names a git commit, merge, pull or push it may run with that variable in its environment through a command it cannot read. ${without(seen.named)}`
}

// Fails closed only on a call that reads as a merge with ours, a git call with its hooks off, one that defines an alias or a git config call naming core.hooksPath: an error on any other call lets it run, so a parser bug cannot block every Bash command.
export async function check(
  raw: string,
  environment: Record<string, string | undefined> = process.env,
  now: Date = new Date(),
  read: ReadDecision = liveDecision(environment),
  budget: number = BUDGET_MS,
): Promise<string | undefined> {
  try {
    return await inspect(raw, environment, now, read, budget)
  } catch (error) {
    let command = raw
    try {
      const parsed = JSON.parse(raw) as { tool_input?: { command?: unknown } }
      if (typeof parsed.tool_input?.command === "string") command = parsed.tool_input.command
    } catch {}
    if (!mergeCall(command)) return
    return `no-ours-merge hook could not read this call (${error}), which reads as a merge with ours, a git call with its hooks off, one that defines an alias or one that saves core.hooksPath, so it refuses it. Split it into plain commands and run them again.`
  }
}

if (import.meta.main) {
  const raw = await input("no-ours-merge", "guard")
  const reason = (await fromFactory(raw)) ? await check(raw) : undefined
  if (reason) {
    console.error(reason)
    process.exit(2)
  }
}
