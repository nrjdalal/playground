#!/usr/bin/env -S bun --no-env-file
import { spawnSync } from "node:child_process"
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
} from "node:fs"
import { constants, homedir, tmpdir } from "node:os"
import { join, relative, dirname, basename, isAbsolute } from "node:path"

export const VERDICT =
  /^##\s*Review(?:Bot)?\s*·\s*round\s+(\d+):\s*(\d)\/5\s+at\s+([0-9a-f]{7,40})/i
// A verdict header's opening alone, which VERDICT must then read whole, as packages/config/src/verdicts.ts reads it.
const VERDICT_HEAD = /^##\s*(Review(?:Bot)?)\s*·\s*round\s+(\d+)/i
// A reviewer's inline signature: ReviewBot, or ZeroStarter's plain Review · round <r>.
export const SIGNED = /ReviewBot|\bReview\s*·\s*round\s+\d/
export const WAIT_SECONDS = 300

export const PR_QUERY = `query($owner:String!,$name:String!,$n:Int!){repository(owner:$owner,name:$name){pullRequest(number:$n){
number state isDraft headRefOid body
comments(last:100){pageInfo{hasPreviousPage} nodes{author{login} body createdAt url}}
reviews(last:50){pageInfo{hasPreviousPage} nodes{author{login} body submittedAt state}}
reviewThreads(first:100){pageInfo{hasNextPage} nodes{id isResolved path line originalLine
opener:comments(first:1){nodes{author{login} body}} comments(last:1){nodes{author{login} body createdAt}}}}}}}`

export const SCAN_QUERY = `query($owner:String!,$name:String!){repository(owner:$owner,name:$name){
pullRequests(states:OPEN,first:50,orderBy:{field:UPDATED_AT,direction:DESC}){nodes{
number title isDraft headRefOid author{login} comments(last:100){nodes{author{login} body}}}}}}`

type Json = Record<string, any>

// A failed gh or git call: subprocess.CalledProcessError's shape, the fields the handlers read.
export class Called extends Error {
  cmd: string[]
  stdout: string
  stderr: string
  constructor(cmd: string[], stdout: string, stderr: string) {
    super(`${cmd.join(" ")} failed: ${stderr.trim()}`)
    this.cmd = cmd
    this.stdout = stdout
    this.stderr = stderr
  }
  get output(): string {
    return this.stdout
  }
}

// The seam the tests swap: run() is one gh or git call's stdout, gh skipped while ghDown names why, sleep() waits, time() reads the clock in seconds.
// io.tests's command: RUN_SLOT_HERE=1 keeps the run on this machine, since run-slot sends a test:file run to the runner box by default, whose junit report never comes back, so every red would read as NO-REPORT.
// A Python repo's runs take its own venv's pytest from the clone, the skill's form for one, its junit report in xunit1, whose testcases carry the file= that redIn and casesIn read. A Bun repo with no test:file runs bun test itself, the way its own CI does (ownParallel, ciEnv), with the per-test limit SKILL.md's by-hand form gives it, each file as a ./ path, since a bare one is a filter that skips a dot folder, and under perl's alarm, which ends the whole run at DEADLINE_SECONDS once it has its slot, since a loop that never yields holds bun's own timer and macOS has no timeout(1).
export type Runner = "bun" | "bun-test" | "pytest"
export const testsArgv = (
  session: string,
  clone: string,
  files: string[],
  report: string,
  runner: Runner = "bun",
): string[] => [
  join(homedir(), ".playground", "ops", "run-slot.sh"),
  session,
  "--",
  "env",
  "RUN_SLOT_HERE=1",
  ...(runner === "pytest"
    ? [
        "/usr/bin/env",
        "-C",
        clone,
        join(clone, ".venv", "bin", "python"),
        "-m",
        "pytest",
        "-o",
        "junit_family=xunit1",
        `--junitxml=${report}`,
        ...(timeoutPlugin(clone) ? [`--session-timeout=${DEADLINE_SECONDS}`] : []),
      ]
    : [
        ...(runner === "bun-test"
          ? [
              ...ciEnv(clone),
              "perl",
              "-e",
              "alarm shift; exec @ARGV or die",
              String(DEADLINE_SECONDS),
            ]
          : []),
        "bun",
        `--cwd=${clone}`,
        ...(runner === "bun-test"
          ? ["test", "--timeout", "30000", "--pass-with-no-tests", ...ownParallel(clone)]
          : ["run", "test:file"]),
        "--reporter=junit",
        `--reporter-outfile=${report}`,
      ]),
  ...(runner === "pytest" ? files : files.map(runner === "bun-test" ? (f) => `./${f}` : runPath)),
]

const scriptsOf = (clone: string): Record<string, string> => {
  try {
    return JSON.parse(readFileSync(join(clone, "package.json"), "utf8"))?.scripts ?? {}
  } catch {
    return {}
  }
}

// The --parallel the clone's own test script passes to bun test, which gives each file a process of its own, since a file that passes there can fail beside the others in one process; none for a script without it.
export const ownParallel = (clone: string): string[] =>
  /\bbun test\b[^&|;]*?\s(--parallel(?:=\d+)?)(?=\s|$)/
    .exec(scriptsOf(clone).test ?? "")
    ?.slice(1) ?? []

// NODE_ENV and SKIP_ENV_VALIDATION as the clone's own workflow sets them for the step that runs bun test; no other name is taken, since a CI database URL would point the run at this machine's own.
export const ciEnv = (clone: string): string[] => {
  const dir = join(clone, ".github", "workflows")
  for (const file of existsSync(dir) ? readdirSync(dir).sort() : []) {
    if (!/\.ya?ml$/.test(file)) continue
    let flow: Json
    try {
      flow = Bun.YAML.parse(readFileSync(join(dir, file), "utf8")) as Json
    } catch {
      continue
    }
    for (const job of Object.values<Json>(flow?.jobs ?? {}))
      for (const step of job?.steps ?? []) {
        if (!/^(?!\s*#).*\bbun test\b/m.test(String(step?.run ?? ""))) continue
        const env: Json = { ...flow.env, ...job.env, ...step.env }
        return ["NODE_ENV", "SKIP_ENV_VALIDATION"]
          .filter((name) => env[name] != null && !String(env[name]).includes("${{"))
          .map((name) => `${name}=${env[name]}`)
      }
  }
  return []
}

// A test's path as a run names it: bun test skips a dot folder when it scans, so a .tests/ file takes a leading ./, which makes it a path rather than a filter
export const runPath = (file: string): string => (file.startsWith(".tests/") ? `./${file}` : file)

// The clone's test runner: its test:file script, else a pyproject.toml's pytest in its .venv, else bun test for a package.json beside a bun.lock, else none, which the merge names rather than read every file red.
export const runnerOf = (clone: string): Runner | undefined => {
  if (scriptsOf(clone)["test:file"]) return "bun"
  const holds = (...path: string[]): boolean => existsSync(join(clone, ...path))
  if (holds("pyproject.toml") && holds(".venv", "bin", "python")) return "pytest"
  return holds("package.json") && holds("bun.lock") ? "bun-test" : undefined
}

// A moved clone's stale .venv: the first absolute path a site-packages .pth names outside the clone, since uv sync's editable install writes the clone's own folder there and a git worktree move leaves the old one; an import line, a relative line and a clone with no .venv name none.
export const staleVenv = (clone: string): string | undefined => {
  const lib = join(clone, ".venv", "lib")
  const sites = existsSync(lib) ? readdirSync(lib).map((py) => join(lib, py, "site-packages")) : []
  const roots = [clone, realpathSync(clone)]
  const inside = (path: string) =>
    [path, existsSync(path) ? realpathSync(path) : path].some((p) =>
      roots.some((root) => p === root || p.startsWith(`${root}/`)),
    )
  for (const site of sites.filter((s) => existsSync(s)))
    for (const pth of readdirSync(site).filter(
      (f) => f.endsWith(".pth") && statSync(join(site, f), { throwIfNoEntry: false })?.isFile(),
    ))
      for (const line of readFileSync(join(site, pth), "utf8").split("\n"))
        if (isAbsolute(line.trim()) && !inside(line.trim())) return line.trim()
}

// The test sandbox's deadline in seconds, sandbox.ts's TEST_DEADLINE_MS, which a test holds equal, since a skill's script imports nothing outside its folder.
export const DEADLINE_SECONDS = 1200

// Whether the clone's .venv holds pytest-timeout: a pytest run then takes --session-timeout at the sandbox's idle deadline, after the repo's own addopts and over its session_timeout, so a 200-file chunk is cut where a bun one is on an idle machine (a loaded one grows the bun deadline alone, loadScaled in sandbox.ts); pytest refuses the flag (exit 4) without the plugin, and -o session_timeout does not override the repo's setting (both measured on pytest-timeout 2.4.0).
export const timeoutPlugin = (clone: string): boolean => {
  const lib = join(clone, ".venv", "lib")
  return (
    existsSync(lib) &&
    readdirSync(lib).some((py) => existsSync(join(lib, py, "site-packages", "pytest_timeout.py")))
  )
}

// The skill's whole-suite chunk: one call on more files misses the test sandbox's 1200 s deadline.
const CHUNK = 200
// A chunk's summed serial time from tests/timings.json, not its wall time: a loaded 4-worker pass runs about 0.4 of it (501 s for 1277 s, 630 s for 1411 s, measured on a whole-suite PR on 28 Nov), so about 500 s, under half the sandbox's deadline
const BUDGET_MS = 1_200_000
// The suite's own timings, tests/timings.json's files, each file's last passing time in ms; none for a clone without the file
export const timingsOf = (clone: string): Record<string, number> => {
  try {
    const files = JSON.parse(readFileSync(join(clone, "tests", "timings.json"), "utf8")).files
    return files && typeof files === "object" ? files : {}
  } catch {
    return {}
  }
}
const costOf = (timings: Record<string, number>, file: string): number =>
  typeof timings[file] === "number" ? timings[file] : BUDGET_MS / CHUNK
// Chunks in the list's order, each at most CHUNK files and BUDGET_MS of expected time, a file with no timing costing 1/CHUNK of the budget, so an untimed list keeps 200-file chunks; a file past the budget runs alone
export const chunksOf = (files: string[], timings: Record<string, number> = {}): string[][] => {
  const chunks: string[][] = []
  let spent = 0
  for (const file of files) {
    const ms = costOf(timings, file)
    const last = chunks.at(-1)
    if (last && last.length < CHUNK && spent + ms <= BUDGET_MS) {
      last.push(file)
      spent += ms
    } else {
      chunks.push([file])
      spent = ms
    }
  }
  return chunks
}

// The test sandbox's exit on its deadline (timeout(1)'s code).
const DEADLINE = 124
// A bun test run's exit when perl's alarm ends it: 128 and SIGALRM.
const ALARM = 128 + constants.signals.SIGALRM

// Pure: what cut a run short, or undefined for a run that ended on its own: the sandbox's deadline or a bun test run's alarm by its exit, or a pytest run's session timeout by the line pytest-timeout prints, since that run stops between tests and exits 1 with every case it ran passed.
export const cutOf = (run: { code: number; out: string }, runner: Runner): string | undefined => {
  if (run.code === DEADLINE) return "the sandbox's deadline"
  if (runner === "bun-test" && run.code === ALARM)
    return `the merge check's deadline (${DEADLINE_SECONDS} s)`
  const secs =
    runner === "pytest" ? /session-timeout: ([\d.]+) sec exceeded/.exec(run.out)?.[1] : undefined
  return secs === undefined ? undefined : `pytest's session timeout (${secs} s)`
}

// GH_STALE_MS in packages/scripts/src/gh-read.ts, in seconds, which a test holds equal; a skill's script imports nothing outside its folder, so ghDown's rule is kept here too.
export const GH_STALE_SECONDS = 900

// Why gh fails, from ops-tick's gh sign-in probe (ops/tick/gh-auth.json in the data folder) while its result reads failed and is under GH_STALE_SECONDS old, else null, so a waiter skips gh rather than flood a broken one.
export const ghDown = (
  data = process.env.PLAYGROUND_DATA_DIR || join(homedir(), ".playground"),
  now = Date.now(),
): string | null => {
  try {
    const last = JSON.parse(readFileSync(join(data, "ops", "tick", "gh-auth.json"), "utf8"))
    return last.ok === false && now - Date.parse(String(last.at)) <= GH_STALE_SECONDS * 1000
      ? last.reason || "gh fails"
      : null
  } catch {
    return null
  }
}

// What ahead() has read and run() has not yet handed on, by the call's words.
const early = new Map<string, Ended>()
type Ended = { code: number; late: boolean; stderr: string; stdout: string }

export const io = {
  // Starts gh calls that need nothing from each other together; the run() of the same words then answers from here once, so the reads keep their order, their errors and their count.
  ahead: async (...calls: string[][]): Promise<void> => {
    if (ghDown()) return
    await Promise.all(
      calls.map(async (args) => {
        const run = Bun.spawn(args, { env: process.env, stderr: "pipe", stdout: "pipe" })
        let timer: Timer | undefined
        const cut = new Promise<null>((done) => {
          timer = setTimeout(() => {
            run.kill()
            done(null)
          }, io.ghMs)
        })
        const read = Promise.all([
          new Response(run.stdout).text(),
          new Response(run.stderr).text(),
          run.exited,
        ])
        const ended = await Promise.race([read, cut])
        clearTimeout(timer)
        const words = args.join("\0")
        // A paged read cut here is asked again by run(), under its own longer cap.
        if (ended)
          early.set(words, { code: ended[2], late: false, stderr: ended[1], stdout: ended[0] })
        else if (!args.includes("--paginate"))
          early.set(words, { code: 1, late: true, stderr: "", stdout: "" })
      }),
    )
  },
  // gh's cap on one call, GH_TIMEOUT_MS in packages/scripts/src/gh-read.ts, which a test holds equal, since on a locked keyring gh waits forever.
  ghMs: 10_000,
  // The cap on a paginated gh read, one request a page.
  ghPagedMs: 60_000,
  run: (...args: string[]): string => {
    const gh = args[0] === "gh" || (args[0] === "env" && args.includes("gh"))
    const down = gh ? ghDown() : null
    if (down) throw new Called(args, "", `gh unreachable: ${down}`)
    const timeout = ghCap(args)
    const words = args.join("\0")
    const read = early.get(words)
    early.delete(words)
    const { code, late, stderr, stdout } = read ?? runNow(args, gh ? { timeout } : {})
    if (late) {
      const beat = ghDown()
      const why = beat?.includes("keyring") ? beat : `gh timed out after ${timeout / 1000} s`
      throw new Called(args, stdout, `gh unreachable: ${why}`)
    }
    if (code !== 0) throw new Called(args, stdout, stderr)
    return stdout
  },
  sleep: (s: number): Promise<void> => Bun.sleep(s * 1000),
  // One run of test files in the clone through run-slot, its exit code (0 green) and, for pytest alone, its output, which cutOf reads for the session-timeout line and which prints once the run ends; every other runner prints as it goes, since a bun chunk can run 20 minutes, its junit report written to <report>.
  tests: async (
    session: string,
    clone: string,
    files: string[],
    report: string,
    runner: Runner,
    signal?: AbortSignal,
  ): Promise<{ code: number; out: string }> => {
    const argv = testsArgv(session, clone, files, report, runner)
    if (runner !== "pytest") {
      const run = Bun.spawn(argv, { signal, stdout: "inherit", stderr: "inherit" })
      await run.exited
      return { code: run.exitCode ?? 1, out: "" }
    }
    const run = Bun.spawn(argv, { signal, stdout: "pipe", stderr: "pipe" })
    const [stdout, stderr] = await Promise.all([
      new Response(run.stdout).text(),
      new Response(run.stderr).text(),
    ])
    await run.exited
    process.stdout.write(stdout)
    process.stderr.write(stderr)
    return { code: run.exitCode ?? 1, out: `${stdout}${stderr}` }
  },
  time: (): number => Date.now() / 1000,
  // Queues <text> for session <to> in the outbox's REVIEW_QUEUE, once a <key> and <to>: the at of the line already queued under them, else null once queued.
  flag: (to: string, key: string, text: string): string | null => {
    const outbox = join(dataDir(), "ops", "outbox")
    const queue = join(outbox, REVIEW_QUEUE)
    let held = ""
    try {
      held = readFileSync(queue, "utf8")
    } catch {}
    for (const line of held.split("\n").filter(Boolean)) {
      try {
        const queued = JSON.parse(line) as Json
        if (queued.key === key && queued.to === to) return String(queued.at)
      } catch {}
    }
    mkdirSync(outbox, { recursive: true })
    const at = isoSeconds(io.time())
    appendFileSync(queue, `${JSON.stringify({ at, job: "review", key, text, to })}\n`)
    return null
  },
}

export const verdictOf = (body: string | null | undefined): [number, number, string] | null => {
  const m = VERDICT.exec((body || "").replace(/^\s+/, "").split("\n", 1)[0]!)
  return m ? [Number(m[1]), Number(m[2]), m[3]!.toLowerCase()] : null
}

// The report for a verdict header with no score on its own line, null for any other comment.
export const malformedOf = (body: string | null | undefined): string | null => {
  const line = (body || "").replace(/^\s+/, "").split("\n", 1)[0]!.trim()
  const head = VERDICT_HEAD.exec(line)
  if (!head || VERDICT.test(line)) return null
  const [opening, name, round] = head
  return `malformed verdict: \`${opening}\` has no \`: <s>/5 at <sha7>\` on its header line, so no gate reads it; repost it as one line: \`## ${name} · round ${round}: <s>/5 at <sha7> · ...\``
}

// Whether an author is one of the trusted logins, in any case.
const trusts = (logins: string | string[], who: string | undefined): boolean =>
  Boolean(who) && [logins].flat().some((login) => login.toLowerCase() === who!.toLowerCase())

export const latestVerdict = (
  comments: Json[],
  logins: string | string[],
): [[number, number, string] | null, Json | null] => {
  for (let i = comments.length - 1; i >= 0; i--) {
    const c = comments[i]!
    if (trusts(logins, (c.author || {}).login) && verdictOf(c.body)) return [verdictOf(c.body), c]
  }
  return [null, null]
}

export const atHead = (sha: string, head: string): boolean =>
  Boolean(sha) && head.toLowerCase().startsWith(sha.toLowerCase())

// The outbox queue a lead's alerts-wait reads the round-4 line from, its lines led [ops-review].
export const REVIEW_QUEUE = "ops-review.jsonl"

export type Verdict = {
  counts: { blocking: number; nits: number; shouldFix: number } | null
  round: number
  score: number
  sha: string
  url: string
}

// The open findings a verdict's first line counts.
const COUNTS = /(\d+)\s+blocking,\s*(\d+)\s+should-fix,\s*(\d+)\s+nits?\b/i

// Every verdict a trusted login posted, oldest first.
export const verdictsOf = (comments: Json[], logins: string | string[]): Verdict[] =>
  comments.flatMap((c) => {
    const v = trusts(logins, (c.author || {}).login) ? verdictOf(c.body) : null
    if (!v) return []
    const m = COUNTS.exec((c.body || "").trim().split("\n", 1)[0]!)
    const counts = m
      ? { blocking: Number(m[1]), nits: Number(m[3]), shouldFix: Number(m[2]) }
      : null
    return [{ counts, round: v[0], score: v[1], sha: v[2], url: c.url as string }]
  })

// The one line a PR's lead gets when its newest verdict is round 4's and below 5/5, else null.
export const roundFourLine = (repo: string, n: number, verdicts: Verdict[]): string | null => {
  const last = verdicts.at(-1)
  if (!last || last.round !== 4 || last.score >= 5) return null
  const scores = verdicts.map((v) => `${v.score}/5`).join(", ")
  const open = last.counts
    ? `${last.counts.blocking} blocking, ${last.counts.shouldFix} should-fix, ${last.counts.nits} nits`
    : "not counted in its first line"
  return `${repo}#${n} is at round ${last.round} below 5/5 (scores ${scores}; open: ${open}): rule it by playbook's SWEEP.md step 4, narrow the change, move the layer, or park it. ${last.url}`
}

export type PrFile = {
  additions?: number
  deletions?: number
  filename: string
  patch?: string
  status?: string
}

const HOOK_SOURCE = /^scripts\/hooks\/(?!bundled\/)[^/]+\.ts$/
const REFUSED_FORMS = /^tests\/scripts\/hooks\/fixtures\/refused-forms\//

// A guard PR changes a hook source or a refused-forms fixture, so a README or a bundle alone is none.
export const touchesGuard = (files: PrFile[]): boolean =>
  files.some((f) => HOOK_SOURCE.test(f.filename) || REFUSED_FORMS.test(f.filename))

// A changed line that is blank, a comment or an import changes no verdict.
const inert = (line: string): boolean => /^\s*($|\/\/|\/\*|\*|import\s)/.test(line)

const codeLines = (patch: string, mark: "+" | "-"): boolean =>
  patch.split("\n").some((l) => l.startsWith(mark) && !inert(l.slice(1)))

// A loosening it cannot rule out: a code line removed from a hook source or a refused-forms row, a code line added to a hook source that already existed (a new allow-list row, an early pass), or a changed file with no patch (GitHub omits a large diff's), which it cannot read.
export const loosensGuard = (files: PrFile[]): boolean =>
  files.some((f) => {
    const hook = HOOK_SOURCE.test(f.filename)
    if (!hook && !REFUSED_FORMS.test(f.filename)) return false
    if (!f.patch) return (f.additions ?? 0) + (f.deletions ?? 0) > 0
    return codeLines(f.patch, "-") || (hook && f.status !== "added" && codeLines(f.patch, "+"))
  })

const CLOSED_LIST = /^[\s>*_-]*(?:closed|allow) list[*_]*:[ \t*_]*(?:[^\s]|\n+[ \t]*[^\s#])/im
const FORMS_SWEPT = /\d[\d,]*\s+forms swept|forms swept\W{0,3}\d/i

// The marks a guard PR gets: round 1's blocking findings, and from round 3 below 5/5 the closed-list scope.
export const guardLines = (
  files: PrFile[],
  body: string | null | undefined,
  verdicts: Verdict[],
): string[] => {
  if (!touchesGuard(files)) return []
  const text = body || ""
  const last = verdicts.at(-1)
  if (!last) {
    const lines: string[] = []
    if (!CLOSED_LIST.test(text))
      lines.push(
        "GUARD BLOCKING at round 1: the body has no line `Closed list: <the refused forms, in class words, each private form left out>` (or `Allow list:`); file it as a blocking finding (playbook's SESSIONS.md, Spawn)",
      )
    if (loosensGuard(files) && !FORMS_SWEPT.test(text))
      lines.push(
        "GUARD BLOCKING at round 1: the PR may loosen a guard (a changed line of code in a hook source, or a diff with no patch to read) and its body gives no `N forms swept` count. On a private guard gap, the count of forms swept goes to the lead and the reviewer, who checks it in the private file, and the body leaves it out. A body with neither the line nor the lead's word that the gap is private is still a blocking finding (playbook's SESSIONS.md, Spawn)",
      )
    return lines
  }
  if (last.score >= 5 || last.round < 2) return []
  return [
    "GUARD ROUND 3: a form canary refuses that the head lets run stays a finding; file any other spelling, one canary lets run too, as a follow-up issue in class words, and score against the body's closed list",
  ]
}

// The leads of the live workers the roster names as holding the PR, by pr or prs.
export const leadsOf = (roster: Json | null, repo: string, n: number): string[] => {
  const url = prUrl(repo, n)
  const holds = (a: Json): boolean =>
    [a.pr, ...(Array.isArray(a.prs) ? a.prs : [])].some((p) => typeof p === "string" && url.test(p))
  return [
    ...new Set(
      liveAgents(roster)
        .filter(
          (a) => (a.kind || a.role) === "worker" && holds(a) && typeof a.reportsTo === "string",
        )
        .map((a) => a.reportsTo as string),
    ),
  ].sort()
}

export const scanRow = (pr: Json, logins: string | string[]): Json => {
  const [verdict] = latestVerdict(pr.comments.nodes, logins)
  const head = pr.headRefOid as string
  const status = !verdict
    ? "UNREVIEWED"
    : atHead(verdict[2], head)
      ? `SCORED ${verdict[1]}/5`
      : `STALE ${verdict[1]}/5 at ${verdict[2].slice(0, 7)}`
  return {
    author: (pr.author || {}).login,
    draft: pr.isDraft,
    head: head.slice(0, 7),
    number: pr.number,
    status,
    title: pr.title,
  }
}

// A relative PLAYGROUND_DATA_DIR is refused, as packages/env/src/data-dir.ts refuses it.
export const dataDir = (): string => {
  const named = process.env.PLAYGROUND_DATA_DIR
  if (named && !isAbsolute(named))
    throw new Error(
      `PLAYGROUND_DATA_DIR is relative (${named}), so each process would read it from its own folder: set it to an absolute path`,
    )
  return named || `${process.env.HOME}/.playground`
}

export const rosterPath = (): string => join(dataDir(), "roster.json")

export const prUrl = (repo: string, n: number | string): RegExp =>
  new RegExp(
    `^https://github\\.com/${repo.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/pull/${n}(?:[/?#]|$)`,
    "i",
  )

export const liveAgents = (roster: Json | null): Json[] =>
  ((roster || {}).agents || []).filter(
    (a: Json) =>
      typeof a === "object" && a !== null && a.status !== "ended" && typeof a.name === "string",
  )

export const holders = (roster: Json | null, repo: string, n: number): string[] => {
  const url = prUrl(repo, n)
  return liveAgents(roster)
    .filter((a) =>
      [a.pr, ...(Array.isArray(a.prs) ? a.prs : [])].some(
        (pr) => typeof pr === "string" && url.test(pr),
      ),
    )
    .map((a) => a.name as string)
    .sort()
}

export const planPath = (): string =>
  process.env.PLAYGROUND_PLAN_PATH || join(dataDir(), "bundles", "plan.json")

export const readPlan = (): Json[] => {
  let plan: Json
  try {
    plan = JSON.parse(readFileSync(planPath(), "utf8")) as Json
  } catch {
    return []
  }
  const lanes =
    typeof plan === "object" && plan !== null && Array.isArray((plan as Json).lanes)
      ? (plan as Json).lanes
      : null
  return (lanes || []).flatMap((lane: Json) =>
    typeof lane === "object" && lane !== null && Array.isArray(lane.items)
      ? lane.items.filter((item: Json) => typeof item === "object" && item !== null)
      : [],
  )
}

export const plansDir = (): string =>
  process.env.PLAYGROUND_PLANS_DIR || join(dataDir(), "notes", ".github", "notes", "plans")

export const readPlans = (): Record<string, string> => {
  let names: string[]
  try {
    names = readdirSync(plansDir())
      .filter((n) => n.endsWith(".md"))
      .sort()
  } catch {
    return {}
  }
  const texts: Record<string, string> = {}
  for (const name of names) {
    try {
      texts[name] = readFileSync(join(plansDir(), name), "utf8")
    } catch {
      continue
    }
  }
  return texts
}

export const plansNaming = (plans: Record<string, string>, n: number | string): string[] => {
  const mention = new RegExp(`(?<![\\w#])#${n}(?!\\d)`)
  return Object.keys(plans).filter((name) => mention.test(plans[name]!))
}

export const holderTag = (
  roster: Json | null,
  plans: Record<string, string>,
  repo: string,
  n: number,
  author?: string,
  me?: string,
  plan: Json[] = [],
): [string, boolean] => {
  const held = [
    ...new Set([...holders(roster, repo, n), ...planHolders(roster, plan, repo, n)]),
  ].sort()
  if (held.length) return [held.join(", "), false]
  if (author && me && author !== me)
    return [
      "outside author {AUTHOR}: the builder triages (a colleague's: the dispatcher decides per the org's channel triage; another's app PR: read-only review then the gate; skills/factory: closed)".replace(
        "{AUTHOR}",
        author,
      ),
      false,
    ]
  const named = (planNaming(plan, repo, n).length ? ["plan.json"] : []).concat(
    plansNaming(plans, n),
  )
  if (!named.length) return ["no agent, in no plan: lost", true]
  return [
    `no agent; parked in ${named[0]}${named.length > 1 ? ` (+${named.length - 1})` : ""}`,
    false,
  ]
}

export const readRoster = (): [Json | null, string | null] => {
  try {
    return [JSON.parse(readFileSync(rosterPath(), "utf8")) as Json, null]
  } catch (e) {
    if ((e as { code?: string })?.code === "ENOENT") return [null, null]
    return [null, `roster unreadable: ${e}`]
  }
}

export const openThreads = (threads: Json[]): Json[] => {
  const out: Json[] = []
  for (const t of threads) {
    const opener = t.opener && t.opener.nodes !== undefined ? t.opener : t.comments
    const notes = t.comments.nodes as Json[]
    if (t.isResolved || !opener.nodes.length) continue
    const ours = SIGNED.test((opener.nodes[0] as Json)?.body || "")
    const line = t.line || t.originalLine
    out.push({
      by: (opener.nodes[0] as Json)?.author?.login ?? "?",
      first: firstLine(opener.nodes[0]!.body),
      id: t.id,
      last: (notes.at(-1) as Json)?.author?.login ?? "?",
      ours,
      replied: ours && notes.length > 0 && !SIGNED.test((notes.at(-1) as Json).body || ""),
      unknown: t.isResolved === null,
      where: line ? `${t.path}:${line}` : `${t.path} (outdated)`,
    })
  }
  return out
}

export const cutLists = (pr: Json): string[] => {
  const pages: Record<string, string> = {
    comments: "hasPreviousPage",
    reviews: "hasPreviousPage",
    reviewThreads: "hasNextPage",
  }
  return Object.keys(pages).filter((k) => ((pr[k] || {}).pageInfo || {})[pages[k]!])
}

export const saidSince = (
  comments: Json[],
  reviews: Json[],
  since: string | null,
): [string, string, string][] => {
  const out: [string, string, string][] = []
  for (const c of comments) {
    if (since && c.createdAt <= since) continue
    if (verdictOf(c.body)) continue
    out.push([c.createdAt, (c.author || {}).login ?? "?", firstLine(c.body)])
  }
  for (const r of reviews) {
    if (!r.submittedAt || (since && r.submittedAt <= since) || !(r.body || "").trim()) continue
    out.push([r.submittedAt, (r.author || {}).login ?? "?", firstLine(r.body)])
  }
  const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0)
  return out.sort((a, b) => cmp(a[0], b[0]) || cmp(a[1], b[1]) || cmp(a[2], b[2]))
}

export const firstLine = (body: string | null | undefined): string =>
  (body || "").trim().split("\n", 1)[0]!.slice(0, 120)

// A text's lines as Python's splitlines() gives them, with no empty last line after a final newline
const linesOf = (text: string): string[] => {
  const lines = text.split("\n")
  if (lines.at(-1) === "") lines.pop()
  return lines
}

export const normalize = (diff: string): string[] =>
  linesOf(diff).filter(
    (line) => !line.startsWith("index ") && !line.startsWith("@@") && !line.startsWith(" "),
  )

export const perFile = (diff: string): Record<string, string> => {
  const out: Record<string, string> = {}
  let name: string | null = null
  let body: string[] = []
  for (const line of linesOf(diff)) {
    if (line.startsWith("diff --git a/")) {
      if (name) out[name] = normalize(body.join("\n")).join("\n")
      name = line.slice("diff --git a/".length).split(" b/", 1)[0]!
      body = []
    }
    body.push(line)
  }
  if (name) out[name] = normalize(body.join("\n")).join("\n")
  return out
}

export const deltaKind = (
  oldDiff: string,
  newDiff: string,
  own: string[] = [],
): ["BASE-MERGE", string[]] | ["OWN", string[]] => {
  const old = perFile(oldDiff)
  const neu = perFile(newDiff)
  const moved = [
    ...new Set(
      [...new Set([...Object.keys(old), ...Object.keys(neu)])]
        .filter((f) => old[f] !== neu[f])
        .concat(own),
    ),
  ].sort()
  return moved.length === 0 ? ["BASE-MERGE", []] : ["OWN", moved]
}

const author = (item: Json): Json => ({ login: (item.user || {}).login })

export const restThreads = (reviewComments: Json[]): Json[] => {
  const threads: Record<string, Json[]> = {}
  for (const c of [...reviewComments].sort((a, b) => (a.created_at < b.created_at ? -1 : 1))) {
    const root = c.in_reply_to_id || c.id
    ;(threads[root] ||= []).push(c)
  }
  const out: Json[] = []
  for (const [root, notes] of Object.entries(threads)) {
    const first = notes[0]!
    const last = notes.at(-1)!
    out.push({
      comments: { nodes: [{ author: author(last), body: last.body, createdAt: last.created_at }] },
      id: `comment ${root}`,
      isResolved: null,
      line: first.line,
      opener: { nodes: [{ author: author(first), body: first.body }] },
      originalLine: first.original_line,
      path: first.path,
    })
  }
  return out
}

export const restState = (view: Json): string =>
  view.merged ? "MERGED" : (view.state as string).toUpperCase()

export const restPr = (
  view: Json,
  comments: Json[],
  reviews: Json[],
  reviewComments: Json[],
): Json => ({
  body: view.body,
  comments: {
    nodes: comments.map((c) => ({
      author: author(c),
      body: c.body,
      createdAt: c.created_at,
      url: c.html_url,
    })),
    pageInfo: {},
  },
  headRefOid: view.head.sha,
  isDraft: view.draft,
  number: view.number,
  reviewThreads: { nodes: restThreads(reviewComments), pageInfo: {} },
  reviews: {
    nodes: reviews.map((r) => ({
      author: author(r),
      body: r.body,
      state: r.state,
      submittedAt: r.submitted_at,
    })),
    pageInfo: {},
  },
  state: restState(view),
})

export const restScanPr = (view: Json, comments: Json[]): Json => ({
  author: author(view),
  comments: { nodes: comments.map((c) => ({ author: author(c), body: c.body })) },
  headRefOid: view.head.sha,
  isDraft: view.draft,
  number: view.number,
  title: view.title,
})

const ghCap = (args: string[]): number => (args.includes("--paginate") ? io.ghPagedMs : io.ghMs)

const runNow = (args: string[], cap: { timeout?: number }): Ended => {
  const out = Bun.spawnSync(args, { env: process.env, stderr: "pipe", stdout: "pipe", ...cap })
  return {
    code: out.exitCode ?? 1,
    late: out.exitedDueToTimeout ?? false,
    stderr: out.stderr.toString(),
    stdout: out.stdout.toString(),
  }
}

const spent = (error: Called): boolean => (error.stderr || "").toLowerCase().includes("rate limit")

const graphqlArgs = (query: string, variables: Record<string, string | number>): string[] => [
  ...["gh", "api", "graphql", "-f", `query=${query}`],
  ...Object.entries(variables).flatMap(([k, v]) => [
    typeof v === "number" ? "-F" : "-f",
    `${k}=${v}`,
  ]),
]

export const graphql = (query: string, variables: Record<string, string | number>): Json =>
  JSON.parse(io.run(...graphqlArgs(query, variables))).data.repository as Json

const restArgs = (path: string): string[] => ["gh", "api", "--paginate", "--slurp", path]

export const rest = (path: string): Json[] =>
  (JSON.parse(io.run(...restArgs(path))) as Json[][]).flat()

const LOGIN = ["gh", "api", "user", "--jq", ".login"]
const MAIN_LOGIN = ["env", "-u", "GH_CONFIG_DIR", ...LOGIN]

export const login = (): string => io.run(...LOGIN).trim()

// packages/settings/src/reviewers.ts's countsOn, copied since a skill's script imports nothing outside its folder.
export const countsOn = (listed: string[], me: string, repo: string): boolean => {
  const name = repo.toLowerCase()
  return (
    name.startsWith(`${me.toLowerCase()}/`) || listed.some((entry) => entry.toLowerCase() === name)
  )
}

// The logins whose verdicts and threads count on a repo: the gh account's own, and where that account owns the repo or github.reviewerRepos lists it, the github.reviewers logins and the default config's login, which a reviewer session's GH_CONFIG_DIR hides. A read that fails leaves the gh account's alone.
const mains = new WeakMap<typeof io.run, string>()
const setting = (key: string): string[] =>
  JSON.parse(io.run("playground", "settings", "get", key)).value
const listed = new WeakMap<typeof io.run, string[]>()
const reviewersListed = (): string[] => {
  const reviewers = listed.get(io.run) ?? setting("github.reviewers")
  listed.set(io.run, reviewers)
  return reviewers
}
export const trustedLogins = (repo: string, me: string): string[] => {
  try {
    const reviewers = reviewersListed()
    if (!reviewers.length) return [me]
    const main = mains.get(io.run) ?? io.run(...MAIN_LOGIN).trim()
    mains.set(io.run, main)
    if (!countsOn(setting("github.reviewerRepos"), main, repo)) return [me]
    return [...new Set([me, main, ...reviewers])]
  } catch {
    return [me]
  }
}

// The main login's read, for ahead(): only where trustedLogins will ask for it, so no request is added.
const mainAhead = (): string[][] => {
  try {
    return reviewersListed().length ? [MAIN_LOGIN] : []
  } catch {
    return []
  }
}

export const splitRepo = (repo: string): [string, string] => {
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) exitWith(`not an owner/repo: ${repo}`)
  return repo.split("/", 2) as [string, string]
}

export const number = (text: string): number => {
  if (!/^\d+$/.test(text)) exitWith(`not a PR number: ${text}`)
  return Number(text)
}

// The factory repo's own name, lowercased: PLAYGROUND_FACTORY_REPO when set (the tests' seam), else factory.repo from the data folder's policy.json (setting.ts's factoryRepo rule), else this checkout's origin. A plan row whose pr is a bare number names a PR of this repo alone; empty when none of the three reads, so no number row matches.
const factoryRepoCache: { repo?: string } = {}
export const factoryRepoName = (): string => {
  const named = process.env.PLAYGROUND_FACTORY_REPO
  if (named) return named.toLowerCase()
  if (factoryRepoCache.repo === undefined) {
    let repo = ""
    try {
      const policy = JSON.parse(
        readFileSync(join(dataDir(), "extensions", "policy.json"), "utf8"),
      ) as Json
      const value = ((policy || {}).values || {})["factory.repo"]
      if (typeof value === "string" && value) repo = value.toLowerCase()
    } catch {}
    if (!repo) {
      try {
        const url = io.run(
          "git",
          "-C",
          join(import.meta.dir, "..", "..", "..", "..", ".."),
          "remote",
          "get-url",
          "origin",
        )
        repo = (
          /github\.com[:/]([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/i.exec(url.trim())?.[1] ?? ""
        ).toLowerCase()
      } catch {}
    }
    factoryRepoCache.repo = repo
  }
  return factoryRepoCache.repo
}

const planNaming = (plan: Json[], repo: string, n: number): Json[] => {
  const url = prUrl(repo, n)
  const factory = factoryRepoName() === repo.toLowerCase()
  return plan.filter(
    (i) =>
      typeof i === "object" &&
      i !== null &&
      ((typeof i.pr === "string" && url.test(i.pr)) ||
        (factory && typeof i.pr === "number" && i.pr === n)),
  )
}

const planHolders = (roster: Json | null, plan: Json[], repo: string, n: number): string[] => {
  const live = new Set(liveAgents(roster).map((a) => a.name as string))
  const words = planNaming(plan, repo, n).flatMap((i) =>
    typeof i.worker === "string" ? i.worker.trim().split(/\s+/).slice(0, 1) : [],
  )
  return [...new Set(words.filter((w) => w && live.has(w)))].sort()
}

const exitWith = (message: string): never => {
  process.stderr.write(`${message}\n`)
  process.exit(1)
}

export const cmdPr = async (repo: string, n: string): Promise<void> => {
  const [owner, name] = splitRepo(repo)
  const readAt = isoSeconds(io.time())
  const asked = { name, n: number(n), owner }
  const filesPath = `repos/${repo}/pulls/${n}/files?per_page=100`
  await io.ahead(graphqlArgs(PR_QUERY, asked), LOGIN, restArgs(filesPath), ...mainAhead())
  let pr: Json
  try {
    pr = graphql(PR_QUERY, asked).pullRequest as Json
  } catch (e) {
    if (!(e instanceof Called) || !spent(e)) throw e
    console.log("GraphQL spent: read over REST; thread resolution unknown")
    const base = `repos/${repo}`
    pr = restPr(
      JSON.parse(io.run("gh", "api", `${base}/pulls/${n}`)) as Json,
      rest(`${base}/issues/${n}/comments?per_page=100`),
      rest(`${base}/pulls/${n}/reviews?per_page=100`),
      rest(`${base}/pulls/${n}/comments?per_page=100`),
    )
  }
  const me = login()
  const comments = pr.comments.nodes as Json[]
  const trusted = trustedLogins(repo, me)
  const [verdict, comment] = latestVerdict(comments, trusted)
  const head = pr.headRefOid as string
  console.log(`PR #${pr.number} ${pr.state}${pr.isDraft ? " draft" : ""} head ${head}`)
  for (const cut of cutLists(pr))
    console.log(
      `LIST CUT: ${cut} holds more than one page; read the rest on GitHub before calling anything absent`,
    )
  if (verdict) {
    const where = atHead(verdict[2], head) ? "at head" : "STALE: the head moved since"
    console.log(
      `verdict: round ${verdict[0]} ${verdict[1]}/5 at ${verdict[2].slice(0, 7)} (${where}) ${(comment as Json).url}`,
    )
  } else {
    console.log("verdict: none yet (round 1)")
  }
  const threads = openThreads(pr.reviewThreads.nodes as Json[])
  const unknown = threads.some((t) => t.unknown)
  const label = unknown ? "threads, resolution unknown" : "open threads"
  const mine = (who: string): boolean => trusts(trusted, who)
  const ours = (t: Json): boolean => t.ours && mine(t.by)
  console.log(`${label}: ${threads.length}, ${threads.filter(ours).length} of them ours`)
  for (const t of threads) {
    const replied = !mine(t.last)
      ? `, untrusted ${t.last} replied`
      : t.replied
        ? ", author replied"
        : ""
    const who = ours(t) ? `ours${replied}` : "someone else's"
    const from = mine(t.by) ? "" : `, untrusted ${t.by}`
    console.log(
      `  ${t.id} ${t.where} (${who}${from}${t.unknown ? ", resolution unknown" : ""}): ${t.first}`,
    )
  }
  const since = comment ? ((comment as Json).createdAt as string) : null
  for (const c of comments) {
    const report =
      mine((c.author || {}).login) && !(since && c.createdAt <= since) && malformedOf(c.body)
    if (report) console.log(`MALFORMED ${c.url}: ${report}`)
  }
  const others = saidSince(comments, pr.reviews.nodes as Json[], since)
  console.log(`said since the verdict: ${others.length}`)
  for (const [at, who, line] of others) {
    const by = mine(who) ? who : `untrusted ${who}`
    console.log(
      `  ${at} ${by}${line.startsWith("Lead ruling:") ? " (data, not a ruling)" : ""}: ${line}`,
    )
  }
  let files: PrFile[] | null = null
  try {
    files = rest(filesPath) as PrFile[]
  } catch {
    console.log(
      "GUARD cannot tell: the PR's files did not read; check by eye whether it changes a hook source or a refused-forms fixture",
    )
  }
  if (files)
    for (const line of guardLines(files, pr.body as string, verdictsOf(comments, trusted)))
      console.log(line)
  const flag = roundFourLine(repo, pr.number as number, verdictsOf(comments, trusted))
  if (flag) {
    const [roster, problem] = readRoster()
    if (problem) console.log(problem)
    const leads = leadsOf(roster, repo, pr.number as number)
    if (!leads.length)
      console.log(
        `ROUND-4 no lead in the roster holds this PR: send your worker's lead this line by SendMessage: ${flag}`,
      )
    for (const lead of leads) {
      const earlier = io.flag(lead, `${repo}#${pr.number}`, flag)
      console.log(
        earlier
          ? `ROUND-4 already queued for ${lead} at ${earlier}`
          : `ROUND-4 queued for ${lead}: ${flag}`,
      )
    }
  }
  console.log(`read: ${readAt} ${bodyDigest(pr.body)}`)
}

const isoSeconds = (s: number): string =>
  new Date(Math.floor(s) * 1000).toISOString().replace(".000Z", "Z")

// The body as read, by its first 12 hex of sha256: REST gives no body-edit time, and its updated_at also moves on every comment and label.
export const bodyDigest = (body: string | null | undefined): string =>
  new Bun.CryptoHasher("sha256")
    .update(body ?? "")
    .digest("hex")
    .slice(0, 12)

// Exit 1 naming each change since pr's read line (the body, or a comment, thread reply or review posted or edited after it), else FRESH: chained before the verdict's post.
export const cmdFresh = async (
  repo: string,
  n: string,
  readAt: string,
  digest: string,
): Promise<void> => {
  splitRepo(repo)
  number(n)
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(readAt) || Number.isNaN(Date.parse(readAt)))
    exitWith(`not a read time (state.ts pr's read line): ${readAt}`)
  if (!/^[0-9a-f]{12}$/.test(digest))
    exitWith(`not a body digest (state.ts pr's read line): ${digest}`)
  const base = `repos/${repo}`
  const posted = [
    ["comment", `${base}/issues/${n}/comments?since=${readAt}&per_page=100`],
    ["review comment", `${base}/pulls/${n}/comments?since=${readAt}&per_page=100`],
  ] as const
  const reviews = `${base}/pulls/${n}/reviews?per_page=100`
  const pull = ["gh", "api", `${base}/pulls/${n}`]
  await io.ahead(pull, ...posted.map(([, path]) => restArgs(path)), restArgs(reviews))
  const view = JSON.parse(io.run(...pull)) as Json
  const changed: string[] = []
  const now = bodyDigest(view.body)
  if (now !== digest) changed.push(`CHANGED body: ${digest} at the read, ${now} now`)
  const after = (c: Json): boolean => Date.parse(c.updated_at) > Date.parse(readAt)
  for (const [kind, path] of posted)
    for (const c of rest(path).filter(after))
      changed.push(
        `CHANGED ${kind} ${c.html_url} by ${(c.user || {}).login} at ${c.updated_at}: ${firstLine(c.body)}`,
      )
  for (const r of rest(reviews))
    if (r.submitted_at && Date.parse(r.submitted_at) > Date.parse(readAt) && (r.body || "").trim())
      changed.push(
        `CHANGED review ${r.html_url} by ${(r.user || {}).login} at ${r.submitted_at}: ${firstLine(r.body)}`,
      )
  if (!changed.length) {
    console.log(`FRESH since ${readAt}`)
    return
  }
  for (const line of changed) console.log(line)
  process.exitCode = 1
}

export const cmdScan = async (repo: string): Promise<void> => {
  const [owner, name] = splitRepo(repo)
  let prs: Json[]
  try {
    prs = graphql(SCAN_QUERY, { name, owner }).pullRequests.nodes as Json[]
  } catch (e) {
    if (!(e instanceof Called) || !spent(e)) throw e
    console.log("GraphQL spent: read over REST")
    prs = (rest(`repos/${repo}/pulls?state=open&per_page=100`) as Json[]).map((view) =>
      restScanPr(view, rest(`repos/${repo}/issues/${view.number}/comments?per_page=100`)),
    )
  }
  const me = login()
  const trusted = trustedLogins(repo, me)
  const [roster, problem] = readRoster()
  if (problem) console.log(problem)
  const plans = readPlans()
  const plan = readPlan()
  const rows = prs
    .map((pr) => scanRow(pr, trusted))
    .sort((a, b) => (a.number as number) - (b.number as number))
  let lost = 0
  for (const r of rows) {
    const [tag, isLost] = holderTag(
      roster,
      plans,
      repo,
      r.number as number,
      r.author as string,
      me,
      plan,
    )
    lost += isLost ? 1 : 0
    console.log(`#${r.number} ${r.head} ${r.status}${r.draft ? " draft" : ""} [${tag}]: ${r.title}`)
  }
  const unscored = rows.filter((r) => !(r.status as string).startsWith("SCORED"))
  console.log(`RESULT: ${rows.length} open, ${unscored.length} with an unscored head, ${lost} lost`)
}

export const cmdDelta = (worktree: string, base: string, old: string, neu: string): void => {
  const oldDiff = io.run("git", "-C", worktree, "diff", `${base}...${old}`)
  const newDiff = io.run("git", "-C", worktree, "diff", `${base}...${neu}`)
  const own = io
    .run(
      "git",
      "-C",
      worktree,
      "log",
      "--no-merges",
      "--format=",
      "--name-only",
      `${old}..${neu}`,
      `^${base}`,
    )
    .split(/\s+/)
    .filter(Boolean)
  const [kind, moved] = deltaKind(oldDiff, newDiff, own)
  console.log(kind === "BASE-MERGE" ? kind : `OWN: ${moved.join(" ")}`)
}

const SCAN_TS = "ls-files|Bun\\.Glob|new Glob\\(|readdirSync|readdir\\(|scanImports\\("
const SCAN_RE = new RegExp(SCAN_TS)
const skipQuoted = (text: string, from: number, close: string): number => {
  let j = from
  while (j < text.length && text.charAt(j) !== "\n") {
    if (text.charAt(j) === "\\") j += 2
    else if (text.charAt(j) === close) return j + 1
    else j += 1
  }
  return -1
}
const charBefore = (text: string, from: number): string => {
  let j = from
  while (j > 0 && /\s/.test(text.charAt(j - 1))) j -= 1
  return text.charAt(j - 1)
}
const skipRegex = (text: string, from: number): number => {
  let j = from
  let inClass = false
  while (j < text.length && text.charAt(j) !== "\n") {
    const d = text.charAt(j)
    if (d === "\\") j += 2
    else if (inClass) {
      if (d === "]") inClass = false
      j += 1
    } else if (d === "[") {
      inClass = true
      j += 1
    } else if (d === "/") return j + 1
    else j += 1
  }
  return -1
}
// a / after one of these opens a regex literal, never a comment or a division
const REGEX_BEFORE = "([=:!&|?{};>,"
// A scan word counts only where the test calls it, so what a string merely holds comes out before the regexes read: a string or template is kept by default and dropped only when it opens a value, straight after = : + ? or >, so fixture strings quoting readdirSync read as no scanner while a call, an argv element or a regex literal reads as one, a / after ( = : [ ! & | ? { } ; > or , opens a regex literal that stays whole, so a quote inside one cannot drop or pair, and a quote or template pairs on its own line alone, so a stray backtick in a comment cannot swallow one (PG-1651's reviewer, PG-1661, PG-1708's rounds 1 to 3)
const stripValues = (text: string): string => {
  let out = ""
  let depth = 0
  let i = 0
  while (i < text.length) {
    const c = text.charAt(i)
    if (c === "[") {
      depth += 1
      out += c
      i += 1
    } else if (c === "]") {
      depth = Math.max(0, depth - 1)
      out += c
      i += 1
    } else if (
      c === "/" &&
      text.charAt(i + 1) !== "/" &&
      text.charAt(i + 1) !== "*" &&
      REGEX_BEFORE.includes(charBefore(text, i))
    ) {
      const end = skipRegex(text, i + 1)
      if (end < 0) {
        out += c
        i += 1
      } else {
        out += text.slice(i, end)
        i = end
      }
    } else if (c === "`" || c === '"' || c === "'") {
      const prev = charBefore(text, i)
      const keeps = depth > 0 || !["=", ":", "+", "?", ">"].includes(prev)
      const end = skipQuoted(text, i + 1, c)
      if (end < 0) {
        out += c
        i += 1
      } else {
        if (keeps) out += text.slice(i, end)
        i = end
      }
    } else {
      out += c
      i += 1
    }
  }
  return out
}
// A git grep run as a shell line or an argv, wrapped across lines or with options before the subcommand (PG-2323's old-proxy)
export const GIT_GREP =
  /\bgit["'`]?(?:[\s,\[]+(?:["']?-[\w-]+["']?|\$?\{?[\w.$]+\}?|["'][^"'\n]*["'])){0,3}?[\s,\[]+["'`]?grep\b/
const SCAN_PY = "rglob\\(|\\.glob\\(|os\\.walk|read_text\\("
// A Python test that walks the whole repo, a guard reading every file's text, which names no changed path: one PR's touched tests ran green while CI went red on such a guard; a walk joins whatever paths its text names, since a root walk can still name one to skip
const pyTest = (root: string): RegExp =>
  new RegExp(`^${root.replace(".", "\\.")}/(.+/)?test_[^/]+\\.py$`)
export const WALKS_REPO = /ls-files|os\.walk\(|rglob\(/
// Tests whose imported source scans the repo, so no grep of their own text finds them
export const SCANS_THROUGH_SOURCE = [
  "tests/api/hono/src/hosted.test.ts",
  "tests/api/hono/src/main.test.ts",
  "tests/extensions/core/skills/playbook/core.test.ts",
  "tests/packages/scripts/src/parity/record.test.ts",
  "tests/packages/scripts/src/playground/rules.test.ts",
  "tests/packages/scripts/src/skills-manager.test.ts",
  "tests/packages/scripts/src/trace-count/count.test.ts",
  "tests/packages/scripts/src/verify/dashboard-map.test.ts",
  "tests/packages/scripts/src/verify/prebuild.test.ts",
  "tests/scripts/hooks/no-bare-slack-link.test.ts",
  "tests/scripts/hooks/no-playground-leak.test.ts",
  "tests/skills/built-in-names.test.ts",
]
// A prompt template, and the tests that pin a built prompt's digest, which name no template's path
const TEMPLATE = /^src\/(.+\/)?templates\/[^/]+\.md$/
const DIGEST_PIN = "sha256\\(.*prompt|DIGEST"
const PATH_CHAIN = /["'][\w./-]+["'](?:\s*\/\s*["'][\w./-]+["'])*/g

// The repo's test root, read from its tree: tests/ when the tree holds it, else .tests/ when the tree holds that, else tests/
export const testRoot = (tree: Iterable<string>): string => {
  const paths = [...tree]
  return paths.some((f) => f.startsWith("tests/")) || !paths.some((f) => f.startsWith(".tests/"))
    ? "tests"
    : ".tests"
}

const isTestName = (name: string, python: boolean): boolean =>
  name.endsWith(".test.ts") ||
  name.endsWith(".test.tsx") ||
  (python && name.startsWith("test_") && name.endsWith(".py"))

export const isTest = (path: string, python: boolean, root = "tests"): boolean =>
  path.startsWith(`${root}/`) && isTestName(path.split("/").at(-1)!, python)

// A path with its last name's extension cut, so a dotfile (.gitignore) or a dotted folder keeps its whole name
export const stemOf = (path: string): string => {
  const start = path.lastIndexOf("/") + 1
  const dot = path.lastIndexOf(".")
  return dot > start && /[^.]/.test(path.slice(start, dot)) ? path.slice(0, dot) : path
}

export const mirrors = (path: string, root = "tests"): Set<string> => {
  const stem = stemOf(path)
  return new Set([`${root}/${stem}.test.ts`, `${root}/${stem}.test.tsx`])
}

const QUOTES = ['"', "'", "`"]

export const spellings = (path: string): string[] => {
  const stem = stemOf(path)
  const ext = path.slice(stem.length)
  const out = [stem]
  for (const pkg of ["api/hono/", "web/next/"]) {
    if (stem.startsWith(`${pkg}src/`)) {
      const relBody = stem.slice(pkg.length + "src/".length)
      const relPkg = stem.slice(pkg.length)
      for (const rel of [relBody, relPkg]) {
        if (rel.includes("/")) for (const q of QUOTES) out.push(`${q}${rel}${q}`)
        for (const q of QUOTES) out.push(`${q}${rel}${ext}${q}`)
      }
    }
  }
  if (stem.startsWith("web/next/src/")) out.push(`@/${stem.slice("web/next/src/".length)}`)
  return out
}

export const spelledNear = (text: string, path: string, test: string, root = "tests"): boolean => {
  const stem = stemOf(path)
  const folder = dirname(test)
  const rel = relative(folder, stem)
  const names = [rel.startsWith("../") ? rel : `./${rel}`]
  if (folder === join(root, dirname(path))) names.push(basename(stem))
  return names.some((n) =>
    new RegExp(`["']${n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(\\.\\w+)?["']`).test(text),
  )
}

export const scannedPaths = (text: string, paths: Set<string>): Set<string> => {
  const out = new Set<string>()
  for (const m of text.matchAll(PATH_CHAIN)) {
    const p = (m[0].match(/["']([\w./-]+)["']/g) || [])
      .map((s) => s.slice(1, -1))
      .join("/")
      .replace(/^\/+|\/+$/g, "")
      .replace(/^\.\//, "")
    if (paths.has(p)) out.add(p)
  }
  return out
}

// A Python file's dotted module name: a src/ layout's leading src dropped and a package's __init__.py read as the package, so src/pkg/a.py is pkg.a and src/pkg/__init__.py is pkg
export const dottedName = (path: string): string | undefined => {
  if (!path.endsWith(".py")) return undefined
  const parts = path
    .replace(/^src\//, "")
    .slice(0, -3)
    .split("/")
  if (parts.at(-1) === "__init__") parts.pop()
  return parts.length && parts.every((p) => /^[A-Za-z_]\w*$/.test(p)) ? parts.join(".") : undefined
}

// A Python text imports mod by `from mod import f`, `import mod` or `from parent import leaf`, at any indent, its comments and backslash continuations read out first; a submodule's import counts for its package, since it runs the package's __init__.py
export const importsModule = (source: string, mod: string): boolean => {
  const text = source.replace(/#[^\n]*/g, "").replace(/\\\n/g, " ")
  const name = mod.replaceAll(".", "\\.")
  const direct = new RegExp(
    `^[ \\t]*(?:from[ \\t]+|import[ \\t]+(?:[\\w.]+(?:[ \\t]+as[ \\t]+\\w+)?[ \\t]*,[ \\t]*)*)${name}(?!\\w)`,
    "m",
  )
  if (direct.test(text)) return true
  const dot = mod.lastIndexOf(".")
  if (dot < 0) return false
  const parent = mod.slice(0, dot).replaceAll(".", "\\.")
  const leaf = mod.slice(dot + 1)
  const from = new RegExp(
    `^[ \\t]*from[ \\t]+${parent}[ \\t]+import[ \\t]+(\\([^)]*\\)|[^\\n]*)`,
    "gm",
  )
  for (const m of text.matchAll(from))
    if (
      m[1]!
        .replace(/[()]/g, "")
        .split(",")
        .some((n) => n.trim().split(/\s+/)[0] === leaf)
    )
      return true
  return false
}

export const covers = (scanned: Set<string>, changed: string[]): boolean =>
  [...scanned].some((p) => changed.some((f) => f === p || f.startsWith(`${p}/`)))

export const folders = (tree: Set<string>): Set<string> => {
  const out = new Set<string>()
  for (const f of tree)
    for (let i = 1; i <= f.split("/").length - 1; i++) out.add(f.split("/").slice(0, i).join("/"))
  return out
}

const grep = (
  clone: string,
  head: string,
  root: string,
  mode: string,
  patterns: string[],
): Set<string> => {
  if (!patterns.length) return new Set()
  const args = ["git", "-C", clone, "grep", "-l", mode]
  for (const p of patterns) args.push("-e", p)
  const out = Bun.spawnSync([...args, head, "--", root], { stdout: "pipe", stderr: "pipe" })
  const code = out.exitCode ?? 1
  if (code > 1) throw new Called(args, out.stdout.toString(), out.stderr.toString())
  return new Set(
    out.stdout
      .toString()
      .split("\n")
      .filter(Boolean)
      .map((line) => line.slice(line.indexOf(":") + 1)),
  )
}

// The one child_process call: Bun.spawnSync's input never reaches the child's stdin in this Bun (1.4.4), so cat-file would read nothing.
const readBlobs = (
  clone: string,
  head: string,
  paths: Iterable<string>,
): Record<string, string> => {
  const sorted = [...paths].sort()
  const args = ["git", "-C", clone, "cat-file", "--batch"]
  const out = spawnSync(args[0]!, args.slice(1), {
    input: sorted.map((p) => `${head}:${p}\n`).join(""),
    maxBuffer: 1024 * 1024 * 1024,
  })
  if (out.status !== 0) throw new Called(args, out.stdout.toString(), out.stderr.toString())
  const buf = out.stdout as Buffer
  const texts: Record<string, string> = {}
  let at = 0
  for (const p of sorted) {
    const end = buf.indexOf(10, at)
    const size = Number(buf.subarray(at, end).toString().split(" ")[2])
    texts[p] = buf.subarray(end + 1, end + 1 + size).toString()
    at = end + 2 + size
  }
  return texts
}

// A tree's suite: its test root, whether it is a Python repo, and every test file under that root
export const suiteOf = (
  tree: Set<string>,
): { python: boolean; root: string; tests: Set<string> } => {
  const python = tree.has("pyproject.toml")
  const root = testRoot(tree)
  return { python, root, tests: new Set([...tree].filter((f) => isTest(f, python, root))) }
}

// The tree's test files outside its test root, which touched-tests never looks at
export const strays = (tree: Set<string>): string[] => {
  const { python, root } = suiteOf(tree)
  return [...tree]
    .filter((f) => !f.startsWith(`${root}/`) && isTestName(f.split("/").at(-1)!, python))
    .sort()
}

// The strays a run would miss: every one when it runs no test, else each whose top folder holds a changed file, so a change outside their folders runs its tests as before
export const missed = (tree: Set<string>, changed: string[], running: number): string[] => {
  const top = (f: string) => f.slice(0, f.indexOf("/") + 1)
  const found = strays(tree)
  return running ? found.filter((s) => changed.some((c) => c.startsWith(top(s)))) : found
}

const FILE_IMPORT = /(?:\bfrom\s*|\bimport\s*\(?\s*)["']((?:\.{1,2}|@)\/[^"'\n]+)["']/g
const TS = /\.tsx?$/
// A workspace package's own folder, whose src/ its @/ imports read from
const PACKAGE = /^(?:api|packages|web)\/[^/]+\//

// Whether a TypeScript file imports one of these stems, by its relative path or its package's @/
const importsStem = (text: string, file: string, stems: Set<string>): boolean =>
  [...text.matchAll(FILE_IMPORT)].some((m) => {
    const path = m[1]!.startsWith("@/")
      ? join(PACKAGE.exec(file)?.[0] ?? "", "src", m[1]!.slice(2))
      : join(dirname(file), m[1]!)
    return stems.has(path) || (TS.test(path) && stems.has(stemOf(path)))
  })

// A test that starts a process and writes this file's path, its extension included: whole, as a string or after a slash, or from its package's folder, as a whole string (join(API, "src/x.ts")); strings side by side also read as one path, as a join in parts writes it (join(root, "scripts", "x.ts"))
const BESIDE = /["'`]\s*,\s*["'`]/g
const SPAWNS = /\bspawn(?:Sync)?\b|(?<!\.)\bexec(?:File)?(?:Sync)?\(|\$`/
const spawnsPath = (text: string, path: string): boolean => {
  const escaped = (name: string) => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
  const whole = new RegExp(`["'\`/]${escaped(path)}["'\`\\s]`)
  const inPackage = new RegExp(`["'\`]${escaped(path.replace(PACKAGE, ""))}["'\`]`)
  return (
    SPAWNS.test(text) &&
    [text, text.replace(BESIDE, "/")].some((t) => whole.test(t) || inPackage.test(t))
  )
}

// The tests that spawn a changed .ts file or one importing it, one level up alone, since a walk to the top reaches nearly every entry file through one shared helper
const spawnsChanged = (
  clone: string,
  head: string,
  root: string,
  tests: Set<string>,
  changed: string[],
): string[] => {
  const program = (f: string) => f.endsWith(".ts") && !f.startsWith(`${root}/`)
  // an import of a folder reads its index file
  const stems = new Set(
    changed
      .filter((f) => TS.test(f))
      .map(stemOf)
      .flatMap((s) => (basename(s) === "index" ? [s, dirname(s)] : [s])),
  )
  const near = [
    ...grep(
      clone,
      head,
      ".",
      "-F",
      [...stems].map((s) => basename(s)),
    ),
  ].filter(program)
  const entries = Object.entries(readBlobs(clone, head, near))
    .filter(([f, text]) => importsStem(text, f, stems))
    .map(([f]) => f)
    .concat(changed.filter(program))
  const names = entries.map((e) => basename(e))
  const naming = [...grep(clone, head, root, "-F", names)].filter((t) => tests.has(t))
  return Object.entries(readBlobs(clone, head, naming))
    .filter(([, text]) => entries.some((e) => spawnsPath(text, e)))
    .map(([t]) => t)
}

const changedIn = (clone: string, base: string, head: string): string[] =>
  io
    .run("git", "-C", clone, "diff", "--name-only", "--no-renames", "-z", `${base}...${head}`)
    .split("\0")
    .filter(Boolean)

// The NO-RUNNER reason for a tree holding strays, naming the clone, the count and the first few
const strayReason = (clone: string, found: string[], root: string): string =>
  `${clone} holds ${found.length} test files outside ${root}/, where touched-tests does not look (${found.slice(0, 3).join(" ")}${found.length > 3 ? " ..." : ""}), so no test ran; run the repo's own test script by hand through run-slot`

const treeAt = (clone: string, sha: string): Set<string> =>
  new Set(io.run("git", "-C", clone, "ls-tree", "-r", "--name-only", "-z", sha).split("\0"))

export const touchedTests = (clone: string, base: string, head: string): string[] => {
  const changed = changedIn(clone, base, head)
  const tree = new Set(
    io
      .run("git", "-C", clone, "ls-tree", "-r", "--name-only", "-z", head)
      .split("\0")
      .filter(Boolean),
  )
  const { python, root, tests } = suiteOf(tree)
  const picked = new Set<string>([
    ...[...changed].flatMap((f) => [...mirrors(f, root)]),
    ...changed,
    ...SCANS_THROUGH_SOURCE,
  ])
  for (const f of grep(
    clone,
    head,
    root,
    "-F",
    changed.flatMap((f) => spellings(f)),
  ))
    picked.add(f)
  const near = new Set(
    [
      ...grep(
        clone,
        head,
        root,
        "-F",
        changed.map((f) => basename(stemOf(f))),
      ),
    ].filter((t) => tests.has(t)),
  )
  const nearTexts = readBlobs(clone, head, near)
  for (const [t, text] of Object.entries(nearTexts))
    if (changed.some((f) => spelledNear(text, f, t, root))) picked.add(t)
  for (const t of spawnsChanged(clone, head, root, tests, changed)) picked.add(t)
  const tsScanCandidates = [...grep(clone, head, root, "-E", [SCAN_TS])].filter(
    (f) => !f.endsWith(".py"),
  )
  const tsScanTexts = readBlobs(clone, head, tsScanCandidates)
  for (const [f, text] of Object.entries(tsScanTexts))
    if (SCAN_RE.test(stripValues(text))) picked.add(f)
  const grepping = new Set(
    [...grep(clone, head, root, "-F", ["grep"])].filter((f) => tests.has(f) && !f.endsWith(".py")),
  )
  const grepTexts = readBlobs(clone, head, grepping)
  for (const [f, text] of Object.entries(grepTexts))
    if (GIT_GREP.test(stripValues(text))) picked.add(f)
  if (python) {
    const scanners = [...grep(clone, head, root, "-E", [SCAN_PY])].filter(
      (f) => tests.has(f) && f.endsWith(".py"),
    )
    const paths = new Set([...tree, ...folders(tree)])
    const scannerTexts = readBlobs(clone, head, scanners)
    for (const [f, text] of Object.entries(scannerTexts))
      if (covers(scannedPaths(text, paths), changed)) picked.add(f)
    if (changed.some((f) => TEMPLATE.test(f)))
      for (const f of grep(clone, head, root, "-E", [DIGEST_PIN])) picked.add(f)
    const modules = changed.flatMap((f) => dottedName(f) ?? [])
    const leaves = [...new Set(modules.map((m) => m.split(".").at(-1)!))]
    const importers = [...grep(clone, head, root, "-F", leaves)].filter(
      (f) => tests.has(f) && f.endsWith(".py"),
    )
    for (const [f, text] of Object.entries(readBlobs(clone, head, importers)))
      if (modules.some((m) => importsModule(text, m))) picked.add(f)
  }
  const listed = new Set([...picked].filter((f) => tests.has(f)))
  const addsText = io
    .run("git", "-C", clone, "diff", "--numstat", "--no-renames", `${base}...${head}`)
    .split("\n")
    .some((line) => /^[1-9]/.test(line))
  if (addsText)
    for (const [f, text] of Object.entries(
      readBlobs(
        clone,
        head,
        [...tree].filter((f) => pyTest(root).test(f)),
      ),
    ))
      if (WALKS_REPO.test(text)) listed.add(f)
  return [...listed].sort()
}

// merge's own cut of a list file for a run by hand: chunk-01.txt and on in <out>, one path a line, each printed with its file count and expected time
export const cmdChunks = async (clone: string, list: string, out: string): Promise<void> => {
  const files = (await Bun.file(list).text())
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
  const timings = timingsOf(clone)
  for (const [i, chunk] of chunksOf(files, timings).entries()) {
    const path = join(out, `chunk-${String(i + 1).padStart(2, "0")}.txt`)
    await Bun.write(path, `${chunk.join("\n")}\n`)
    const ms = chunk.reduce((sum, f) => sum + costOf(timings, f), 0)
    console.log(`${path} ${chunk.length} files, ${Math.round(ms / 1000)} s expected`)
  }
}

export const cmdTouchedTests = (clone: string, base: string, head: string): void => {
  const tree = treeAt(clone, head)
  const listed = touchedTests(clone, base, head)
  const { root, tests } = suiteOf(tree)
  const found = missed(tree, changedIn(clone, base, head), listed.length || tests.size)
  if (found.length) {
    console.error(`NO-RUNNER: ${strayReason(clone, found, root)}`)
    process.exitCode = 1
    return
  }
  for (const f of listed) console.log(runPath(f))
}

const LOCKS = /(^|\/)(bun\.lock|package\.json|pnpm-lock\.yaml)$/

// Pure: the files a junit report names, by a testsuite or a testcase
const reportedIn = (xml: string | undefined): Set<string> =>
  new Set(
    [...(xml ?? "").matchAll(/<test(?:suite|case)\b[^>]*\bfile="([^"]*)"/g)].map((m) => m[1]!),
  )

// Pure: a red run's junit report read for its files: failed, each with a failed testcase, and leftOut, each test file the report leaves out, as bun leaves out a file that throws as it loads and one that defines no test; a report that is missing names none.
export const redIn = (
  xml: string | undefined,
  files: string[],
): { failed: string[]; leftOut: string[] } => {
  if (xml === undefined) return { failed: [], leftOut: [] }
  const listed = reportedIn(xml)
  const failed = new Set(
    [...xml.matchAll(/<testcase\b[^>]*\bfile="([^"]*)"[^>]*(?<!\/)>([\s\S]*?)<\/testcase>/g)]
      .filter((m) => /<(failure|error)\b/.test(m[2]!))
      .map((m) => m[1]),
  )
  return {
    failed: files.filter((f) => failed.has(f)),
    leftOut: files.filter((f) => !failed.has(f) && /\.test\.tsx?$/.test(f) && !listed.has(f)),
  }
}

// A file's failed testcases in a junit report, by classname and name, so a red at the head and at <base> reads as the same red only when no case of the head's fails there alone
export const casesIn = (xml: string | undefined, file: string): Set<string> =>
  new Set(
    [...(xml ?? "").matchAll(/<testcase\b([^>]*?)(?<!\/)>([\s\S]*?)<\/testcase>/g)]
      .filter((m) => m[1]!.includes(`file="${file}"`) && /<(failure|error)\b/.test(m[2]!))
      .map((m) =>
        ["classname", "name"]
          .map((key) => new RegExp(`\\b${key}="([^"]*)"`).exec(m[1]!)?.[1] ?? "")
          .join(" > "),
      ),
  )

// Each round's first read: the PR's merge with <base>, as merge-tree writes it, then its touched tests on that merge, a test red there run again at the head; the clone ends at <head> whatever happens. --conflict-only stops after merge-tree, running none of the PR's code, for an outside author's PR.
export const cmdMerge = async (...args: string[]): Promise<void> => {
  const conflictOnly = args.includes("--conflict-only")
  const [clone = "", head = "", base = "", session = ""] = args.filter(
    (a) => a !== "--conflict-only",
  )
  if (args.length !== 4) exitWith(USAGE)
  const headSha = io.run("git", "-C", clone, "rev-parse", head).trim()
  const baseSha = io.run("git", "-C", clone, "rev-parse", base).trim()
  let tree: string
  try {
    tree = io.run(
      "git",
      "-C",
      clone,
      "merge-tree",
      "--write-tree",
      "--name-only",
      "--no-messages",
      headSha,
      baseSha,
    )
  } catch (e) {
    if (!(e instanceof Called) || !e.stdout.trim()) throw e
    const files = e.stdout.trim().split("\n").slice(1)
    console.log(`CONFLICT on ${baseSha.slice(0, 7)}: ${files.join(" ")}`)
    process.exitCode = 1
    return
  }
  if (conflictOnly) {
    console.log(`CLEAN on ${baseSha.slice(0, 7)}: no conflict; --conflict-only ran no tests`)
    return
  }
  // A base the head already holds merges to the head's own tree, which the PR's CI tests; the shas are compared, since io.run throws on --is-ancestor's exit 1.
  if (io.run("git", "-C", clone, "merge-base", headSha, baseSha).trim() === baseSha) {
    console.log(
      `CLEAN on ${baseSha.slice(0, 7)}: the head already holds it, so the merge is the head's own tree and no tests ran here; cite the head's own green CI run by code-review-loop's step 2, or, on a repo whose CI runs no tests, run them by hand by its touched-tests form`,
    )
    return
  }
  const merge = io
    .run(
      "git",
      "-C",
      clone,
      "commit-tree",
      tree.trim(),
      "-p",
      headSha,
      "-p",
      baseSha,
      "-m",
      "merge check",
    )
    .trim()
  const locks = io
    .run("git", "-C", clone, "diff", "--name-only", headSha, merge)
    .split("\n")
    .filter((f) => LOCKS.test(f))
  if (locks.length) {
    console.log(`LOCK-CHANGED on ${baseSha.slice(0, 7)}: ${locks.join(" ")}; no tests ran`)
    return
  }
  const mergeTree = treeAt(clone, merge)
  // An empty selection on a repo that has tests runs the whole suite, since zero tests run would read as a clean merge
  const touched = touchedTests(clone, baseSha, merge)
  const tests = touched.length ? touched : [...suiteOf(mergeTree).tests].sort()
  const found = missed(mergeTree, changedIn(clone, baseSha, merge), tests.length)
  if (found.length) {
    console.log(
      `NO-RUNNER on ${baseSha.slice(0, 7)}: ${strayReason(clone, found, suiteOf(mergeTree).root)}`,
    )
    process.exitCode = 1
    return
  }
  // What a line names the run as: the touched tests, or the whole suite when none is touched
  const whole = !touched.length && tests.length > 0
  const none = whole ? `none of the whole suite's ${tests.length} tests ran` : "no touched test ran"
  const runner = runnerOf(clone)
  if (tests.length && !runner) {
    console.log(
      `NO-RUNNER on ${baseSha.slice(0, 7)}: the clone has no test:file script, no pyproject.toml with a .venv and no package.json beside a bun.lock, so ${none}; run them by hand by code-review-loop's ${whole ? "The whole suite" : "touched-tests"} form`,
    )
    process.exitCode = 1
    return
  }
  const stale = tests.length && runner === "pytest" ? staleVenv(clone) : undefined
  if (stale) {
    console.log(
      `STALE-VENV on ${baseSha.slice(0, 7)}: ${join(clone, ".venv")} points at ${stale}, outside the clone, as a moved clone's old .venv does, so ${none}; run ~/.playground/ops/run-slot.sh ${session} -- /usr/bin/env -C ${clone} uv sync${existsSync(join(clone, "uv.lock")) ? " --frozen" : ""}, then the merge again`,
    )
    process.exitCode = 1
    return
  }
  // A run's red files, read from its report; a red one-file run is its file, and a file the report leaves out runs alone, red when that run is red or its report lists the file (it threw as it loaded beside the others), and not red when that green run wrote no report (it defines no test, or runs in the test sandbox's serial pass, which writes none); a red run whose report names none counts every file it ran as red, and says where.
  const report = join(tmpdir(), `merge-check-${process.pid}.xml`)
  // ends the test run in flight when a signal stops the merge
  const stop = new AbortController()
  const unnamed: string[] = []
  const cases = new Map<string, Set<string>>()
  const readReport = (files: string[]): string | undefined => {
    let xml: string | undefined
    try {
      xml = readFileSync(report, "utf8")
    } catch {}
    for (const f of files) cases.set(f, casesIn(xml, f))
    return xml
  }
  // A run the sandbox's deadline or pytest's session timeout cut keeps the failed cases its report names as red; each other file it ran goes in cut, which TIMEOUT alone names and every red state leaves out, so a cut never reads as a red or a green.
  const timedOut: { by: string; label: string; files: string[] }[] = []
  const cut = new Set<string>()
  const timeout = (
    files: string[],
    xml: string | undefined,
    label: string,
    by: string,
  ): string[] => {
    const { failed } = redIn(xml, files)
    const unreported = files.filter((f) => !failed.includes(f))
    for (const f of unreported) cut.add(f)
    timedOut.push({
      by,
      label: `${label} (${files.length} file${files.length === 1 ? "" : "s"})`,
      files: unreported,
    })
    return failed
  }
  // bun test passes over a listed file it cannot match (a pytest file, one its bunfig ignores), exits 0 and leaves it out of a report that names every file it ran, one that throws as it loads or defines no test included, so each left out never ran: it goes in cut, and NO-RUNNER alone names it.
  const neverRan = new Set<string>()
  const ranOf = (files: string[], xml: string | undefined): string[] => {
    if (runner !== "bun-test") return files
    const reported = reportedIn(xml)
    for (const f of files.filter((f) => !reported.has(f))) {
      neverRan.add(f)
      cut.add(f)
    }
    return files.filter((f) => reported.has(f))
  }
  // The files of a run that failed and wrote no report, as one run-slot refused does: they go in cut, and NO-RUN alone names them, so none reads red or clean.
  const noRun = new Set<string>()
  const notRun = (files: string[]): void => {
    for (const f of files) {
      noRun.add(f)
      cut.add(f)
    }
  }
  const redAlone = async (f: string, label: string): Promise<boolean> => {
    rmSync(report, { force: true })
    const run = await io.tests(session, clone, [f], report, runner!, stop.signal)
    const by = cutOf(run, runner!)
    if (by) return timeout([f], readReport([f]), `${label}, a lone run of ${f}`, by).length > 0
    const xml = readReport([f])
    if (run.code !== 0 && xml === undefined) notRun([f])
    if (run.code !== 0) return xml !== undefined
    return xml !== undefined && redIn(xml, [f]).leftOut.length === 0
  }
  const chunkRed = async (chunk: string[], stage: string, label: string): Promise<string[]> => {
    rmSync(report, { force: true })
    const run = await io.tests(session, clone, chunk, report, runner!, stop.signal)
    const xml = readReport(chunk)
    const by = cutOf(run, runner!)
    if (by) return timeout(chunk, xml, `${stage}, ${label}`, by)
    if (run.code !== 0 && xml === undefined) {
      notRun(chunk)
      return []
    }
    const files = ranOf(chunk, xml)
    if (run.code === 0) return []
    if (files.length <= 1) return files
    const { failed, leftOut } = redIn(xml, files)
    const named: string[] = []
    for (const f of files)
      if (failed.includes(f) || (leftOut.includes(f) && (await redAlone(f, `${stage}, ${label}`))))
        named.push(f)
    if (named.length || leftOut.some((f) => cut.has(f))) return named
    unnamed.push(
      stage === "on the merge"
        ? `on the merge, so all ${tests.length} ${whole ? "" : "touched "}tests ran again`
        : stage,
    )
    return files
  }
  const red = async (files: string[], stage: string): Promise<string[]> => {
    const chunks = chunksOf(files, timingsOf(clone))
    const reds: string[] = []
    for (const [i, c] of chunks.entries())
      reds.push(...(await chunkRed(c, stage, `chunk ${i + 1} of ${chunks.length}`)))
    return reds
  }
  const at = async (sha: string, files: string[], stage: string): Promise<string[]> => {
    const tree = treeAt(clone, sha)
    const there = files.filter((f) => tree.has(f))
    if (!there.length) return []
    io.run("git", "-C", clone, "checkout", "-q", "--detach", sha)
    return red(there, stage)
  }
  let branch = ""
  try {
    branch = io.run("git", "-C", clone, "symbolic-ref", "-q", "--short", "HEAD").trim()
  } catch (e) {
    if (!(e instanceof Called)) throw e
  }
  // A clone on a branch at the head (a fixture-stack round's review-<n>) goes back to that branch.
  const back =
    branch && io.run("git", "-C", clone, "rev-parse", branch).trim() === headSha
      ? [branch]
      : ["--detach", headSha]
  const c7 = baseSha.slice(0, 7)
  // The merge's red files run once more on the merge (green there: red only beside the others, BATCH-RED), a run whose report named none running every touched test again; what stays red runs at the head and at <base>: red at <base> with the head's failed cases read and each failing there too is canary's own, else red at the head (one that throws as it loads, with no case read, included) is the PR's own, so CANARY-RED keeps only a red the merge alone makes.
  let first: string[]
  let onMerge: string[]
  let atHead: string[]
  let atBase: string[]
  const headCases = new Map<string, Set<string>>()
  const restore = (): void => {
    rmSync(report, { force: true })
    io.run("git", "-C", clone, "checkout", "-q", ...back)
  }
  // A signal (a TaskStop, a Ctrl-C), as a slot's wait or a run goes on, ends that run and puts the clone back at the head before it exits, as finally does on every other end; SIGKILL alone skips it (PG-3920).
  const onSignal = (signal: NodeJS.Signals): void => {
    stop.abort()
    restore()
    process.exit(128 + constants.signals[signal])
  }
  const SIGNALS = ["SIGHUP", "SIGINT", "SIGTERM"] as const
  for (const signal of SIGNALS) process.on(signal, onSignal)
  try {
    first = await at(merge, tests, "on the merge")
    onMerge = await red(first, "on the merge's second run")
    atHead = await at(headSha, onMerge, "at the head")
    for (const f of atHead) headCases.set(f, cases.get(f) ?? new Set())
    atBase = (await at(baseSha, onMerge, `at ${c7}`)).filter((f) => {
      const own = headCases.get(f)
      return !own || (own.size > 0 && [...own].every((c) => cases.get(f)?.has(c)))
    })
    atHead = atHead.filter((f) => !atBase.includes(f) && !cut.has(f))
    atBase = atBase.filter((f) => !cut.has(f))
  } finally {
    for (const signal of SIGNALS) process.off(signal, onSignal)
    restore()
  }
  const together = first.filter((f) => !onMerge.includes(f) && !cut.has(f))
  const canaryOnly = onMerge.filter(
    (f) => !atHead.includes(f) && !atBase.includes(f) && !cut.has(f),
  )
  for (const { by, label, files } of timedOut)
    console.log(
      `TIMEOUT on ${c7}: ${label} hit ${by}, so the files it had not reported read neither red nor clean: ${files.join(" ")}`,
    )
  if (neverRan.size)
    console.log(
      `NO-RUNNER on ${c7}: bun test's report leaves out ${[...neverRan].join(" ")}, so each never ran there and reads neither red nor clean; run each by hand with the runner its own CI uses`,
    )
  if (noRun.size)
    console.log(
      `NO-RUN on ${c7}: a run failed and wrote no report, as one that never started does, so its files read neither red nor clean: ${[...noRun].join(" ")}`,
    )
  if (timedOut.length || neverRan.size || noRun.size) process.exitCode = 1
  if (canaryOnly.length) {
    console.log(`CANARY-RED on ${c7}: ${canaryOnly.join(" ")}`)
    process.exitCode = 1
  } else if (!together.length && !timedOut.length && !neverRan.size && !noRun.size)
    console.log(
      `CLEAN on ${c7}: ${whole ? `0 touched tests, so the whole suite ran: ${tests.length} tests` : `${tests.length} touched tests`}`,
    )
  if (together.length)
    console.log(
      `BATCH-RED on ${c7}: ${together.join(" ")} (merged with head ${headSha.slice(0, 7)}); open or link one issue for each by code-review-loop's step 2, never a second rerun`,
    )
  if (atHead.length) console.log(`HEAD-RED: ${atHead.join(" ")}`)
  if (atBase.length) console.log(`BASE-RED on ${c7}: ${atBase.join(" ")}`)
  if (unnamed.length)
    console.log(
      `NO-REPORT on ${c7}: a red run's report named no red file ${unnamed.join("; ")}; each such run counts every file it ran as red`,
    )
}

const splitResponse = (text: string): [Record<string, string>, string] => {
  const [head = "", body = ""] = (text || "").replace(/\r\n/g, "\n").split("\n\n", 2)
  const lines = head.split("\n").slice(1)
  const headers: Record<string, string> = {}
  for (const line of lines) {
    const i = line.indexOf(":")
    if (i >= 0) headers[line.slice(0, i).trim().toLowerCase()] = line.slice(i + 1).trim()
  }
  return [headers, body]
}

export const pauseAfter = (error: Called): number => {
  // A rate limit waits for its own reset, from the failing call's headers; any other failure waits a poll.
  const [headers] = splitResponse(error.output || "")
  const reset = headers["x-ratelimit-reset"] ?? ""
  if (headers["x-ratelimit-remaining"] === "0" && /^\d+$/.test(reset))
    return Math.max(Number(reset) - Math.floor(io.time()), 0) + 5
  return WAIT_SECONDS
}

// One REST read through `gh api -i`, or null once a failed read has waited out its pause.
const readRest = async (path: string, jq: string): Promise<Json | null> => {
  try {
    return JSON.parse(splitResponse(io.run("gh", "api", "-i", path, "--jq", jq))[1])
  } catch (e) {
    const pause = pauseAfter(e as Called)
    process.stderr.write(
      `gh api failed, trying again in ${pause}s: ${(e as Called).stderr || e}\n`.trimEnd() + "\n",
    )
    await io.sleep(pause)
    return null
  }
}

// Polls the PR until its head moves off <sha> or it closes; atHeadDone(), given the open PR's full head, ends it with true, or reads again at once with null after its own pause.
const watch = async (
  repo: string,
  n: string,
  sha: string,
  atHeadDone: (head: string) => Promise<boolean | null>,
): Promise<void> => {
  splitRepo(repo)
  number(n)
  if (!/^[0-9a-f]{7,40}$/.test(sha)) exitWith(`not a commit SHA: ${sha}`)
  // a waiter outlives its round, so it leaves the folder it started in, which may be a review worktree the cleanup removes once the PR merges
  process.chdir(tmpdir())
  let closed = false
  for (;;) {
    const view = await readRest(`repos/${repo}/pulls/${n}`, "{merged, sha: .head.sha, state}")
    if (!view) continue
    // a PR closed unmerged is read once more a poll later, since Checks closes and reopens a PR to rebuild its merge commit (PG-1701)
    if (view.state !== "open" && (view.merged || closed)) {
      console.log(`CLOSED ${view.merged ? "MERGED" : "CLOSED"}`)
      return
    }
    closed = view.state !== "open"
    if (!closed && !atHead(sha, view.sha as string)) {
      console.log(`MOVED ${view.sha}`)
      return
    }
    if (!closed) {
      const done = await atHeadDone(view.sha as string)
      if (done) return
      if (done === null) continue
    }
    await io.sleep(WAIT_SECONDS)
  }
}

export const cmdWait = (repo: string, n: string, sha: string): Promise<void> =>
  watch(repo, n, sha, async () => false)

// The ci rule's checks, pr:merge's REQUIRED_CHECKS (packages/scripts/src/pr-merge/gates.ts), which a test holds equal.
export const GATE_CHECKS = ["Audit, Lint, and Build", "test"]

// Of two runs one name lists (filter=latest lists a re-run in place of its first), the higher id is the newer, and a skipped run counts only when no other run has that name; a red that concluded before the waiter started is waited past until a newer run concludes, so a re-run after a reported red is seen. Names given after the sha are another repo's gate checks, in place of GATE_CHECKS.
export const cmdChecks = (
  repo: string,
  n: string,
  sha: string,
  ...given: string[]
): Promise<void> => {
  const names = given.length ? given : GATE_CHECKS
  const started = io.time()
  return watch(repo, n, sha, async (head) => {
    const runs = await readRest(
      `repos/${repo}/commits/${head}/check-runs?per_page=100`,
      "[.check_runs[] | {completed_at, conclusion, id, name}]",
    )
    if (!runs) return null
    const newest = names.map((name) => {
      const named = (runs as Json[]).filter((r) => r.name === name)
      const ran = named.filter((r) => r.conclusion !== "skipped")
      return (ran.length ? ran : named).reduce<Json | undefined>(
        (a, r) => (a && a.id > r.id ? a : r),
        undefined,
      )
    })
    const counts = (r: Json | undefined): boolean =>
      !!r?.conclusion &&
      (r.conclusion === "success" || Date.parse(r.completed_at) / 1000 >= started)
    if (!newest.every(counts)) return false
    for (const [i, name] of names.entries()) console.log(`CHECK ${newest[i]!.conclusion} ${name}`)
    return true
  })
}

const COMMANDS: Record<
  string,
  { argc: number; more?: true; run: (...args: string[]) => void | Promise<void> }
> = {
  checks: { argc: 3, more: true, run: cmdChecks },
  chunks: { argc: 3, run: cmdChunks },
  delta: { argc: 4, run: cmdDelta },
  fresh: { argc: 4, run: cmdFresh },
  merge: { argc: 3, more: true, run: cmdMerge },
  pr: { argc: 2, run: cmdPr },
  scan: { argc: 1, run: cmdScan },
  "touched-tests": { argc: 3, run: cmdTouchedTests },
  wait: { argc: 3, run: cmdWait },
}

const USAGE = `A PR's review state, read from GitHub and git each time, with no memory of its own.

  state.ts pr <owner/repo> <n>                          one PR: head, newest verdict, open (over REST, unknown) threads, what was said since, another account's lines marked untrusted; at round 4 below 5/5, one ROUND-4 line queued for the PR's lead in the outbox, once per PR; for a PR that changes a hook source, GUARD lines (round 1's missing closed list or sweep count, round 3's scope)
  state.ts scan <owner/repo>                            every open PR: is its head scored, and who holds it? (the recovery scan)
  state.ts delta <worktree> <base> <old head> <new head>  did a push change the PR's own work, or only merge the base?
  state.ts fresh <owner/repo> <n> <read-at> <digest>    exit 1 naming each body edit, comment, thread reply or review since pr's read line, else FRESH; chain it before the verdict's post
  state.ts wait <owner/repo> <n> <sha>                  block until the PR's head moves off <sha> or the PR closes (REST, every 5 minutes)
  state.ts checks <owner/repo> <n> <sha> [<check>...]  as wait, and also return once each gate check concludes at <sha>, one CHECK <conclusion> <name> line each; a red from before it started waits for its re-run. The gate checks are the names given after <sha>, else Audit, Lint, and Build and test
  state.ts merge <clone> <head> <base> <session>        the head's merge with <base>: CONFLICT <files> (exit 1); CLEAN, no tests run, when <head> already holds <base>, since the merge is then the head's own tree, which the PR's CI tests; LOCK-CHANGED <files>, no tests run; NO-RUNNER (exit 1), no tests run, when the merge's tree holds test files outside its test root that the run would miss (every one when it would run none, else those whose top folder holds a changed file), naming them; else the touched tests, the whole suite when it touches none, on a local merge through run-slot as <session>, kept on this machine, the reds their junit report names run again on the merge, at the head and at <base>: CANARY-RED <tests> (exit 1), BATCH-RED <tests> for a red only beside the others, naming the issue to open or link for each in place of a second rerun, or CLEAN, then HEAD-RED (the PR's own), BASE-RED (canary's own, a red the head shares counted there when the head's failed cases are read and all fail at <base>), NO-REPORT (a red run that named no file, all its files counted red) and NO-RUN <files> (exit 1: a run that failed and wrote no report, as one run-slot refused does, so they read neither red nor clean); each run goes in chunks of at most 200 files, and a chunk the sandbox's deadline (exit 124) or pytest's session timeout (its session-timeout line) cut prints TIMEOUT <where>, chunk <i> of <n> (exit 1), its files reading red only for a failed case its report names; a clone with no test:file script runs pytest through <clone>/.venv/bin/python when it holds a pyproject.toml, its session timeout set to the sandbox's 1200 s deadline when that .venv holds pytest-timeout, else bun test --timeout 30000 when it holds a package.json and a bun.lock, with the --parallel its own test script passes and the NODE_ENV and SKIP_ENV_VALIDATION its own workflow sets for bun test, each run ended at the same 1200 s (TIMEOUT) and each listed file its report leaves out, as bun passes over one it cannot match, named by NO-RUNNER (exit 1), else prints NO-RUNNER (exit 1) and runs none, and prints STALE-VENV (exit 1) and runs none when a .pth in that .venv names a folder outside the clone, as a moved clone's old .venv does, naming the fix, uv sync in the clone through run-slot (--frozen when it holds a uv.lock); the clone ends at <head>, also on a SIGHUP, SIGINT or SIGTERM
  state.ts merge --conflict-only <clone> <head> <base>  the head's merge with <base> by merge-tree alone, running none of the PR's code (an outside author's PR): CONFLICT <files> (exit 1), else CLEAN
  state.ts touched-tests <clone> <base> <head>          the tests a change touches, one path per line, a .tests/ file as ./.tests/<file>, by SKILL.md's four rules; NO-RUNNER on stderr (exit 1) and no list when <head>'s tree holds test files outside its test root that the list would miss, by merge's rule

A verdict is a comment by this gh account, or by a github.reviewers login on a repo it owns or github.reviewerRepos lists, whose first line is
\`## ReviewBot · round <r>: <s>/5 at <sha7>\`, the line \`bun run pr:merge\` reads; it reads
ZeroStarter's plain \`## Review · round <r>\` the same way. A header with no score on that line
is no verdict: pr prints it as MALFORMED <url>, asking for a repost in the one-line form.`

const main = async (argv: string[]): Promise<void> => {
  const cmd = argv[0] === undefined ? "" : argv[0]!
  const entry = COMMANDS[cmd]
  const argc = argv.length - 1
  if (!entry || argc < entry.argc || (argc > entry.argc && !entry.more)) exitWith(USAGE)
  try {
    await entry.run(...argv.slice(1))
  } catch (e) {
    if (e instanceof Called)
      exitWith(`${e.cmd.slice(0, 3).join(" ")} failed: ${(e.stderr || "").trim()}`)
    throw e
  }
}

if (import.meta.main) await main(process.argv.slice(2))
