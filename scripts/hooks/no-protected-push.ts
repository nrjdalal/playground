// A check for the factory's sessions, run on Bash by guards.ts and on the GitHub tools by no-playground-leak's process, so it has no main block of its own: refuses a gh api write to the factory's repository that API_WRITES does not list, a GraphQL mutation that MUTATIONS does not list (on any repository), and a git push, a hand-run gh pr merge (the Builder's one form aside) or a GitHub tool write that writes main or canary of the factory's repository (factory.repo, else the main checkout's origin), since canary takes a pull request only through pr:merge or merge-on-ready and main moves only through the ship step's ship:merge, both of which merge through GitHub and run no git push of their own. It also refuses a ready mark outside pr:ready on any repository (gh pr ready but its --undo, the markPullRequestReadyForReview mutation, the GitHub tool's update_pull_request with draft false), since pr:ready marks a PR only once its threads are resolved. It refuses a gh api write to contents/<path> of any repository but the factory's too, since GitHub writes that commit under the token account's email and signs it with no key of the owner's. A push it cannot read (a ref, a remote or a folder built at run time, an option it does not know, a branch an earlier command in the call may switch) is refused when it may land there; any other push passes.
import "../../packages/env/src/aliases"
import { dispatcherOf } from "../../packages/config/src/kinds"
import { dataDir } from "../../packages/env/src/data-dir"
import { git as startGit } from "../../packages/safe-delete/src/git"
import { factoryRepo } from "../../packages/scripts/src/playground/setting"
import { liveNames, queueLine, rosterAgents } from "../../packages/scripts/src/stuck-alert"
import { readPolicyOrDefaults } from "../../packages/settings/src/rendered"
import { implicitRepos, remoteRepo, type Repo, repoOf } from "./github"
import { REF_MOVE } from "./no-prepare-write"
import { gitCommand } from "./no-stash"
import { builderLead, namesRole } from "./role"
import {
  type ApiRequest,
  type Command,
  CURL_TAKES,
  curlUrls,
  type Env,
  ghApi,
  ghCommand,
  GIT_TAKES,
  knownVariables,
  lex,
  marked,
  MAX_SLOTS_DEEP,
  parse,
  type Parsed,
  parseFlags,
  pathOf,
  places,
  PRINTERS,
  program,
  READ,
  run,
  slotWords,
  type Text,
  UNKNOWN,
  unreadable,
  type Visit,
  type Word,
  xargsTexts,
} from "./shell"

type Environment = Record<string, string | undefined>

const PROTECTED = new Set(["canary", "main"])
const PUSH_TAKES = new Set([
  "--exec",
  "-o",
  "--push-option",
  "--receive-pack",
  "--recurse-submodules",
  "--repo",
])
// The options a push may carry that change no ref it writes; --tags and --delete are read on their own, and any other (--all, --mirror, --prune, an abbreviation) leaves what it writes unread.
const PLAIN = new Set([
  "--atomic",
  "--dry-run",
  "--exec",
  "--follow-tags",
  "--force",
  "--force-if-includes",
  "--force-with-lease",
  "--ipv4",
  "--ipv6",
  "--no-atomic",
  "--no-follow-tags",
  "--no-force-if-includes",
  "--no-force-with-lease",
  "--no-progress",
  "--no-signed",
  "--no-thin",
  "--no-verify",
  "--porcelain",
  "--progress",
  "--push-option",
  "--quiet",
  "--receive-pack",
  "--recurse-submodules",
  "--repo",
  "--set-upstream",
  "--signed",
  "--thin",
  "--verbose",
  "--verify",
  "-4",
  "-6",
  "-f",
  "-n",
  "-o",
  "-q",
  "-u",
  "-v",
])
// Commands an earlier part of the call may run that never switch the branch a push names by HEAD.
const KEEPS_HEAD = new Set(["cat", "date", "echo", "printf", "pwd", "true"])
const GIT_KEEPS_HEAD = new Set([
  "add",
  "commit",
  "diff",
  "fetch",
  "log",
  "ls-remote",
  "push",
  "rev-parse",
  "show",
  "status",
])

const ROUTE =
  "canary takes a pull request only through bun run pr:merge <n> or merge-on-ready, and main moves only through the release skill's ship:merge."
const FIX =
  "Push your work branch as a call of its own, a bare git push from it or git push origin HEAD:<branch>, then land it through its pull request."

const GUARD_FIX =
  "main's and canary's names, their protection and the repository's rulesets are the owner's to change: send the change up the chain for an Inbox decision."

const git = (dir: string, args: string[]): string | undefined => {
  const out = startGit(["-C", dir, ...args], {
    env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" },
    stderr: "ignore",
  })
  return out.exitCode === 0 ? out.stdout : undefined
}
const lines = (text: string | undefined) => (text ?? "").split("\n").filter(Boolean)

let builtins: Set<string> | undefined
const builtin = (sub: string): boolean =>
  (builtins ??= new Set(
    lines(startGit(["--list-cmds=builtins"], { stderr: "ignore" }).stdout),
  )).has(sub)

// A branch a refspec's destination names, lowercase: a name under refs/heads/ or bare, undefined for any other ref.
function branchOf(name: string): string | undefined {
  const bare = name.replace(/^(?:refs\/)?heads\//, "")
  return bare.startsWith("refs/") ? undefined : bare.toLowerCase()
}

// The branch checked out in a folder, read as gh reads it for {branch}; undefined when none is.
const checkedOut = (dir: string): string | undefined =>
  lines(git(dir, ["symbolic-ref", "--short", "-q", "HEAD"]))[0]

type Writes = { names: string[]; unread?: string }

// The branches a push writes, or why it cannot read them; dir is the folder git runs in, undefined when the hook cannot place it.
function writes(rest: Word[], dir: string | undefined, settled: boolean): Writes {
  const { flags, positionals } = parseFlags(rest, PUSH_TAKES)
  const odd = flags.find(
    (f) => !PLAIN.has(f.name) && !["--tags", "--delete", "-d"].includes(f.name),
  )
  if (odd)
    return {
      names: [],
      unread: `it carries ${odd.name}, which may push more branches than it names`,
    }
  const [, ...specs] = positionals
  // The checked-out branch, read before the call runs.
  const head = (): Writes & { branch?: string } => {
    if (!dir || !settled)
      return {
        names: [],
        unread: "it pushes the checked-out branch, which this call may switch before the push runs",
      }
    const branch = checkedOut(dir)
    return { branch, names: branch ? [branch.toLowerCase()] : [] }
  }
  if (specs.length === 0) {
    if (flags.some((f) => f.name === "--tags")) return { names: [] }
    const base = head()
    if (base.unread || !dir) return base
    const config = lines(git(dir, ["config", "--list"]))
    if (config.some((l) => /^remote\..*\.push=/.test(l)))
      return {
        names: [],
        unread: "a push refspec in the checkout's config picks the branches it writes",
      }
    if (config.findLast((l) => l.startsWith("push.default=")) === "push.default=matching")
      return {
        names: [],
        unread: "push.default is matching, which pushes every branch the remote holds",
      }
    // push.default upstream writes the branch it tracks, whatever its name.
    const upstream =
      base.branch && config.findLast((l) => l.startsWith(`branch.${base.branch}.merge=`))
    const tracked = upstream ? branchOf(upstream.slice(upstream.indexOf("=") + 1)) : undefined
    return { names: tracked ? [...base.names, tracked] : base.names }
  }
  const names: string[] = []
  for (const spec of specs) {
    if (unreadable(spec)) return { names: [], unread: "it names a ref built at run time" }
    const text = spec.value.replace(/^\+/, "")
    if (/[*?[\\\s]/.test(text) || text === ":" || text === "")
      return { names: [], unread: `its refspec ${spec.value} may match many branches` }
    const parts = text.split(":")
    if (parts.length > 2) return { names: [], unread: `its refspec ${spec.value} does not read` }
    const destination = parts.length === 2 ? parts[1] : parts[0]
    if (/^(?:@|head)$/i.test(destination)) {
      if (parts.length === 2)
        return { names: [], unread: `its refspec ${spec.value} writes the remote's HEAD` }
      const current = head()
      if (current.unread) return current
      names.push(...current.names)
      continue
    }
    const branch = branchOf(destination)
    if (branch !== undefined) names.push(branch)
  }
  return { names }
}

// Where a push lands: the factory's repository, another, or a place the hook cannot read (then why).
function lands(
  remote: Word | undefined,
  dir: string | undefined,
  factory: string,
  carried: boolean,
): true | false | string {
  if (!factory)
    return "the factory's repository does not read (factory.repo is unset and the checkout has no GitHub origin)"
  if (carried)
    return "it carries -c, --config-env, --git-dir, --work-tree or a GIT_ variable, which can change where it pushes"
  if (remote && unreadable(remote)) return "its remote is built at run time"
  const named = (url: string) => {
    const repo = remoteRepo(url)
    return !!repo && `${repo.owner}/${repo.repo}`.toLowerCase() === factory
  }
  if (!dir)
    return remote && /[:/]/.test(remote.value) && !remote.value.startsWith(".")
      ? named(remote.value)
      : "the folder it runs in does not read"
  const listed = lines(git(dir, ["remote", "-v"])).filter((l) => l.endsWith(" (push)"))
  const configured = new Set(listed.map((l) => l.split("\t")[0]))
  // With no remote named, git may pick any remote of the checkout (pushRemote, pushDefault, the branch's remote).
  if (!remote || configured.has(remote.value))
    return listed.some(
      (l) =>
        (!remote || l.startsWith(`${remote.value}\t`)) &&
        named(l.slice(l.indexOf("\t") + 1, -" (push)".length)),
    )
  const rules = lines(git(dir, ["config", "--get-regexp", "^url\\..*\\.pushinsteadof$"]))
  if (rules.some((l) => remote.value.startsWith(l.slice(l.indexOf(" ") + 1))))
    return "a pushInsteadOf rule in the checkout's config rewrites its remote"
  return named(lines(git(dir, ["ls-remote", "--get-url", remote.value]))[0] ?? remote.value)
}

// git's own options before its subcommand: the folder -C moves it to, and whether one changes the config, the repository or the work tree it reads.
function globals(args: Word[], env: Env): { carried: boolean; dir: string | undefined } {
  let dir = env.cwd
  let carried = false
  for (let k = 0; k < args.length && args[k].value.startsWith("-"); k++) {
    const v = args[k].value
    if (v === "-C")
      dir = dir === undefined ? undefined : pathOf(args[++k] ?? { value: "" }, { ...env, cwd: dir })
    else if (
      /^(?:-c|--config-env|--git-dir|--work-tree|--namespace)(?:=|$)/.test(v) ||
      /^-c./.test(v)
    ) {
      carried = true
      if (GIT_TAKES.has(v)) k++
    } else if (GIT_TAKES.has(v)) k++
  }
  return { carried, dir }
}

// The variables that change the repository, the work tree or the config git reads.
const gitVariable = (key: string) =>
  /^GIT_(?:COMMON_DIR|CONFIG(?:_\w+)?|DIR|NAMESPACE|WORK_TREE)$/.test(key)

// Whether the session's own environment holds the closed sandbox's git env config alone (scripts/spawn.sh): a count, each key below it commit.gpgsign and each value false, and no other git variable, a set that moves no push; a near miss, or the set typed on the line, stays a variable the hook cannot read.
function signingOff(environment: Record<string, string | undefined>): boolean {
  const count = environment.GIT_CONFIG_COUNT
  if (count === undefined || !/^[1-9]\d*$/.test(count)) return false
  const expected = new Set(["GIT_CONFIG_COUNT"])
  for (let n = 0; n < Number(count); n++) {
    const key = `GIT_CONFIG_KEY_${n}`
    const value = `GIT_CONFIG_VALUE_${n}`
    if (environment[key] !== "commit.gpgsign" || environment[value] !== "false") return false
    expected.add(key).add(value)
  }
  return Object.keys(environment)
    .filter(gitVariable)
    .every((name) => expected.has(name))
}

// Whether the call sets a git variable, past the closed sandbox's signing set, which can change the repository, the work tree or the config git reads.
const carries = (parsed: Parsed, env: Env): boolean =>
  [...parsed.local.keys(), ...env.vars.keys()].some(gitVariable) ||
  (!signingOff(env.process) && Object.keys(env.process).some(gitVariable))

// Whether a subcommand other than push may push: false for one of git's own, or an alias whose text names no push; true for an alias that names one, or one the hook cannot read.
function aliasOf(sub: string, args: Word[], dir: string | undefined): boolean {
  if (builtin(sub)) return false
  const inline = gitCommand(args).aliases.findLast((a) => a.startsWith(`alias.${sub}=`))
  const body =
    inline === undefined
      ? dir && git(dir, ["config", "--get", `alias.${sub}`])
      : inline.slice(inline.indexOf("=") + 1)
  if (body === undefined) return dir === undefined
  return /push/i.test(body)
}

// One git call in one folder: the refusal, when it may write main or canary of the factory's repository.
function judge(
  args: Word[],
  parsed: Parsed,
  env: Env,
  factory: string,
  settled: boolean,
): string | undefined {
  const { sub, rest } = gitCommand(args)
  if (!sub) return
  const { carried: optioned, dir } = globals(args, env)
  const carried = optioned || carries(parsed, env)
  if (sub.value !== "push") {
    // send-pack and subtree push write the refs they name by their own rules, which the hook does not read
    const other =
      sub.value === "send-pack" || (sub.value === "subtree" && rest[0]?.value === "push")
    const alias = other || marked(sub.value) ? undefined : aliasOf(sub.value, args, dir)
    if (alias === false) return
    const where = lands(undefined, dir, factory, carried)
    if (where === false) return
    return refuse(
      other
        ? `it runs git ${sub.value}, a push the hook does not read`
        : alias
          ? `it runs git ${sub.value}, an alias that may push`
          : "it runs a git command the hook cannot read",
      where,
    )
  }
  const { positionals, flags } = parseFlags(rest, PUSH_TAKES)
  const remote = positionals[0] ?? flags.findLast((f) => f.name === "--repo")?.value
  const written: Writes = parsed.xargs
    ? { names: [], unread: "xargs adds refs it reads at run time" }
    : writes(rest, carried ? undefined : dir, settled && !carried)
  const hit = written.names.find((n) => PROTECTED.has(n))
  if (!written.unread && !hit) return
  const where = lands(remote, dir, factory, carried)
  if (where === false) return
  if (hit && where === true)
    return `no-protected-push hook refuses this git push: it writes ${hit} of ${factory}. ${ROUTE} ${FIX}`
  return refuse(written.unread ?? `it writes ${hit}`, where)
}

const refuse = (what: string, where: true | string) =>
  `no-protected-push hook refuses this git push: ${what}, ${where === true ? "in the factory's repository" : `and ${where}`}, so it may write main or canary there. ${ROUTE} ${FIX}`

const MCP_TOOL = /^mcp__(.+?)__(.+)$/
// The GitHub tools that write a file onto the branch they name, the repository's default branch (canary) when they name none.
const FILE_TOOLS = new Set(["create_or_update_file", "delete_file", "push_files"])
// The options of gh pr merge that take a value, attached or as the next word.
const MERGE_TAKES = new Set([
  "-A",
  "--author-email",
  "-b",
  "--body",
  "-F",
  "--body-file",
  "--match-head-commit",
  "-R",
  "--repo",
  "-t",
  "--subject",
])
const MERGE_FIX = "Land it with bun run pr:merge <n>, or let merge-on-ready land it."
// A ready mark hands a PR on to the owner or to merge-on-ready, so it goes through pr:ready, which reads the PR first.
const READY_FIX =
  'Mark it ready with bun run --cwd "$PLAYGROUND_REPO" pr:ready <n> -R <owner/repo>, which marks it only once every review thread is resolved.'
// The words that leave a gh pr ready call unrefused: back to draft, and its help
const READY_PASSES = new Set(["--help", "--undo", "-h"])
// Pure: a gh pr ready call that only goes back to draft or prints help: a bare pass flag before any --, and no word gh may read as one of them set false, since gh takes a bool flag's last value (--undo --undo=false marks it ready); a word the hook cannot read may be such a value.
const readyPasses = (rest: Word[]): boolean => {
  const end = rest.findIndex((w) => w.value === "--")
  const flags = end === -1 ? rest : rest.slice(0, end)
  if (flags.some((w) => unreadable(w) || /^(?:--undo|--help|-h)=/.test(w.value))) return false
  return flags.some((w) => READY_PASSES.has(w.value))
}
const BUILDER_FORM =
  "The Builder alone merges by hand, as gh pr merge <n> --squash --body-file <file> --match-head-commit <head> in a call that names no role variable and sources no file, the body passed by file since its text counts as the call's."
// The words a refusal of a call the hook cannot read gives: the form that runs, which a thread reply, a resolve or a read takes.
const UNREAD_FIX =
  "Spell the query file's path or the endpoint out literally, with no shell variable or substitution, or put the query inline in single quotes, and a read, a thread reply or a resolve runs."
const XARGS_API_FIX =
  "Spell each write's endpoint out, one gh api call per item, as gh api repos/<owner>/<repo>/issues/5/comments -f body=x; gh api repos/<owner>/<repo>/issues/6/comments -f body=x, since a loop's variable in a write's endpoint is refused too; a read runs with -I's string inside its typed endpoint, as xargs -I{} gh api repos/<owner>/<repo>/pulls/{}. Merge through bun run pr:merge <n>, and move a branch with git push."
// The flags of the Builder's one hand merge form, pr:merge's README's `gh pr merge <n> --squash --body-file <file> --match-head-commit <head>`, with -R or --repo naming its repository.
const PINNED_FLAGS = new Set([
  "--body-file",
  "--match-head-commit",
  "--repo",
  "--squash",
  "-F",
  "-R",
  "-s",
])
// The gh api writes a session may send to the factory's repository, each a method and a path under repos/<owner>/<repo>/, measured from the sessions' own calls; every other write there is refused, and restWrite still judges each one listed.
const API_WRITES: readonly (readonly [string, RegExp])[] = [
  ["DELETE", /^git\/refs\/heads\/.+$/],
  ["DELETE", /^issues\/\d+\/labels\/.+$/],
  ["DELETE", /^issues\/comments\/\d+$/],
  ["PATCH", /^issues\/\d+$/],
  ["PATCH", /^issues\/comments\/\d+$/],
  ["PATCH", /^pulls\/\d+$/],
  ["PATCH", /^pulls\/comments\/\d+$/],
  ["POST", /^actions\/runs\/\d+\/(?:approve|cancel|force-cancel)$/],
  ["POST", /^git\/refs$/],
  ["POST", /^issues$/],
  ["POST", /^issues\/\d+\/comments$/],
  ["POST", /^issues\/\d+\/labels$/],
  ["POST", /^pulls$/],
  ["POST", /^pulls\/\d+\/comments$/],
  ["POST", /^pulls\/\d+\/comments\/\d+\/replies$/],
  ["POST", /^pulls\/\d+\/reviews$/],
]
// The GraphQL mutations a session may run, measured from the sessions' own calls; the list holds on every repository, since a node id names none.
const MUTATIONS = new Set([
  "addDiscussionComment",
  "addPullRequestReviewThreadReply",
  "dequeuePullRequest",
  "minimizeComment",
  "resolveReviewThread",
])
const ADD_ROUTE =
  "To allow it, a PR adds its line to that list, and the line goes to your lead as a gated line for the dispatcher's ruling."
const XARGS_WORD_FIX =
  "xargs may add words past the call, such as -X DELETE with fields, so its method is one the hook cannot read. Put the replace string inside the endpoint, as xargs -I{} gh api repos/<owner>/<repo>/pulls/{}, where it adds no word, or call gh api once per line in a shell loop, as while read n; do gh api repos/<owner>/<repo>/pulls/$n; done < list."
// A contents-API commit lands unsigned under the token account's email, so a repository other than the factory's takes a commit only from a local clone
const CONTENTS_FIX =
  "Commit to that repository only from a local clone, committed and signed as the owner there, and push it with git push."
// The paths under repos/<owner>/<repo>/ whose write makes or lands a commit GitHub signs with no key of the owner's: a file through the contents API, and git-data's blob, tree, commit and ref writes, a ref's delete aside, since it writes no commit
const UNSIGNED = /^(?:contents\/.|git\/(?:blobs|commits|trees)$|git\/refs(?:\/.+)?$)/i
// The API an unsigned write to `tail` goes through, or undefined for any other path or a ref's delete
const unsignedApi = (tail: string, method: string): string | undefined =>
  !UNSIGNED.test(tail) || (method === "DELETE" && /^git\/refs\/./i.test(tail))
    ? undefined
    : /^contents\//i.test(tail)
      ? "contents API"
      : "git-data API"
// Why a write to `place` through `api` is refused: `may` when the hook cannot read its method, so the call may only write
const unsignedWhy = (api: string, place: string, may: boolean): string =>
  api === "contents API"
    ? `it ${may ? "may commit" : "commits"} to ${place} through GitHub's contents API, which writes the commit under the token account's email and signs it with no key of the owner's. ${CONTENTS_FIX}`
    : `it ${may ? "may write" : "writes"} git data to ${place} through GitHub's git-data API, whose commits GitHub writes under the token account's email and signs with no key of the owner's. ${CONTENTS_FIX}`
const METHOD_FIX = "Type the method as a word of its own, as -X POST, and the list judges it."
// The programs past which gh runs under xargs with its input readings judged: op's and uv's run subcommand, which exec gh as its words stand
const RUNNERS = new Set(["op", "uv"])
// The programs that read gh as a pattern or a file and run none
const NAMERS = new Set(["egrep", "fgrep", "grep", "wc"])
// The searchers that run a program from an option, each with the test for that option's word: rg's --pre, and ag's and ack's --pager in any abbreviation; under xargs one is refused whatever its value names, since a shell may spell gh in any case or quoting, and a plain word of theirs naming gh goes through the literal-read gate
const pager = (word: string) => word.startsWith("--pag")
const SEARCHERS = new Map([
  ["ack", pager],
  ["ag", pager],
  ["rg", (word: string) => word === "--pre" || word.startsWith("--pre=")],
])
const gateRefusal = (name: string) =>
  `no-protected-push hook refuses this gh call: under xargs gh runs past ${name}, a program the hook does not follow, so it gets no reading of the input and runs there only as a literal read, as xargs -I{} ${name} gh api repos/<owner>/<repo>/pulls/5, with no method but GET, no placeholder or replace string and no field or input. Run gh under xargs itself, past a program the hook follows, or type each call.`
// The read flags a literal gh api read past a program the hook does not follow takes, each with whether it takes a value
const READ_FLAGS = new Map([
  ["--cache", true],
  ["--include", false],
  ["--jq", true],
  ["--paginate", false],
  ["--silent", false],
  ["--slurp", false],
  ["--template", true],
  ["-i", false],
  ["-q", true],
  ["-t", true],
])
// Under xargs, gh past a program the hook does not follow gets no reading of the input, so it runs only as a literal read: -I with its string in no word, gh api, no method but GET, an endpoint with no placeholder or expansion, and no field or input
function literalRead(after: Word[], xargs: NonNullable<Parsed["xargs"]>): boolean {
  if (!xargs.replace || xargs.appends || after[0]?.value !== "api") return false
  const strings = [xargs.replace, ...(xargs.outer ?? [])].filter((s): s is string => !!s)
  if (after.some((w) => strings.some((s) => w.value.includes(s)))) return false
  let endpoint: Word | undefined
  for (let k = 1; k < after.length; k++) {
    const w = after[k]!
    if (/^(?:-X|--method)$/.test(w.value) && after[k + 1]?.value === "GET") k++
    else if (w.value === "-XGET" || w.value === "--method=GET") continue
    else if (READ_FLAGS.has(w.value)) k += READ_FLAGS.get(w.value) ? 1 : 0
    else if (/^--(?:cache|jq|template)=/.test(w.value)) continue
    else if (w.value.startsWith("-") || endpoint) return false
    else endpoint = w
  }
  return !!endpoint && !unreadable(endpoint) && !/[{}$`]|^:|\/:/.test(endpoint.value)
}

const FIELD_FLAGS = new Set(["--field", "--raw-field", "-F", "-f"])
// A refusal of a mutation off the list, which check() reads to tell the dispatcher.
const OFF_LIST = /runs the mutation (\w+), which is not on/
// How long check() waits on the dispatcher's line before it answers without it.
export const TELL_MS = 1000

const named = (repo: Repo | undefined, factory: string): boolean =>
  !!repo && `${repo.owner}/${repo.repo}`.toLowerCase() === factory
// Whether any repository a call may act on is the factory's, or one it cannot place (undefined), or the factory's repository does not read.
const mayBe = (repos: (Repo | undefined)[], factory: string): boolean =>
  !factory || repos.some((repo) => repo === undefined || named(repo, factory))
const GH_DEFAULT = (env: Env, local: Map<string, Text>): (Repo | undefined)[] =>
  env.cwd || local.has("GH_REPO") || env.vars.has("GH_REPO") || env.process.GH_REPO
    ? implicitRepos(env, local)
    : [undefined]

// A GitHub tool's write onto main or canary of the factory's repository, or any pull request merge there.
function judgeTool(tool: string, input: Record<string, unknown>, factory: string) {
  const [, server, name] = MCP_TOOL.exec(tool) ?? []
  if (!server || !name || !/github/i.test(server)) return
  if (name === "update_pull_request" && input.draft === false)
    return `no-protected-push hook refuses ${tool}: it marks a pull request ready for review. ${READY_FIX}`
  if (name !== "merge_pull_request" && !FILE_TOOLS.has(name)) return
  const { branch, owner, repo } = input
  const repos = [
    typeof owner === "string" && typeof repo === "string" ? { owner, repo } : undefined,
  ]
  // a file write to any repository but the factory's, one it cannot read included, makes a commit GitHub signs with no key of the owner's
  if (FILE_TOOLS.has(name) && factory && !named(repos[0], factory))
    return `no-protected-push hook refuses ${tool}: it commits to ${repos[0] ? `${repos[0].owner}/${repos[0].repo}` : "a repository the hook cannot read, which may be one other than the factory's,"} through GitHub's API, which writes the commit under the token account's email and signs it with no key of the owner's. ${CONTENTS_FIX}`
  if (!mayBe(repos, factory)) return
  const place = factory || "the factory's repository"
  if (name === "merge_pull_request")
    return `no-protected-push hook refuses ${tool}: it merges a pull request of ${place}, whose base is main or canary. ${ROUTE} ${MERGE_FIX}`
  if (typeof branch === "string" && branch !== "") {
    const target = branchOf(branch)
    if (target === undefined || !PROTECTED.has(target)) return
  }
  const what = typeof branch === "string" && branch !== "" ? branch : "the default branch, canary"
  return `no-protected-push hook refuses ${tool}: it writes ${what} of ${place}. ${ROUTE} ${FIX}`
}

// A gh pr merge on the factory's repository, which only the Builder runs by hand, in the one form pr:merge's README names.
async function judgeMerge(
  rest: Word[],
  repos: Word[],
  parsed: Parsed,
  env: Env,
  factory: string,
  builder: () => Promise<boolean>,
  command: string,
  xargsUnread?: string,
): Promise<string | undefined> {
  const { flags, positionals } = parseFlags(rest, MERGE_TAKES)
  if (flags.some((f) => f.name === "--help" || f.name === "-h")) return
  const given = [
    ...repos,
    ...flags
      .filter((f) => (f.name === "-R" || f.name === "--repo") && f.value)
      .map((f) => f.value!),
  ]
  const [target] = positionals
  const url =
    target && !unreadable(target)
      ? /github\.com\/([^/\s]+)\/([^/\s]+)\/pull\//i.exec(target.value)
      : null
  const candidates: (Repo | undefined)[] = url
    ? [{ owner: url[1]!, repo: url[2]! }]
    : given.length > 0
      ? [repoOf(given.at(-1)!)]
      : GH_DEFAULT(env, parsed.local)
  if ((target && unreadable(target)) || xargsUnread) candidates.push(undefined)
  if (!mayBe(candidates, factory)) return
  const head = flags.findLast((f) => f.name === "--match-head-commit")?.value
  const squash = flags.some((f) => f.name === "--squash" || f.name === "-s")
  const pinned = !!head && !unreadable(head) && /^[0-9a-f]{7,40}$/i.test(head.value)
  // the one form alone: one pull request, its own flags, and no xargs, whose input may add a word to it (`--admin`) or give the number
  const own =
    positionals.length === 1 && flags.every((f) => PINNED_FLAGS.has(f.name)) && !parsed.xargs
  if (squash && pinned && own && !namesRole(command) && (await builder())) return
  const place = factory || "the factory's repository"
  // a variable, a loop's word or a substitution in the number or -R/--repo leaves the repository open, so the refusal names it and the literal form
  const repoWord = url ? undefined : given.at(-1)
  const unread = [
    ...(repoWord && unreadable(repoWord) ? [`the repository ${shown(repoWord)}`] : []),
    ...(target && unreadable(target) ? [`the pull request ${shown(target)}`] : []),
    ...(xargsUnread ? [xargsUnread] : []),
  ]
  if (unread.length > 0 && !mayBe(candidates.filter(Boolean), factory))
    return `no-protected-push hook refuses this gh pr merge: ${unread.join(" and ")} ${unread.length > 1 ? "are values" : "is a value"} the hook cannot read, so it cannot tell this merge from one of ${place}, whose base is main or canary (gh takes a pull request URL in the number's place over -R). Write the repository and the pull request number literally, one gh pr merge per pull request, as gh pr merge 5 -R <owner>/<repo>. For a pull request of ${place}: ${MERGE_FIX}`
  return `no-protected-push hook refuses this gh pr merge: it merges a pull request of ${place}, whose base is main or canary. ${ROUTE} ${MERGE_FIX} ${BUILDER_FORM}`
}

type Fed = { adds?: boolean; args: Word[]; open?: boolean; unread?: string }

// gh's words once xargs gives them its input, beside the typed ones: each text xargs may read appended (no replace string, or a -J one no word is) or put in place of its -I or -J string and an outer xargs' one in the words holding them, split at blanks, so a pull request URL or a -R there places the merge; a text the hook cannot read keeps the typed words, names what xargs adds, marks whether it may stand as words of their own (`adds`: appended, or in place of a string that is a word of its own), and leaves the repository open, and the subcommand too (`open`) when gh is the program itself or the command run-slot.sh runs, given no --help or --version, and the typed words stop before it or a word of it holds the string.
async function xargsFed(
  cmd: Command,
  parsed: Parsed,
  args: Word[],
  env: Env,
  direct: boolean,
): Promise<Fed[]> {
  const { xargs } = parsed
  if (!xargs) return []
  const strings = [xargs.replace, ...(xargs.outer ?? [])].filter((s): s is string => !!s)
  const holds = (w: Word) => strings.some((s) => w.value.includes(s))
  const appends =
    !xargs.replace || (!!xargs.appends && !args.some((w) => w.value === xargs.replace))
  if (!appends && !args.some(holds)) return []
  const { head } = ghCommand(args)
  const wordsOf = (value: string): Word[] =>
    value
      .split(/\s+/)
      .filter(Boolean)
      .map((value) => ({ quoted: false, value }))
  const texts = [
    ...(await xargsTexts(
      cmd,
      [parsed, ...parsed.also].map((p) => p.xargs),
      env,
    )),
  ]
  const help = args.some((w) => ["--help", "-h", "--version"].includes(w.value))
  return texts.flatMap((text): Fed[] => {
    if (text === undefined)
      return [
        {
          adds: appends || args.some((w) => strings.includes(w.value)),
          args,
          open:
            direct &&
            !help &&
            (head.length === 0 ||
              (head.length === 1 && head[0] === "pr") ||
              head.some((h) => strings.some((s) => h.includes(s)))),
          unread: appends
            ? "what xargs appends from its input"
            : `what xargs puts in place of ${strings.join(" or ")}`,
        },
      ]
    const filled = args.flatMap((w) =>
      holds(w) ? wordsOf(strings.reduce((v, s) => v.replaceAll(s, () => text), w.value)) : [w],
    )
    const fed = appends ? [...filled, ...wordsOf(text)] : filled
    const [sub, verb] = ghCommand(fed).head
    if (sub !== "pr" || verb !== "merge") return [{ args: fed }]
    // xargs may cut its input into batches (-n, -L, -s), so a repository any -R or pull request URL in it names may be the one a batch merges
    const merge = wordsOf("pr merge -R")
    return [{ args: fed }, ...namedRepos(wordsOf(text)).map((repo) => ({ args: [...merge, repo] }))]
  })
}

// Each of a parse's readings whose program is gh, past every wrapper it unwraps.
const ghReadings = (parsed: Parsed): Parsed[] => [
  ...(parsed.name === "gh" ? [parsed] : []),
  ...parsed.also.flatMap(ghReadings),
]

// Each repository a -R or --repo value or a pull request URL among words names, as a word -R reads.
function namedRepos(words: Word[]): Word[] {
  return words.flatMap((w, k): Word[] => {
    const url = /github\.com\/([^/\s]+)\/([^/\s]+)\/pull\//i.exec(w.value)
    if (url) return [{ quoted: false, value: `${url[1]}/${url[2]}` }]
    if ((w.value === "-R" || w.value === "--repo") && words[k + 1]) return [words[k + 1]!]
    const attached = /^(?:--repo=|-R)(.+)$/.exec(w.value)
    return attached ? [{ quoted: false, value: attached[1]! }] : []
  })
}

// A word as the call typed it, for a refusal to name.
const shown = (word: Text & { source?: string }): string =>
  word.source ? `\`${word.source}\`` : "a value built at run time"

// A field a gh api call sends, from its -f/-F fields, else its --input's JSON; unknown when the input does not read, undefined when it sends none.
function fieldOf(request: ApiRequest, key: string): Text | undefined {
  const field = request.fields.findLast((f) => f.key === key)
  if (field) return field.text
  for (const input of request.inputs) {
    if (unreadable(input)) return { unknown: "an --input the hook cannot read", value: "" }
    try {
      const value = (JSON.parse(input.value) as Record<string, unknown>)[key]
      if (typeof value === "string") return { value }
      if (value !== undefined) return { unknown: `a ${key} that is no string`, value: "" }
    } catch {
      return { unknown: "an --input that is no JSON object", value: "" }
    }
  }
}

// What a REST write does to main or canary of a repository, or undefined when it moves neither; `added` names, for a field's key, an unread input that may give that field past the typed ones, which gh then takes as the last.
function restWrite(
  tail: string,
  request: ApiRequest,
  added: (key: string) => string | undefined = () => undefined,
): string | undefined {
  if (/^pulls\/[^/]+\/merge$/.test(tail))
    return "it merges a pull request, whose base is main or canary"
  const protectedBy = (key: string, absent?: string) => {
    const input = added(key)
    if (input) return `${input} may give its ${key} as main or canary`
    const text = fieldOf(request, key)
    if (!text) return absent
    if (unreadable(text)) return `its ${key} is built at run time`
    const target = branchOf(text.value)
    return target !== undefined && PROTECTED.has(target) ? `it writes ${target}` : undefined
  }
  if (tail === "git/refs") return protectedBy("ref")
  const ref = /^git\/refs\/(.+)$/.exec(tail)?.[1]
  if (ref !== undefined) {
    if (marked(ref)) return "gh fills its ref from a folder the hook cannot read"
    const target = branchOf(ref)
    return target !== undefined && PROTECTED.has(target) ? `it writes ${target}` : undefined
  }
  if (/^contents\/./.test(tail))
    return protectedBy("branch", "it names no branch, so it writes the default branch, canary")
  if (tail === "merges") return protectedBy("base")
  if (/^rulesets(?:\/[^/]+)?$/.test(tail))
    return "it writes a ruleset, which may guard main and canary"
  // GitHub's write paths under a branch, read at each split, since a branch name may hold a slash
  const segments = /^branches\/(.+)$/.exec(tail)?.[1]!.split("/") ?? []
  for (let k = 1; k < segments.length; k++) {
    const path = segments.slice(k).join("/")
    if (!/^(?:rename|protection(?:\/.+)?)$/.test(path)) continue
    const name = segments.slice(0, k).join("/")
    if (marked(name)) return "gh fills its branch from a folder the hook cannot read"
    const target = branchOf(name)
    if (target !== undefined && PROTECTED.has(target))
      return path === "rename" ? `it renames ${target}` : `it changes the protection of ${target}`
    if (path === "rename") {
      const to = protectedBy("new_name")
      if (to) return to
    }
  }
}

// gh api's placeholders, which gh fills in the endpoint and a -F field from the folder it runs in (placeholderRE in cli/cli's pkg/cmd/api/api.go): {owner}, {repo} and {branch}, and the older :owner, :repo and :branch up to a word boundary; it sends any other name as written.
const PLACEHOLDER = /:(owner|repo|branch)\b|\{(owner|repo|branch)\}/g
const OWNED = /:(?:owner|repo)\b|\{(?:owner|repo)\}/

// A text with gh's placeholders filled from one repository the call may act on and the folder's checked-out branch, each value the hook cannot read left unknown.
const filled = <T extends Text>(
  text: T,
  repo: Repo | undefined,
  branch: () => string | undefined,
): T =>
  unreadable(text)
    ? text
    : {
        ...text,
        value: text.value.replace(PLACEHOLDER, (_, colon?: string, brace?: string) =>
          (colon ?? brace) === "branch"
            ? (branch() ?? UNKNOWN)
            : (repo?.[(colon ?? brace) as "owner" | "repo"] ?? UNKNOWN),
        ),
      }

// A path with its percent escapes decoded, or as typed when one is malformed (-J's `%`), which no protected endpoint matches.
const decoded = (path: string): string => {
  try {
    return decodeURIComponent(path)
  } catch {
    return path
  }
}

// The path a gh api endpoint names, past a host and api/v3, ending at `?` or `#`, since gh sends no fragment.
const apiPath = (endpoint: string): string =>
  decoded(
    endpoint
      .replace(/^https?:\/\/[^/]+/i, "")
      .replace(/^\/+/, "")
      .replace(/^api\/v3\//, "")
      .split(/[?#]/)[0]!,
  ).replace(/\/+$/, "")

// A path as GitHub routes it: every percent escape decoded, byte by byte until none is left, split at / and \, empty segments dropped and . and .. resolved, since GitHub resolves them before it routes; dotted when it held one.
function routed(path: string): { dotted: boolean; path: string } {
  let text = path
  for (let k = 0; k < 8 && /%[0-9a-f]{2}/i.test(text); k++)
    text = text.replace(/%([0-9a-f]{2})/gi, (_, hex: string) =>
      String.fromCharCode(parseInt(hex, 16)),
    )
  const out: string[] = []
  let dotted = false
  for (const segment of text.split(/[/\\]/)) {
    if (segment === "." || segment === "..") {
      dotted = true
      if (segment === "..") out.pop()
    } else if (segment !== "") out.push(segment)
  }
  return { dotted, path: out.join("/") }
}

const REPO_PATH = /^repos\/([^/]+)\/([^/]+)(?:\/(.*))?$/i

// The top-level fields of each mutation a GraphQL document runs, its strings and comments skipped, or undefined when it does not read: an open string or brace, or a fragment in a mutation's selection, which may hold any field.
function mutationsOf(document: string): string[] | undefined {
  const tokens: string[] = []
  const name = /[A-Za-z_]\w*/y
  for (let i = 0; i < document.length;) {
    const c = document[i]!
    if (c === "#") {
      while (i < document.length && document[i] !== "\n" && document[i] !== "\r") i++
    } else if (document.startsWith('"""', i)) {
      let j = i + 3
      while (j < document.length && !document.startsWith('"""', j))
        j += document.startsWith('\\"""', j) ? 4 : 1
      if (j >= document.length) return
      i = j + 3
    } else if (c === '"') {
      let j = i + 1
      while (j < document.length && document[j] !== '"' && document[j] !== "\n")
        j += document[j] === "\\" ? 2 : 1
      if (document[j] !== '"') return
      i = j + 1
    } else if (document.startsWith("...", i)) {
      tokens.push("...")
      i += 3
    } else {
      name.lastIndex = i
      const word = name.exec(document)?.[0]
      if (word) tokens.push(word)
      else if ("{}():@".includes(c)) tokens.push(c)
      i += word?.length ?? 1
    }
  }
  const found: string[] = []
  let depth = 0
  let paren = 0
  let kind: string | undefined
  let op: string | undefined
  for (const [k, t] of tokens.entries()) {
    if (paren > 0 || t === "(") {
      paren += t === "(" ? 1 : t === ")" ? -1 : 0
      continue
    }
    if (t === ")") return
    if (t === "{") {
      if (depth++ === 0) op = kind ?? "query"
      continue
    }
    if (t === "}") {
      if (--depth < 0) return
      if (depth === 0) kind = op = undefined
      continue
    }
    if (depth === 0) {
      if (["fragment", "mutation", "query", "subscription"].includes(t)) kind ??= t
      continue
    }
    if (op !== "mutation" || depth !== 1) continue
    if (t === "...") return
    if (tokens[k - 1] === "@" || tokens[k + 1] === ":" || !/^[A-Za-z_]/.test(t)) continue
    found.push(t)
  }
  return depth === 0 && paren === 0 ? found : undefined
}

// The GraphQL documents a call sends: each query text, and an --input's JSON query; undefined when an --input is no JSON object, or its query no text.
function documentsOf(queries: Text[], inputs: Text[]): string[] | undefined {
  const documents = queries.map((t) => t.value)
  for (const input of inputs) {
    let body: unknown
    try {
      body = JSON.parse(input.value)
    } catch {
      return
    }
    if (typeof body !== "object" || body === null || Array.isArray(body)) return
    const { query } = body as { query?: unknown }
    if (query === undefined) continue
    if (typeof query !== "string") return
    documents.push(query)
  }
  return documents
}

// A gh api write that moves main or canary of the factory's repository, or a GraphQL mutation that merges or moves a ref anywhere, since a node id names no repository; under xargs `fed` is a reading of its input (xargsFed): a text it reads is judged as the words it fills, and one it cannot read may give the endpoint, or, appended or in place of a replace string that is a word of its own (`adds`), the method or a field past the typed ones, since gh takes the last; in place of a replace string inside a field word it may give that field, and inside the endpoint of a write it builds the endpoint.
async function judgeApi(
  rest: Word[],
  cmd: Command,
  parsed: Parsed,
  env: Env,
  factory: string,
  settled: boolean,
  fed?: Fed,
  inputsJudged = false,
): Promise<string | undefined> {
  const { xargs } = parsed
  const typed = await ghApi(rest, cmd, env, fed && !fed.unread ? undefined : xargs)
  const adds = fed?.adds ? fed.unread : undefined
  // an unread input in place of a replace string that stands as the endpoint's word splits into the endpoint and its method under -J, and under -I may be a flag, which leaves the next word the endpoint
  const strings = [xargs?.replace, ...(xargs?.outer ?? [])]
  const stands = !!adds && !!typed && strings.includes(typed.endpoint.value)
  const request = !stands
    ? typed
    : xargs?.appends
      ? undefined
      : ((await ghApi(
          rest.filter((w) => w !== typed!.endpoint),
          cmd,
          env,
          xargs,
        )) ?? typed)
  const place = factory || "the factory's repository"
  if (!request) {
    if (!fed?.unread) return
    return `no-protected-push hook refuses this gh api call: ${fed.unread} may give it its endpoint and its method, so it may write main or canary of ${place}. ${XARGS_API_FIX}`
  }
  const { endpoint, method } = request
  // a word holding a replace string the input fills unread: in the endpoint it builds the endpoint at run time, in -X's value it gives the method, in a field's value it gives that field, and in a field's key or any other word it may give any field
  const held = (w: Word) => !!fed?.unread && strings.some((s) => !!s && w.value.includes(s))
  const keys = new Set<string>()
  let anyField = false
  for (const [k, w] of rest.entries()) {
    if (w === endpoint || !held(w)) continue
    const before = rest[k - 1]?.value ?? ""
    if (/^(?:-X|--method)$/.test(before) || /^(?:-X|--method=)/.test(w.value)) continue
    const field = FIELD_FLAGS.has(before)
      ? w.value
      : /^(?:-[fF]|--(?:raw-)?field=)(.*)$/.exec(w.value)?.[1]
    const key = field?.includes("=") ? field.slice(0, field.indexOf("=")) : undefined
    if (key === undefined || held({ quoted: false, value: key })) anyField = true
    else keys.add(key)
  }
  const added = (key: string) => adds ?? (anyField || keys.has(key) ? fed?.unread : undefined)
  const path = apiPath(endpoint.value)
  if (/^(?:api\/)?graphql$/i.test(routed(path).path)) {
    // the query field, xargs' appended words, and an --input's JSON, each of which may carry the mutation
    const queries = request.fields
      .filter((f) => f.key === "query" || f.key === "body")
      .map((f) => f.text)
    const readable = (t: Text) => !unreadable(t)
    const documents = documentsOf(queries.filter(readable), request.inputs.filter(readable))
    const runs = documents?.map(mutationsOf)
    if (runs?.some((names) => names?.includes("markPullRequestReadyForReview")))
      return `no-protected-push hook refuses this gh api graphql call: it runs markPullRequestReadyForReview, which marks a pull request ready for review. ${READY_FIX}`
    const off = runs?.flatMap((names) => names ?? []).find((n) => !MUTATIONS.has(n))
    if (off && REF_MOVE.test(off))
      return `no-protected-push hook refuses this gh api graphql call: it runs ${off}, which merges a pull request or moves a branch, and a node id names no repository, so the hook cannot tell it from a write to main or canary. Merge through gh pr merge's own route, bun run pr:merge <n>, and move a branch with git push.`
    if (off)
      return `no-protected-push hook refuses this gh api graphql call: it runs the mutation ${off}, which is not on the hook's list of GraphQL mutations (MUTATIONS in scripts/hooks/no-protected-push.ts), and a node id names no repository, so the list holds on every one. ${ADD_ROUTE}`
    if (runs?.every(Boolean) && [...queries, ...request.inputs].every(readable)) return
    return `no-protected-push hook refuses this gh api graphql call: it sends a query the hook cannot read, which may run any mutation. ${UNREAD_FIX}`
  }
  const read = method === "GET" || method === "HEAD"
  if (read && !adds) return
  // a method holding a replace string is xargs' input's, unread in the typed words alone too
  const input = fed?.unread ?? `what xargs puts in place of ${strings.filter(Boolean).join(" or ")}`
  const given = (value: string) =>
    (!!fed?.unread || (!fed && !!xargs)) &&
    strings.some((s) => !!s && value.includes(s.toUpperCase()))
  const call = read
    ? `call, whose method ${adds} may set past its -X,`
    : given(method)
      ? `call, whose method ${input} gives,`
      : `${method} call`
  if (unreadable(endpoint))
    return `no-protected-push hook refuses this gh api ${call}: its endpoint is built at run time, so it may write main or canary of ${place}. ${UNREAD_FIX}`
  // the method of the typed words alone, since a filled endpoint is one word and adds no field; an input anywhere in a write's endpoint may move it to any repository, past a literal repos/<owner>/<repo>/ too, since GitHub resolves a `..` it gives
  const own = held(endpoint) ? (await ghApi(rest, cmd, env, undefined))?.method : "GET"
  if (own !== "GET" && own !== "HEAD")
    return `no-protected-push hook refuses this gh api ${call}: ${fed?.unread} builds its endpoint, so it may write main or canary of ${place}. ${XARGS_API_FIX}`
  // a method from an -X or --method word the hook cannot read, which ghApi reads as POST
  const methodUnread = rest.some(
    (w, k) =>
      (/^(?:-X|--method)$/.test(w.value) && !!rest[k + 1] && unreadable(rest[k + 1]!)) ||
      (/^(?:-X.|--method=)/.test(w.value) && unreadable(w)),
  )
  const sure = !read && !adds && !given(method) && !methodUnread
  // {branch} is the folder's checked-out branch, read before the call runs, as a push's is; unknown in a folder the hook cannot place, after a command that may switch it, under a git variable, or on no branch
  let head: { branch?: string } | undefined
  const branch = () =>
    (head ??= {
      branch: env.cwd && settled && !carries(parsed, env) ? checkedOut(env.cwd) : undefined,
    }).branch
  const owned = [endpoint, ...request.fields.map((f) => f.text)].some((t) => OWNED.test(t.value))
  // a folder with no remote gives no repository to fill from, so the call is judged once with it unplaced
  const repos = owned ? GH_DEFAULT(env, parsed.local) : []
  // an endpoint whose repository gh may fill as the factory's keeps the factory's judging alone, as gh fills it with one repository; a placeholder in a field, or one that fills to another repository whatever the folder's, leaves the endpoint's repository to the unsigned check
  const factoryMay = repos.some((repo) => {
    const at = REPO_PATH.exec(routed(apiPath(filled(endpoint, repo, branch).value)).path)
    return (
      !at || mayBe([marked(at[1]! + at[2]!) ? undefined : { owner: at[1]!, repo: at[2]! }], factory)
    )
  })
  for (const repo of repos.length > 0 ? repos : [undefined]) {
    const typed = apiPath(filled(endpoint, repo, branch).value)
    const { dotted, path: at } = routed(typed)
    const mayHit = (m: RegExpExecArray | null) =>
      !!m && mayBe([marked(m[1]! + m[2]!) ? undefined : { owner: m[1]!, repo: m[2]! }], factory)
    // a dot segment is judged both as typed and as GitHub resolves it, since gh may send it either way
    if (dotted && (mayHit(REPO_PATH.exec(at)) || mayHit(REPO_PATH.exec(typed))))
      return `no-protected-push hook refuses this gh api ${call}: its path holds a . or .. segment, which GitHub resolves before it routes, so it may write main or canary of ${place}. Spell the path with no dot segment.`
    if (/^repositories\//i.test(at))
      return `no-protected-push hook refuses this gh api ${call}: repositories/<id>/ names a repository by its id, which the hook cannot place, so it may write main or canary of ${place}. Spell it as repos/<owner>/<repo>/.`
    const m = REPO_PATH.exec(at)
    // an unsigned write to any repository but the factory's, whose own takes the judging below
    const unsigned = m && !mayHit(m) && !factoryMay ? unsignedApi(m[3] ?? "", method) : undefined
    if (unsigned)
      return `no-protected-push hook refuses this gh api ${methodUnread ? "call, whose method it cannot read," : call}: ${unsignedWhy(unsigned, `${m![1]}/${m![2]}`, !sure)}`
    if (!mayHit(m)) continue
    const tail = m![3] ?? ""
    const fields = request.fields.map((f) => ({ ...f, text: filled(f.text, repo, branch) }))
    const what = restWrite(tail, { ...request, fields }, added)
    if (what) {
      const fix = /^pulls\/[^/]+\/merge$/.test(tail)
        ? MERGE_FIX
        : /^(?:branches|rulesets)(?:\/|$)/.test(tail)
          ? GUARD_FIX
          : FIX
      return `no-protected-push hook refuses this gh api ${call}: ${what} of ${place}. ${ROUTE} ${fix}`
    }
    // an endpoint xargs fills is listed or refused in the readings of its input, each filled or naming what it cannot read, when gh runs under xargs so they are judged
    if (!fed && inputsJudged && strings.some((s) => !!s && endpoint.value.includes(s))) continue
    if (!sure || !API_WRITES.some(([verb, shape]) => verb === method && shape.test(tail)))
      return `no-protected-push hook refuses this gh api ${call}: ${sure ? method : "a write, whose method it cannot read,"} to ${tail ? `${tail} of ${place}` : place} is not on the hook's list of gh api writes (API_WRITES in scripts/hooks/no-protected-push.ts). ${sure ? ADD_ROUTE : adds ? XARGS_WORD_FIX : METHOD_FIX}`
  }
}

// The options whose value may hold what no plain host does, past the ones every guard's reader knows, so a value is not read as an address
const CURL_VALUES = [
  "--aws-sigv4",
  "--cert",
  "--ciphers",
  "--connect-to",
  "--dns-servers",
  "-E",
  "--expand-data",
  "--expand-header",
  "--expand-json",
  "--expand-output",
  "--expand-user",
  "--key",
  "--netrc-file",
  "--noproxy",
  "--oauth2-bearer",
  "--output-dir",
  "--pass",
  "--proto",
  "--proto-redir",
  "--proxy-header",
  "--proxy-pass",
  "--proxy-user",
  "-Q",
  "--quote",
  "-r",
  "--range",
  "--request-target",
  "--resolve",
  "--time-cond",
  "--tls13-ciphers",
  "-U",
  "--url-query",
  "--variable",
  "-z",
]
// A character curl's globs are made of
const GLOB = /[{}[\]]/
// A host written out whole: an optional user part with no brace or bracket, a name or a bracketed IPv6 address, and an optional port, a set or a range of digits included, since neither names another host
const PLAIN_HOST =
  /^(?:[^{[]*@)?([\w.-]*|\[[\w:.%]+\])(?::\d*(?:(\{(?:[\d,]*|\d+\.\.\d+)\}|\[\d+-\d+(?::\d+)?\])\d*)?)?$/

// What follows the host in a URL on GitHub's API, undefined for another host, and null for a URL the hook does not read: its host neither plain nor built at run time, since a list of the spellings curl and the shell resolve is never complete, or the API's host over a scheme but http and https, whose request the caller may write whole
function apiRest(url: string): string | null | undefined {
  const [, scheme = "http", text = "", path = ""] =
    /^(?:([a-z\d]+):\/{1,3})?([^/]*)([\s\S]*)$/i.exec(url) ?? []
  if (/^file$/i.test(scheme)) return
  const host = text.split(/[?#]/)[0]!
  const query = text.slice(host.length)
  const plain = PLAIN_HOST.exec(host.replaceAll(UNKNOWN, "0").replaceAll(READ, "0"))
  let rest: string | undefined
  if (marked(host) && (plain || (marked(host[0]!) && !host.includes("@")))) {
    // a host built at run time is read as another one, unless the API's name is written in it and what follows is empty or holds a run-time part or a glob
    const [, after, more] =
      /^(?:[^@]*@)??api\.github\.com\.?(?::\d*)?([^?#]*)([\s\S]*)$/i.exec(text) ?? []
    if (after === "" || marked(after ?? "") || GLOB.test(after ?? "")) rest = after! + more
  } else if (!plain || query.includes("@")) return null
  else if (/^api\.github\.com\.?$/i.test(plain[1]!)) rest = (plain[2] ?? "") + query
  if (rest === undefined) return
  return /^https?$/i.test(scheme) ? rest + path : null
}

// Whether an address may open with a scheme but http and https, as written or once the shell or curl expands a brace: a colon before a digit opens none, and a sequence makes a colon only between a digit or a sign and what is no digit
const mayTakeScheme = (url: string): boolean =>
  !/^https?:\//i.test(url) &&
  (url.includes(":/") || (url.includes("{") && /:(?!\d)|[^a-z]\.\.\D|\D\.\.[^a-z]/i.test(url)))

// A curl write to the contents or git-data API of any repository but the factory's, its method curl's own (-X, else an upload's PUT, -I's HEAD, or POST for data -G does not turn into a query), its host on GitHub's API or in a spelling the hook does not read (apiRest), its path as gh api's endpoint is; a path on that API built at run time, or a glob past the host, may route to any of those, a dot segment included, so it is refused on every repository, a contents or git-data write under repositories/<id>/ is refused by its id, and a read is refused over a scheme but http and https alone
function judgeCurl(args: Word[], factory: string): string | undefined {
  if (!factory) return
  const { flags, positionals } = parseFlags(args, new Set([...CURL_TAKES, ...CURL_VALUES]))
  const has = (...names: string[]) => flags.some((f) => names.includes(f.name))
  const given = flags.findLast((f) => f.name === "-X" || f.name === "--request")?.value
  const unread = !!given && unreadable(given)
  const sends = flags.some((f) =>
    /^(?:-d|--data(?:-[a-z]+)?|--json|-F|--form(?:-string)?)$/.test(f.name),
  )
  const method = unread
    ? "POST"
    : given
      ? given.value.toUpperCase()
      : has("-T", "--upload-file")
        ? "PUT"
        : has("-I", "--head")
          ? "HEAD"
          : sends && !has("-G", "--get")
            ? "POST"
            : "GET"
  const reads = method === "GET" || method === "HEAD"
  const call = unread ? "curl call, whose method it cannot read," : `curl ${method} call`
  // -g holds for one transfer and --no-globoff takes it back, so it counts only as the last of the two in a call of one transfer
  const last = flags.findLast((f) => /^(?:-g|--(?:no-)?globoff)$/.test(f.name))?.name
  const literal = !has("-:", "--next") && (last === "-g" || last === "--globoff")
  for (const url of curlUrls(flags, positionals)) {
    const raw = apiRest(url.value)
    if (raw === undefined || (reads && (raw !== null || !mayTakeScheme(url.value)))) continue
    // the shell expands an unquoted brace itself, -g or not, so -g leaves only a word the reader read whole as written
    const glob = (!literal || !!url.unknown) && GLOB.test(raw ?? "")
    if (raw === null || glob || marked(raw))
      return `no-protected-push hook refuses this ${call}: its ${raw === null ? "address names its host in a way the hook does not read (write it out whole, over http or https)" : glob ? "address holds a glob, which the hook reads as any path on GitHub's API" : "path or port on GitHub's API is built at run time"}, so it may write a repository other than the factory's through the contents or git-data API, whose commits GitHub writes under the token account's email and signs with no key of the owner's. ${CONTENTS_FIX}`
    const { path } = routed(apiPath(raw))
    const byId = /^repositories\/[^/]+(?:\/(.*))?$/i.exec(path)
    const idApi = byId && unsignedApi(byId[1] ?? "", method)
    if (idApi)
      return `no-protected-push hook refuses this ${call}: repositories/<id>/ names a repository by its id, which the hook cannot place, and ${unsignedWhy(idApi, "one other than the factory's", true)}`
    const m = REPO_PATH.exec(path)
    if (!m || named({ owner: m[1]!, repo: m[2]! }, factory)) continue
    const api = unsignedApi(m[3] ?? "", method)
    if (api)
      return `no-protected-push hook refuses this ${call}: ${unsignedWhy(api, `${m[1]}/${m[2]}`, unread)}`
  }
}

const isPush = (args: Word[]) => gitCommand(args).sub?.value === "push"

async function inspect(
  raw: string,
  environment: Environment,
  checkout?: string,
): Promise<string | undefined> {
  let payload: unknown
  try {
    payload = JSON.parse(raw)
  } catch {
    return
  }
  if (typeof payload !== "object" || payload === null) return
  const { cwd, tool_input: input, tool_name: tool } = payload as Record<string, unknown>
  const factoryOf = () => {
    const read = readPolicyOrDefaults(dataDir(environment))
    return read.refusal === undefined ? factoryRepo(read.settings, checkout) : ""
  }
  if (typeof tool === "string" && MCP_TOOL.test(tool))
    return judgeTool(tool, (input ?? {}) as Record<string, unknown>, factoryOf())
  if (tool !== "Bash") return
  const command = (input as { command?: unknown } | null)?.command
  if (
    typeof command !== "string" ||
    !/git|push|\bcurl\b|\bgh\b|--pag|--pre\b|\$|`/i.test(command.replace(/[\\'"]/g, ""))
  )
    return
  const factory = factoryOf()
  const builder = () => builderLead(raw, environment)
  const directory = typeof cwd === "string" ? cwd : undefined
  const env: Env = {
    cwd: directory,
    // the line starts in the folder the tool names
    cwdSure: directory,
    files: new Map(),
    known: knownVariables(command, environment, directory),
    process: environment,
    vars: new Map(),
  }
  // Whether every command before this one leaves the checked-out branch as it was, for the line and then for each depth of run-slot.sh calls: a command inside one is judged by what ran before the call, never by this visit's own look at the call
  const settledAt: boolean[] = Array(MAX_SLOTS_DEEP + 1).fill(true)
  const slots = new Set<Command>()
  const visit: Visit = async (cmd, parsed, at) => {
    const { args, first, name } = parsed
    const deep = at.slotsDeep ?? 0
    const settled = settledAt[deep]!
    // the first reading of a call alone, since each later one comes after it
    if (slotWords(parsed)?.length && !slots.has(cmd)) {
      slots.add(cmd)
      settledAt.fill(settled, deep + 1)
    }
    // gh's words: as the program itself, as each reading of the command run-slot.sh runs after its -- whose program is gh past its wrappers (`-- env -u gh gh`), and after the first word naming gh behind a wrapper the reader does not know; only the first two run gh, rather than name it as another program's word (`grep gh`, `grep -- gh`), a wrapper's value or run-slot's <who>
    const ghCalls: { args: Word[]; runs: boolean }[] = []
    if (name === "gh") ghCalls.push({ args, runs: true })
    else {
      const slotted = slotWords(parsed)
      if (slotted?.length)
        for (const reading of ghReadings(parse({ ...cmd, words: slotted })))
          ghCalls.push({ args: reading.args, runs: true })
      const nested = PRINTERS.has(name) ? -1 : args.findIndex((a) => program(a.value) === "gh")
      const after = nested === -1 ? [] : args.slice(nested + 1)
      const same = (other: Word[]) =>
        other.length === after.length && other.every((w, k) => w.value === after[k]!.value)
      const runsOption = SEARCHERS.get(name)
      if (parsed.xargs && runsOption) {
        const option = args.find((a) => runsOption(a.value))
        if (option)
          return `no-protected-push hook refuses this gh call: under xargs ${name} runs a program from its ${option.value.split("=")[0]} option, whatever its value names, a call the hook cannot read. Search without it, run gh under xargs itself, as xargs -I{} gh api repos/<owner>/<repo>/pulls/{}, or type each call.`
        if (nested === -1 && args.some((a) => /(^|[^\w.-])gh($|[^\w.-])/i.test(a.value)))
          return gateRefusal(name)
      }
      // op run and uv run, which the sessions' own calls put gh behind under xargs, run it, so their input readings are judged; one run-slot.sh's reading already holds is judged there
      const runner = RUNNERS.has(name) && args.some((a) => a.value === "run")
      if (nested !== -1 && !ghCalls.some((c) => same(c.args))) {
        if (
          parsed.xargs &&
          !runner &&
          !slotted?.length &&
          !NAMERS.has(name) &&
          !literalRead(after, parsed.xargs)
        )
          return gateRefusal(name)
        ghCalls.push({ args: after, runs: runner })
      }
    }
    for (const { args: ghArgs, runs } of ghCalls) {
      const folders = places(at)
      if (at.cwdUnread || at.cwdAnywhere)
        folders.push({ ...at, cwd: undefined, cwdSure: undefined })
      const readings: Fed[] = [{ args: ghArgs }, ...(await xargsFed(cmd, parsed, ghArgs, at, runs))]
      for (const [k, reading] of readings.entries()) {
        const { head, repos, rest } = ghCommand(reading.args)
        const merge = head[0] === "pr" && head[1] === "merge"
        if (head[0] === "pr" && head[1] === "ready" && !readyPasses(rest))
          return `no-protected-push hook refuses gh pr ready: it marks a pull request ready for review, on any repository. ${READY_FIX}`
        // a gh api reading of xargs' input is judged where gh runs, never where another program only names it (`xargs grep -l gh api`)
        const api = head[0] === "api" && (k === 0 || runs)
        if (k > 0 && !merge && !api && !reading.open) continue
        for (const place of folders) {
          const verdict =
            merge || reading.open
              ? await judgeMerge(
                  rest,
                  repos,
                  parsed,
                  place,
                  factory,
                  builder,
                  command,
                  reading.unread,
                )
              : api
                ? await judgeApi(
                    rest,
                    cmd,
                    parsed,
                    place,
                    factory,
                    settled,
                    k > 0 ? reading : undefined,
                    runs,
                  )
                : undefined
          if (verdict) return verdict
        }
      }
    }
    if (name === "curl") {
      const verdict = judgeCurl(args, factory)
      if (verdict) return verdict
    }
    let gitArgs: Word[] | undefined
    if (name === "git") gitArgs = args
    else if (first && (first.unknown || marked(first.value)) && isPush(args)) gitArgs = args
    else if (!PRINTERS.has(name)) {
      // git behind a wrapper the reader does not know
      const nested = args.findIndex(
        (a, j) => program(a.value) === "git" && isPush(args.slice(j + 1)),
      )
      if (nested !== -1) gitArgs = args.slice(nested + 1)
    }
    let verdict: string | undefined
    if (gitArgs) {
      // every folder the shell may be in, and none at all past a cd the reader cannot name
      const folders = places(at)
      if (at.cwdUnread || at.cwdAnywhere)
        folders.push({ ...at, cwd: undefined, cwdSure: undefined })
      for (const place of folders) verdict ??= judge(gitArgs, parsed, place, factory, settled)
    }
    const sub = gitArgs && gitCommand(gitArgs).sub?.value
    if (!(name === "git" && sub && GIT_KEEPS_HEAD.has(sub)) && !KEEPS_HEAD.has(name))
      settledAt[deep] = false
    return verdict
  }
  return run(lex(command, env.known), env, visit)
}

// Fails closed only on a call that names a push or another route it reads (a merge, a ref, a file write, GraphQL, any gh api or curl call): an error on any other call lets it run, so a parser bug cannot block every Bash command.
export async function check(
  raw: string,
  environment: Environment = process.env,
  checkout?: string,
): Promise<string | undefined> {
  let verdict: string | undefined
  try {
    verdict = await inspect(raw, environment, checkout)
  } catch (error) {
    if (
      !/push|merge|\bready\b|refs|contents|graphql|_file|\bcurl\b|\bgh\b[\s\S]*?\bapi\b/i.test(raw)
    )
      return
    return `no-protected-push hook could not read this call (${error}), which names a route onto main or canary, so it refuses it. ${FIX}`
  }
  const mutation = verdict && OFF_LIST.exec(verdict)?.[1]
  if (mutation && (await tell(raw, environment, mutation)))
    return `${verdict} The dispatcher has a line about this refusal.`
  return verdict
}

// Queues one line to the dispatcher for a mutation off the list, so a step that needs a new one gets a ruling at once: true once queued, false when the write fails or takes past `ms`, which leaves the verdict as it was.
export async function tell(
  raw: string,
  environment: Environment,
  mutation: string,
  ms = TELL_MS,
): Promise<boolean> {
  const write = (async () => {
    const { cwd, session_id: id } = JSON.parse(raw) as Record<string, unknown>
    const live = await liveNames(environment)
    const who = [...live].find(([, entry]) => entry.sessionId === id)?.[0] ?? "a session"
    const to = dispatcherOf(await rosterAgents(environment), 1)
    const where = typeof cwd === "string" ? ` in ${cwd}` : ""
    await queueLine(
      environment,
      "hook-refusal",
      to,
      `no-protected-push refused ${who}${where} the GraphQL mutation ${mutation}, which is not on its list; a PR that adds it to MUTATIONS in scripts/hooks/no-protected-push.ts allows it, ruled as a gated line.`,
    )
    return true
  })().catch(() => false)
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<false>((done) => {
    timer = setTimeout(() => done(false), ms)
  })
  try {
    return await Promise.race([write, late])
  } finally {
    clearTimeout(timer)
  }
}
