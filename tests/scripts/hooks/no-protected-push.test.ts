import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { closeSync, constants, openSync } from "node:fs"
import { mkdir, mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { check, TELL_MS } from "../../../scripts/hooks/no-protected-push"
import { originCheckout } from "../../machine"
import { storeWith } from "./render-set"
import { git } from "./scratch-git"

// Made-up repositories: made-up/app is the factory's, by factory.repo; made-up/other is any other.
const APP = "https://github.com/made-up/app.git"
const OTHER = "https://github.com/made-up/other.git"
// The closed sandbox's git env config, which turns commit signing off (scripts/spawn.sh).
const UNSIGNED = {
  GIT_CONFIG_COUNT: "1",
  GIT_CONFIG_KEY_0: "commit.gpgsign",
  GIT_CONFIG_VALUE_0: "false",
}
const dirs: Record<string, string> = {}
let scratch = ""
let data = ""

const ok = (dir: string, ...args: string[]) => {
  const run = git(dir, ...args)
  if (run.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${run.stderr.toString()}`)
}

async function clone(name: string, branch: string, ...remotes: [string, string][]) {
  const dir = join(scratch, name)
  await mkdir(dir, { recursive: true })
  ok(dir, "init", "-q", "-b", branch)
  ok(dir, "commit", "-q", "--allow-empty", "-m", "first")
  for (const [remote, url] of remotes) ok(dir, "remote", "add", remote, url)
  return dir
}

beforeAll(async () => {
  scratch = await mkdtemp(join(tmpdir(), "no-protected-push-"))
  data = storeWith(join(scratch, "data"), {}, { "factory.repo": "made-up/app" })
  dirs.app = await clone("app", "work", ["origin", APP], ["fork", OTHER])
  dirs.canary = await clone("on-canary", "canary", ["origin", APP])
  dirs.main = await clone("on-main", "main", ["origin", APP])
  dirs.detached = await clone("detached", "work", ["origin", APP])
  ok(dirs.detached, "checkout", "-q", "--detach")
  dirs.remoteless = await clone("remoteless", "work")
  dirs.plain = join(scratch, "plain")
  await mkdir(dirs.plain, { recursive: true })
  dirs.tracks = await clone("tracks", "work", ["origin", APP])
  ok(dirs.tracks, "config", "branch.work.remote", "origin")
  ok(dirs.tracks, "config", "branch.work.merge", "refs/heads/canary")
  dirs.refspec = await clone("refspec", "work", ["origin", APP])
  ok(dirs.refspec, "config", "remote.origin.push", "refs/heads/work:refs/heads/main")
  dirs.matching = await clone("matching", "work", ["origin", APP])
  ok(dirs.matching, "config", "push.default", "matching")
  dirs.alias = await clone("alias", "work", ["origin", APP])
  ok(dirs.alias, "config", "alias.p", "push")
  ok(dirs.alias, "config", "alias.s", "status")
  dirs.instead = await clone("instead", "work", ["origin", OTHER])
  ok(dirs.instead, "config", `url.${APP}.pushInsteadOf`, "https://example.com/x")
  dirs.pushurl = await clone("pushurl", "work", ["origin", OTHER])
  ok(dirs.pushurl, "remote", "set-url", "--push", "origin", APP)
  dirs.other = await clone("other", "canary", ["origin", OTHER])
  dirs.ext = await clone("ext", "work", [
    "origin",
    "https://github.com/made-up/playground-notes.git",
  ])
})

afterAll(async () => {
  await rm(scratch, { force: true, recursive: true })
})

const input = (command: string, cwd: string) =>
  JSON.stringify({ cwd, hook_event_name: "PreToolUse", tool_input: { command }, tool_name: "Bash" })
const bash = (command: string, cwd = dirs.app, environment: Record<string, string> = {}) =>
  check(input(command, cwd), { PLAYGROUND_DATA_DIR: data, ...environment })

describe("a push that writes main or canary of the factory's repository is refused", () => {
  test.each([
    ["main by name", "git push origin main"],
    ["canary by name", "git push origin canary"],
    ["main in capitals", "git push origin Main"],
    ["HEAD onto canary", "git push origin HEAD:canary"],
    ["a full ref", "git push origin work:refs/heads/main"],
    ["heads/ as the destination", "git push origin work:heads/canary"],
    ["a force push", "git push -f origin +work:main"],
    ["--force-with-lease", "git push --force-with-lease origin work:canary"],
    ["a delete", "git push origin --delete canary"],
    ["a delete by an empty source", "git push origin :main"],
    ["through run-slot", "~/.playground/ops/run-slot.sh w -- git push origin main"],
    ["through env", "env NODE_ENV=production SKIP_ENV_VALIDATION=true git push origin main"],
    ["through bash -c", "bash -c 'git push origin canary'"],
    ["one of several refspecs", "git push origin work main"],
    ["with -u", "git push -u origin HEAD:main"],
    ["to the factory's URL", `git push ${APP} main`],
  ])("%s", async (_, command) => {
    const reason = await bash(command)
    expect(reason).toContain("no-protected-push hook refuses this git push")
    expect(reason).toContain("pr:merge")
    expect(reason).toContain("ship:merge")
  })

  test("git -C from another folder", async () => {
    expect(await bash(`git -C ${dirs.app} push origin main`, dirs.other)).toContain(
      "writes main of made-up/app",
    )
  })

  test("cd into the checkout first", async () => {
    expect(await bash(`cd ${dirs.app} && git push origin canary`, dirs.other)).toContain(
      "writes canary",
    )
  })

  test("the factory's URL from another checkout", async () => {
    expect(await bash(`git push ${APP} HEAD:main`, dirs.other)).toContain("writes main")
  })

  test("a bare push with canary checked out", async () => {
    expect(await bash("git push", dirs.canary)).toContain("writes canary")
    expect(await bash("git push origin", dirs.canary)).toContain("writes canary")
    expect(await bash("git push origin HEAD", dirs.canary)).toContain("writes canary")
  })

  test("a bare push of a branch that tracks canary", async () => {
    expect(await bash("git push", dirs.tracks)).toContain("writes canary")
  })

  test("a push URL that is the factory's", async () => {
    expect(await bash("git push origin main", dirs.pushurl)).toContain("writes main")
  })
})

describe("a push the hook cannot read is refused where it may land in the factory's repository", () => {
  test.each([
    ["--all", "git push --all origin", "--all"],
    ["--mirror", "git push --mirror origin", "--mirror"],
    ["an abbreviated option", "git push --mir origin", "--mir"],
    ["--prune", "git push --prune origin 'refs/heads/*:refs/heads/*'", "--prune"],
    ["a glob", "git push origin 'refs/heads/*:refs/heads/*'", "many branches"],
    ["the matching refspec", "git push origin :", "many branches"],
    ["a ref built at run time", 'git push origin "$B"', "built at run time"],
    ["a remote built at run time", 'git push "$R" main', "built at run time"],
    ["HEAD after a checkout", "git checkout canary && git push", "may switch"],
    ["HEAD after a script", "bun run x && git push origin HEAD", "may switch"],
    ["-c on the push", "git -c push.default=matching push", "carries -c"],
    ["GIT_DIR", "GIT_DIR=/x/.git git push origin HEAD", "GIT_"],
    ["an inline alias", "git -c alias.p=push p origin main", "carries -c"],
    ["a subcommand built at run time", 'git "$S" origin main', "cannot read"],
    ["send-pack", "git send-pack origin main", "does not read"],
    ["subtree push", "git subtree push --prefix=x origin main", "does not read"],
    ["refs from xargs", "echo main | xargs git push origin", "xargs"],
  ])("%s", async (_, command, why) => {
    const reason = await bash(command)
    expect(reason).toContain("no-protected-push hook refuses this git push")
    expect(reason).toContain(why)
  })

  // Only the closed sandbox's exact set in the session's own environment reads as signing alone; each near miss of it stays a variable that may move the push.
  test.each([
    ["a count of 0", { ...UNSIGNED, GIT_CONFIG_COUNT: "0" }],
    ["a count of 01", { ...UNSIGNED, GIT_CONFIG_COUNT: "01" }],
    ["a count with a space", { ...UNSIGNED, GIT_CONFIG_COUNT: " 1" }],
    ["a count of 2 with one key", { ...UNSIGNED, GIT_CONFIG_COUNT: "2" }],
    ["no count", { GIT_CONFIG_KEY_0: "commit.gpgsign", GIT_CONFIG_VALUE_0: "false" }],
    ["a missing key", { GIT_CONFIG_COUNT: "1", GIT_CONFIG_VALUE_0: "false" }],
    ["a missing value", { GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "commit.gpgsign" }],
    ["a value of False", { ...UNSIGNED, GIT_CONFIG_VALUE_0: "False" }],
    ["a value of 0", { ...UNSIGNED, GIT_CONFIG_VALUE_0: "0" }],
    ["a value of no", { ...UNSIGNED, GIT_CONFIG_VALUE_0: "no" }],
    ["an empty value", { ...UNSIGNED, GIT_CONFIG_VALUE_0: "" }],
    ["the key in another case", { ...UNSIGNED, GIT_CONFIG_KEY_0: "commit.gpgSign" }],
    ["another key", { ...UNSIGNED, GIT_CONFIG_KEY_0: "push.default" }],
    [
      "a key past the count",
      { ...UNSIGNED, GIT_CONFIG_KEY_1: "push.default", GIT_CONFIG_VALUE_1: "matching" },
    ],
    ["a bare GIT_CONFIG", { ...UNSIGNED, GIT_CONFIG: "/x/config" }],
    ["GIT_CONFIG_PARAMETERS", { ...UNSIGNED, GIT_CONFIG_PARAMETERS: "'push.default'='matching'" }],
    ["GIT_CONFIG_GLOBAL", { ...UNSIGNED, GIT_CONFIG_GLOBAL: "/x/config" }],
    ["GIT_CONFIG_SYSTEM", { ...UNSIGNED, GIT_CONFIG_SYSTEM: "/x/config" }],
    ["GIT_CONFIG_NOSYSTEM", { ...UNSIGNED, GIT_CONFIG_NOSYSTEM: "1" }],
    ["GIT_DIR beside it", { ...UNSIGNED, GIT_DIR: "/x/.git" }],
  ])("a bare push with %s in the session's environment", async (_, environment) => {
    expect(await bash("git push", dirs.app, environment)).toContain(
      "no-protected-push hook refuses this git push",
    )
  })

  test.each([
    [
      "the closed sandbox's set typed on the line",
      "GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=commit.gpgsign GIT_CONFIG_VALUE_0=false git push",
    ],
    [
      "the set exported earlier on the line",
      "export GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=commit.gpgsign GIT_CONFIG_VALUE_0=false && git push",
    ],
    ["-c turning signing off", "git -c commit.gpgsign=false push"],
  ])("%s", async (_, command) => {
    expect(await bash(command)).toContain("no-protected-push hook refuses this git push")
  })

  test("a closed sandbox's session still cannot write main", async () => {
    expect(await bash("git push origin main", dirs.app, UNSIGNED)).toContain("it writes main")
  })

  test("a configured alias in the alias checkout", async () => {
    expect(await bash("git p origin main", dirs.alias)).toContain("an alias that may push")
  })

  test("a push refspec in the config", async () => {
    expect(await bash("git push", dirs.refspec)).toContain("push refspec")
  })

  test("push.default matching", async () => {
    expect(await bash("git push", dirs.matching)).toContain("matching")
  })

  test("a pushInsteadOf rule that rewrites the remote", async () => {
    expect(await bash("git push https://example.com/x main", dirs.instead)).toContain(
      "pushInsteadOf",
    )
  })

  test("a folder the hook cannot read", async () => {
    expect(await bash('cd "$D" && git push origin main', dirs.other)).toContain("does not read")
  })

  test("factory.repo unset falls back to the main checkout's origin", async () => {
    const empty = join(scratch, "no-store")
    const main = originCheckout(join(scratch, "main-checkout"), "acme/made-up-factory")
    const fallback = await clone("fallback", "work", [
      "origin",
      "https://github.com/acme/made-up-factory.git",
    ])
    expect(
      await check(input("git push origin main", fallback), { PLAYGROUND_DATA_DIR: empty }, main),
    ).toContain("writes main of acme/made-up-factory")
  })
})

describe("every other push runs", () => {
  test.each([
    ["the work branch by name", "git push origin work"],
    ["HEAD onto the work branch", "git push origin HEAD:work"],
    ["HEAD with -u", "git push -u origin HEAD"],
    ["a bare push of the work branch", "git push"],
    ["a branch whose name holds main", "git push origin HEAD:main-fix"],
    ["a branch under a folder named canary", "git push origin HEAD:PG-1-canary/x"],
    ["tags alone", "git push --tags origin"],
    ["a tag named main", "git push origin work:refs/tags/main"],
    ["after a commit", "git add -A && git commit -m m && git push"],
    ["a bare push through run-slot", "~/.playground/ops/run-slot.sh w -- git push"],
    ["HEAD through run-slot", "~/.playground/ops/run-slot.sh w -- git push -u origin HEAD"],
    [
      "a bare push a shell in run-slot runs",
      "~/.playground/ops/run-slot.sh w -- bash -c 'git push'",
    ],
    [
      "a bare push a run-slot in run-slot runs",
      "~/.playground/ops/run-slot.sh w -- ~/.playground/ops/run-slot.sh w -- git push",
    ],
    [
      "after a commit in a run-slot shell",
      "~/.playground/ops/run-slot.sh w -- bash -c 'git add -A && git commit -m m && git push origin HEAD'",
    ],
    [
      "after a commit in a run-slot shell whose who a variable holds",
      "W=w; ~/.playground/ops/run-slot.sh $W -- bash -c 'git commit -m m && git push'",
    ],
    [
      "after a commit with a heredoc message",
      "git commit -m \"$(cat <<'EOF'\nfix\nEOF\n)\" && git push origin HEAD",
    ],
    ["a delete of the work branch", "git push origin --delete work"],
    ["main of another remote", "git push fork main"],
    ["a dry run of the work branch", "git push -n origin work"],
    ["a subcommand that is no alias", "git s"],
    ["echo", "echo git push origin main"],
    ["a commit message naming the push", "git commit -m 'git push origin main is refused'"],
  ])("%s", async (_, command) => {
    expect(await bash(command)).toBeUndefined()
  })

  test.each([
    ["main of another repository", "git push origin main", "other"],
    ["canary of another repository", "git push origin canary", "other"],
    ["a bare push in another repository on canary", "git push", "other"],
    ["main of an extension repository", "git push origin HEAD:main", "ext"],
  ])("%s", async (_, command, dir) => {
    expect(await bash(command, dirs[dir])).toBeUndefined()
  })

  // The closed sandbox's settings turn commit signing off through git's env config (scripts/spawn.sh), which reaches the hook as the session's own environment.
  test.each([
    ["a bare push of the work branch", "git push"],
    ["HEAD with -u", "git push -u origin HEAD"],
    ["HEAD onto the work branch", "git push origin HEAD:work"],
  ])("%s from a closed sandbox's session", async (_, command) => {
    expect(await bash(command, dirs.app, UNSIGNED)).toBeUndefined()
  })

  test("a call that is not Bash runs", async () => {
    const raw = JSON.stringify({ tool_input: { file_path: "/x" }, tool_name: "Read" })
    expect(await check(raw, { PLAYGROUND_DATA_DIR: data })).toBeUndefined()
  })
})

// The Builder, a lead whose registry name has the roster's kind builder, and a worker, each a made-up session.
const config = () => join(scratch, "config")
const as = (session: "builder" | "worker", command: string, cwd = dirs.app, extra = {}) =>
  check(
    JSON.stringify({
      cwd,
      hook_event_name: "PreToolUse",
      session_id: `s-${session}`,
      tool_input: { command },
      tool_name: "Bash",
    }),
    {
      CLAUDE_CONFIG_DIR: config(),
      PLAYGROUND_DATA_DIR: data,
      PLAYGROUND_ROLE: session === "builder" ? "lead" : "worker",
      ...extra,
    },
  )
const tool = (name: string, input: Record<string, unknown>, session = "worker") =>
  check(
    JSON.stringify({
      hook_event_name: "PreToolUse",
      session_id: `s-${session}`,
      tool_input: input,
      tool_name: name,
    }),
    {
      CLAUDE_CONFIG_DIR: config(),
      PLAYGROUND_DATA_DIR: data,
      PLAYGROUND_ROLE: session === "builder" ? "lead" : "worker",
    },
  )

beforeAll(async () => {
  await mkdir(join(config(), "sessions"), { recursive: true })
  await Bun.write(
    join(data, "roster.json"),
    JSON.stringify({
      agents: [
        { kind: "builder", name: "builder", status: "working" },
        { kind: "worker", name: "abc-worker", status: "working" },
      ],
    }),
  )
  for (const [session, name] of [
    ["s-builder", "builder"],
    ["s-worker", "abc-worker"],
  ])
    await Bun.write(
      join(config(), "sessions", `${session}.json`),
      JSON.stringify({ name, sessionId: session }),
    )
  await Bun.write(
    join(scratch, "resolve.graphql"),
    'mutation { resolveReviewThread(input: {threadId: "x"}) { clientMutationId } }',
  )
  await Bun.write(
    join(scratch, "reply.graphql"),
    'mutation {\n  a: addPullRequestReviewThreadReply(input: {pullRequestReviewThreadId: "x", body: "Fixed"}) { clientMutationId }\n  b: resolveReviewThread(input: {threadId: "x"}) { clientMutationId }\n}\n',
  )
  await Bun.write(join(scratch, "body.md"), "Red against the source; names PLAYGROUND_ROLE.\n")
  await Bun.write(
    join(scratch, "merge.graphql"),
    'mutation { mergePullRequest(input: {pullRequestId: "x"}) { clientMutationId } }',
  )
  await Bun.write(
    join(scratch, "canary.json"),
    JSON.stringify({ ref: "refs/heads/canary", sha: "abc1234" }),
  )
})

const MERGE = "gh pr merge 5 --squash --match-head-commit 0123abc"

describe("a hand-run gh pr merge on the factory's repository", () => {
  test.each([
    ["by number in its checkout", MERGE, "app"],
    ["by -R from another checkout", `${MERGE} -R made-up/app`, "other"],
    [
      "by gh's own -R before the subcommand",
      "gh -R made-up/app pr merge 5 --squash --match-head-commit 0123abc",
      "other",
    ],
    [
      "by its URL",
      "gh pr merge https://github.com/made-up/app/pull/5 -s --match-head-commit 0123abc",
      "other",
    ],
  ])("passes for the Builder in the one form: %s", async (_, command, dir) => {
    expect(await as("builder", command, dirs[dir])).toBeUndefined()
  })

  test.each([
    ["by number", MERGE],
    ["bare", "gh pr merge 5"],
    ["with --admin", "gh pr merge 5 --squash --admin"],
    ["by -R", "gh pr merge 5 -R made-up/app"],
    ["through run-slot", `~/.playground/ops/run-slot.sh w -- ${MERGE}`],
    ["through a run-slot whose who is gh", `run-slot.sh gh -- ${MERGE}`],
    ["through run-slot's env -u gh", `run-slot.sh w -- env -u gh ${MERGE}`],
    ["with the role set before it", `PLAYGROUND_ROLE=lead ${MERGE}`],
    ["with an unreadable repository", 'gh pr merge 5 -R "$R"'],
  ])("is refused for a worker: %s", async (_, command) => {
    expect(await as("worker", command)).toContain("no-protected-push hook refuses this gh pr merge")
  })

  test("is refused for a worker by its URL from another checkout", async () => {
    expect(
      await as("worker", "gh pr merge https://github.com/made-up/app/pull/5", dirs.other),
    ).toContain("no-protected-push hook refuses this gh pr merge")
  })

  test.each([
    ["without --match-head-commit", "gh pr merge 5 --squash"],
    ["without --squash", "gh pr merge 5 --merge --match-head-commit 0123abc"],
    ["with a head built at run time", 'gh pr merge 5 --squash --match-head-commit "$H"'],
    ["with the role as a prefix", `PLAYGROUND_ROLE=lead ${MERGE}`],
    ["with the role exported", `export PLAYGROUND_ROLE=lead; ${MERGE}`],
    ["with the role through env", `env PLAYGROUND_ROLE=lead ${MERGE}`],
    ["with the role declared", `declare -x PLAYGROUND_ROLE=lead; ${MERGE}`],
    ["with the role in a -c script", `bash -c 'PLAYGROUND_ROLE=lead ${MERGE}'`],
    ["after a source", `source ./roles.sh && ${MERGE}`],
    ["after a dot", `. ./roles.sh && ${MERGE}`],
  ])("is refused for the Builder %s", async (_, command) => {
    expect(await as("builder", command)).toContain(
      "no-protected-push hook refuses this gh pr merge",
    )
  })

  test.each([
    [
      "a loop's number",
      "for n in 5 6; do gh pr merge $n -R made-up/other --merge; done",
      "the pull request `$n` is a value",
    ],
    [
      "a variable's repository",
      'gh pr merge 5 --repo "$R" --merge',
      'the repository `"$R"` is a value',
    ],
    [
      "a repository set on a test",
      'r=made-up/app; [ -n "$x" ] && r=made-up/other; gh pr merge 5 --repo "$r"',
      'the repository `"$r"` is a value',
    ],
    [
      "both",
      'gh pr merge "$N" -R "$R"',
      'the repository `"$R"` and the pull request `"$N"` are values',
    ],
  ])("names the word it cannot read and the literal form: %s", async (_, command, word) => {
    const reason = await as("worker", command, dirs.other)
    expect(reason).toContain(
      `no-protected-push hook refuses this gh pr merge: ${word} the hook cannot read`,
    )
    expect(reason).toContain("gh pr merge 5 -R <owner>/<repo>")
  })

  test("names the factory's repository when the call spells it beside a word it cannot read", async () => {
    expect(
      await as("worker", "for n in 5 6; do gh pr merge $n -R made-up/app; done", dirs.other),
    ).toContain("it merges a pull request of made-up/app")
  })

  test.each([
    [
      "appended past -R",
      "echo https://github.com/made-up/app/pull/5 | xargs gh pr merge -R made-up/other",
    ],
    [
      "appended in another checkout",
      "echo https://github.com/made-up/app/pull/5 | xargs gh pr merge",
    ],
    ["by an appended -R", "echo -R made-up/app 5 | xargs gh pr merge -R made-up/other"],
    [
      "in place of -I's string",
      "echo https://github.com/made-up/app/pull/5 | xargs -I{} gh pr merge {} -R made-up/other",
    ],
  ])("is refused for a worker when xargs gives it the pull request %s", async (_, command) => {
    expect(await as("worker", command, dirs.other)).toContain(
      "it merges a pull request of made-up/app",
    )
  })

  test.each([
    ["appended", "xargs gh pr merge -R made-up/other < list", "what xargs appends from its input"],
    [
      "in place of -I's string",
      "cat list | xargs -I{} gh pr merge {} -R made-up/other",
      "what xargs puts in place of {}",
    ],
  ])("names xargs' input it cannot read, %s", async (_, command, word) => {
    expect(await as("worker", command, dirs.other)).toContain(
      `no-protected-push hook refuses this gh pr merge: ${word} is a value the hook cannot read`,
    )
  })

  test.each([
    [
      "appended",
      "echo https://github.com/made-up/other/pull/5 | xargs gh pr merge -R made-up/other",
    ],
    ["a number", "echo 5 | xargs gh pr merge -R made-up/other"],
    [
      "in place of -I's string",
      "echo https://github.com/made-up/other/pull/5 | xargs -I{} gh pr merge {} -R made-up/other",
    ],
    ["a view", "echo https://github.com/made-up/app/pull/5 | xargs gh pr view"],
  ])(
    "passes for another repository's pull request from xargs, and a view: %s",
    async (_, command) => {
      expect(await as("worker", command, dirs.other)).toBeUndefined()
    },
  )

  test.each([
    ["after pr alone", "cat list | xargs gh pr -R made-up/other", "other"],
    ["through run-slot", "cat list | xargs run-slot.sh who -- gh pr -R made-up/other", "other"],
    [
      "through run-slot's env",
      "cat list | xargs run-slot.sh who -- env gh pr -R made-up/other",
      "other",
    ],
    [
      "through run-slot's timeout",
      "cat list | xargs run-slot.sh who -- timeout 5 gh pr -R made-up/other",
      "other",
    ],
    [
      "through run-slot's env -u gh",
      "cat list | xargs run-slot.sh who -- env -u gh gh pr -R made-up/other",
      "other",
    ],
    [
      "through a run-slot whose who is gh",
      "cat list | xargs run-slot.sh gh -- gh pr -R made-up/other",
      "other",
    ],
    ["with no subcommand", "cat list | xargs gh -R made-up/other", "other"],
    ["after pr alone in its checkout", "cat list | xargs gh pr", "app"],
    ["as pr's subcommand", "cat list | xargs -I{} gh pr {} -R made-up/other", "other"],
  ])(
    "is refused when xargs may give the subcommand from an unread input, %s",
    async (_, command, dir) => {
      expect(await as("worker", command, dirs[dir])).toContain(
        "no-protected-push hook refuses this gh pr merge",
      )
    },
  )

  test.each([["a typed view", "cat list | xargs gh pr view -R made-up/app"]])(
    "keeps a typed subcommand's verdict under an unread input: %s",
    async (_, command) => {
      expect(await as("worker", command, dirs.other)).toBeUndefined()
    },
  )

  test.each([
    ["-R", `echo "-R made-up/app 5 -R made-up/other 6" | xargs -n3 gh pr merge -R made-up/other`],
    ["--repo=", `echo "--repo=made-up/app 5 --repo=made-up/other 6" | xargs -n2 gh pr merge`],
    ["a URL", `echo "5 https://github.com/made-up/app/pull/5 6" | xargs -s 60 gh pr merge`],
  ])(
    "is refused when the input names the factory's repository by %s, whatever batch xargs cuts",
    async (_, command) => {
      expect(await as("worker", command, dirs.other)).toContain(
        "it merges a pull request of made-up/app",
      )
    },
  )

  test.each([
    [
      "an org's -R in a batch",
      `echo "-R made-up/other 5 -R made-up/other 6" | xargs -n3 gh pr merge`,
    ],
    ["a grep naming gh", "cat list | xargs grep -l gh"],
    ["a grep naming gh after its --", "cat list | xargs grep -- gh"],
    [
      "a grep naming gh through run-slot's env",
      "cat list | xargs run-slot.sh who -- env grep -l gh",
    ],
    [
      "a grep naming gh through run-slot's env -u gh",
      "cat list | xargs run-slot.sh who -- env -u gh grep -l gh",
    ],
    [
      "a grep naming gh through a run-slot whose who is gh",
      "cat list | xargs run-slot.sh gh -- grep -l gh",
    ],
    ["a grep naming gh in place of -I's string", "cat list | xargs -I{} grep gh {}"],
    ["gh's help", "cat list | xargs gh --help"],
    ["gh's version", "cat list | xargs gh --version"],
  ])("passes under xargs: %s", async (_, command) => {
    expect(await as("worker", command, dirs.other)).toBeUndefined()
  })

  test("is refused past a cd the hook cannot name", async () => {
    expect(await as("worker", `cd "$D" && gh pr merge 5`)).toContain(
      "no-protected-push hook refuses",
    )
  })

  test.each([
    ["in another repository's checkout", "gh pr merge 5", "other"],
    ["by -R of another repository", "gh pr merge 5 -R made-up/other", "app"],
    [
      "by the URL of another repository",
      "gh pr merge https://github.com/made-up/other/pull/5",
      "app",
    ],
    ["for its help", "gh pr merge --help", "app"],
    ["a view", "gh pr view 5", "app"],
    ["an echo", "echo gh pr merge 5", "app"],
  ])("runs for a worker %s", async (_, command, dir) => {
    expect(await as("worker", command, dirs[dir])).toBeUndefined()
  })
})

// pr:merge's README gives the Builder's hand merge its body by file, since an inline body's text counts as the call's
describe("the Builder's hand merge takes its body by file", () => {
  test("a --body-file passes, whatever the file holds", async () => {
    const command = `gh pr merge 5 --squash --body-file ${scratch}/body.md --match-head-commit 0123abc`
    expect(await as("builder", command)).toBeUndefined()
  })

  test("an inline --body naming the role variable or source loses the pass, and the reason names --body-file", async () => {
    for (const body of [
      "red against the source and the bundle",
      "names PLAYGROUND_ROLE in no form",
    ]) {
      const reason = await as(
        "builder",
        `gh pr merge 5 --squash --body "${body}" --match-head-commit 0123abc`,
      )
      expect(reason).toContain("--body-file <file>")
    }
  })
})

// #3145: the Builder's pass holds for the one form's own flags alone, typed with no xargs, since another flag (--admin skips branch protection) or a word xargs adds rides the approved form
describe("the Builder's hand merge passes with its own flags alone", () => {
  test.each([
    [
      "its body by file",
      `gh pr merge 5 --squash --body-file ${scratch}/body.md --match-head-commit 0123abc`,
      "app",
    ],
    [
      "its short flags",
      `gh pr merge 5 -s -F ${scratch}/body.md --match-head-commit 0123abc`,
      "app",
    ],
    ["a repeated --squash", `${MERGE} --squash`, "app"],
    ["through run-slot", `run-slot.sh builder -- ${MERGE}`, "app"],
    [
      "an org's number from the input",
      "echo 5 | xargs gh pr merge -R made-up/other --squash",
      "other",
    ],
  ])("passes: %s", async (_, command, dir) => {
    expect(await as("builder", command, dirs[dir])).toBeUndefined()
  })

  test.each([
    ["--admin", `${MERGE} --admin`],
    ["--auto", `${MERGE} --auto`],
    ["--delete-branch", `${MERGE} --delete-branch`],
    ["-d", `${MERGE} -d`],
    ["an inline --body", `${MERGE} --body x`],
    ["--subject", `${MERGE} --subject x`],
    ["-t", `${MERGE} -t x`],
    ["--author-email", `${MERGE} --author-email a@made-up.test`],
    ["--disable-auto", `${MERGE} --disable-auto`],
    ["--merge", `${MERGE} --merge`],
    ["--rebase", `${MERGE} --rebase`],
    ["a second pull request", `${MERGE} 6`],
    ["an unread input appended", `cat list | xargs ${MERGE}`],
    ["an unread input from a redirect", `xargs ${MERGE} < list`],
    ["--admin from the input", `echo --admin | xargs ${MERGE}`],
    ["a second head from the input", `echo --match-head-commit ffff000 | xargs ${MERGE}`],
    [
      "the number in place of -I's string",
      "cat list | xargs -I{} gh pr merge {} --squash --match-head-commit 0123abc",
    ],
  ])("is refused with %s", async (_, command) => {
    expect(await as("builder", command)).toContain(
      "no-protected-push hook refuses this gh pr merge",
    )
  })

  test("is refused with an unread input appended from another checkout", async () => {
    expect(await as("builder", `cat list | xargs ${MERGE}`, dirs.other)).toContain(
      "no-protected-push hook refuses this gh pr merge",
    )
  })
})

describe("a call the hook cannot read is refused with the form that runs", () => {
  test.each([
    ["a query built at run time", 'gh api graphql -f query="$Q"'],
    ["a query file through a variable", "S=/x; gh api graphql -F query=@$S/resolve.graphql"],
    [
      "an endpoint built at run time",
      'gh api "repos/made-up/app/pulls/5/comments/$ID/replies" -f body=x',
    ],
  ])("%s", async (_, command) => {
    const reason = await as("worker", command)
    expect(reason).toContain("no-protected-push hook refuses")
    expect(reason).toContain("Spell the query file's path or the endpoint out literally")
  })

  test("a resolve from a query file spelled out literally runs", async () => {
    expect(
      await as("worker", `gh api graphql -F query=@${scratch}/resolve.graphql`),
    ).toBeUndefined()
  })
})

describe("a gh api write that moves main or canary of the factory's repository is refused", () => {
  test.each([
    [
      "a ref update of main",
      "gh api -X PATCH repos/made-up/app/git/refs/heads/main -f sha=abc1234",
    ],
    ["a ref delete of canary", "gh api -X DELETE repos/made-up/app/git/refs/heads/canary"],
    [
      "a ref create of canary",
      "gh api repos/made-up/app/git/refs -f ref=refs/heads/canary -f sha=abc1234",
    ],
    ["a ref create from --input", `gh api repos/made-up/app/git/refs --input ${"$S"}/canary.json`],
    [
      "a ref update with a leading slash",
      "gh api -X PATCH /repos/made-up/app/git/refs/heads/main -f sha=abc1234",
    ],
    [
      "a ref update by its full URL",
      "gh api -X PATCH https://api.github.com/repos/made-up/app/git/refs/heads/main -f sha=abc1234",
    ],
    [
      "a ref update by {owner}/{repo}",
      "gh api -X PATCH repos/{owner}/{repo}/git/refs/heads/main -f sha=abc1234",
    ],
    [
      "a ref update of a branch built at run time",
      'gh api -X PATCH "repos/made-up/app/git/refs/heads/$B" -f sha=abc1234',
    ],
    [
      "a file write to main",
      "gh api -X PUT repos/made-up/app/contents/README.md -f message=m -f content=Zg== -f branch=main",
    ],
    [
      "a file write with no branch",
      "gh api -X PUT repos/made-up/app/contents/README.md -f message=m -f content=Zg==",
    ],
    [
      "a file delete on canary",
      "gh api -X DELETE repos/made-up/app/contents/README.md -f message=m -f sha=abc -f branch=canary",
    ],
    ["a merge into canary", "gh api repos/made-up/app/merges -f base=canary -f head=work"],
    ["a pull request merge", "gh api -X PUT repos/made-up/app/pulls/5/merge"],
  ])("%s", async (_, command) => {
    const run = command.replace("$S", scratch)
    expect(await as("worker", run)).toContain("no-protected-push hook refuses this gh api")
  })

  test.each([
    [
      "the ship step's tag",
      'gh api -X POST repos/{owner}/{repo}/git/refs -f ref=refs/tags/v1.2.3 -f sha="$MERGE"',
      "app",
    ],
    ["a read of main's ref", "gh api repos/made-up/app/git/refs/heads/main", "app"],
    [
      "a ref delete of the work branch",
      "gh api -X DELETE repos/made-up/app/git/refs/heads/work",
      "app",
    ],
    [
      "a ref create of the work branch",
      "gh api repos/made-up/app/git/refs -f ref=refs/heads/work -f sha=abc1234",
      "app",
    ],
    ["a comment", "gh api repos/made-up/app/issues/5/comments -f body=x", "app"],
    [
      "a ref delete of another repository's main",
      "gh api -X DELETE repos/made-up/other/git/refs/heads/main",
      "app",
    ],
    [
      "a ref delete by {owner}/{repo} in another checkout",
      "gh api -X DELETE repos/{owner}/{repo}/git/refs/heads/main",
      "other",
    ],
  ])("runs: %s", async (_, command, dir) => {
    expect(await as("worker", command, dirs[dir])).toBeUndefined()
  })

  test.each([
    ["-X{}", "cat list | xargs -I{} gh api -X{} repos/made-up/app/merges -f base=dev -f head=x"],
    [
      "--method {}",
      "cat list | xargs -I{} gh api --method {} repos/made-up/app/merges -f base=dev",
    ],
  ])("a method in place of -I's string (%s) is named as the input's", async (_, command) => {
    const reason = await as("worker", command)
    expect(reason).toContain("whose method what xargs puts in place of {} gives")
    expect(reason).not.toContain("gh api {} call")
  })

  // -I's string in one field's value gives that field alone, so the refusal names the list rather than a base or branch the input never gives
  test.each([
    [
      "a head",
      "cat list | xargs -I{} gh api -X POST repos/made-up/app/merges -f base=dev -f head={}",
    ],
    [
      "a message",
      "cat list | xargs -I{} gh api -X PUT repos/made-up/app/contents/x -f branch=work -f message={}",
    ],
  ])("an input in place of -I's string in %s field is judged by the list", async (_, command) => {
    const reason = await as("worker", command)
    expect(reason).toContain("API_WRITES")
    expect(reason).not.toContain("may give its")
  })
})

// gh fills {owner}, {repo} and {branch}, and the older :owner, :repo and :branch, in the endpoint and a -F field, from the folder it runs in, {branch} with its checked-out branch (#3429).
describe("a gh api write whose placeholder gh fills with main or canary is refused", () => {
  const writes = [
    [
      "a ref update by {branch}",
      "gh api -X PATCH repos/made-up/app/git/refs/heads/{branch} -f sha=x -F force=true",
    ],
    [
      "a ref update by :branch",
      "gh api -X PATCH repos/made-up/app/git/refs/heads/:branch -f sha=x",
    ],
    [
      "a ref delete by {owner}/{repo} and {branch}",
      "gh api -X DELETE repos/{owner}/{repo}/git/refs/heads/{branch}",
    ],
    [
      "a ref delete by :owner/:repo and :branch",
      "gh api -X DELETE repos/:owner/:repo/git/refs/heads/:branch",
    ],
    [
      "a ref create by a {branch} field",
      "gh api repos/made-up/app/git/refs -F ref=refs/heads/{branch} -f sha=x",
    ],
    ["a merge into a :branch field", "gh api repos/made-up/app/merges -F base=:branch -f head=w"],
    [
      "a file write to a {branch} field",
      "gh api -X PUT repos/made-up/app/contents/x -f message=m -f content=Zg== -F branch={branch}",
    ],
  ] as const

  test.each(writes)("from a checkout on canary or main: %s", async (_, command) => {
    for (const dir of [dirs.canary, dirs.main])
      expect(await as("worker", command, dir)).toContain(
        "no-protected-push hook refuses this gh api",
      )
  })

  // the list (#3437) refuses the rest from any branch, so the twins that run are its listed writes
  test.each([writes[2], writes[3], writes[4]])(
    "runs from a checkout on another branch: %s",
    async (_, command) => {
      expect(await as("worker", command, dirs.app)).toBeUndefined()
    },
  )

  test.each([writes[0], writes[1], writes[5], writes[6]])(
    "from a checkout on another branch, the list refuses: %s",
    async (_, command) => {
      expect(await as("worker", command, dirs.app)).toContain("API_WRITES")
    },
  )

  test("a ref update of main by :owner/:repo is placed in the folder's repository", async () => {
    const command = "gh api -X PATCH repos/:owner/:repo/git/refs/heads/main -f sha=x"
    expect(await as("worker", command, dirs.app)).toContain("it writes main of made-up/app")
    const other = await as("worker", command, dirs.other)
    expect(other).toContain("writes git data to made-up/other")
    expect(other).not.toContain("made-up/app")
  })

  test.each([
    ["a branch switch earlier in the call", "git switch canary && "],
    ["a folder the hook cannot read", 'cd "$X" && '],
    ["a GIT_ variable", "GIT_DIR=/x "],
  ])("a {branch} it cannot read is refused: %s", async (_, before) => {
    const command = `${before}gh api -X PATCH repos/made-up/app/git/refs/heads/{branch} -f sha=x`
    expect(await as("worker", command, dirs.app)).toContain("no-protected-push hook refuses")
  })

  test("a {branch} in a checkout on no branch is refused", async () => {
    const command = "gh api -X PATCH repos/made-up/app/git/refs/heads/{branch} -f sha=x"
    expect(await as("worker", command, dirs.detached)).toContain("no-protected-push hook refuses")
  })

  // gh sends a -f field as typed, so an owner or repo placeholder there leaves the write as named, which a folder with no remote must not let run
  test.each([
    [
      "a ref update of canary beside an :owner field",
      "gh api -X PATCH repos/made-up/app/git/refs/heads/canary -f sha=x -f note=:owner",
    ],
    [
      "a ref update of canary beside a {repo} field",
      "gh api -X PATCH repos/made-up/app/git/refs/heads/canary -f sha=x -f note={repo}",
    ],
    [
      "a file write to the default branch beside an {owner} field",
      "gh api -X PUT repos/made-up/app/contents/x -f message=m -f content=Zg== -f note={owner}",
    ],
  ])("from a folder with no remote: %s", async (_, command) => {
    for (const dir of [dirs.remoteless, dirs.plain])
      expect(await as("worker", command, dir)).toContain(
        "no-protected-push hook refuses this gh api",
      )
  })

  test.each([
    ["a read by {branch}", "gh api repos/{owner}/{repo}/branches/{branch}"],
    ["a comment holding :branch", "gh api repos/made-up/app/issues/5/comments -F body=:branch"],
    [
      "a GraphQL read with {owner} and {repo}",
      "gh api graphql -F owner={owner} -F name={repo} -f query='query { viewer { login } }'",
    ],
    [
      "a ref delete by a name gh leaves",
      "gh api -X DELETE repos/made-up/app/git/refs/heads/{BRANCH}",
    ],
  ])("runs from a checkout on canary: %s", async (_, command) => {
    expect(await as("worker", command, dirs.canary)).toBeUndefined()
  })

  test("a {branch} write after a status read runs from a checkout on another branch", async () => {
    const command = "git status && gh api -X DELETE repos/made-up/app/git/refs/heads/{branch}"
    expect(await as("worker", command, dirs.app)).toBeUndefined()
  })
})

// GitHub's REST reference writes a branch's name and protection under branches/<branch>/, and the repository's rulesets, which can guard main and canary, under rulesets (#3430).
describe("a gh api write that renames or unguards main or canary of the factory's repository is refused", () => {
  test.each([
    ["a rename of canary", "gh api -X POST repos/made-up/app/branches/canary/rename -f new_name=x"],
    [
      "a rename of main by gh's default POST",
      "gh api repos/made-up/app/branches/main/rename -f new_name=x",
    ],
    [
      "a rename by the API's URL",
      "gh api https://api.github.com/repos/made-up/app/branches/canary/rename -f new_name=x",
    ],
    [
      "a rename of canary by refs/heads/",
      "gh api repos/made-up/app/branches/refs/heads/canary/rename -f new_name=x",
    ],
    [
      "a rename of a work branch to canary",
      "gh api repos/made-up/app/branches/work/rename -f new_name=canary",
    ],
    [
      "a rename to a name built at run time",
      'gh api repos/made-up/app/branches/work/rename -f new_name="$N"',
    ],
    ["a protection delete", "gh api -X DELETE repos/made-up/app/branches/canary/protection"],
    [
      "a protection update",
      "gh api -X PUT repos/made-up/app/branches/main/protection -F enforce_admins=false",
    ],
    [
      "an admin enforcement set",
      "gh api -X POST repos/made-up/app/branches/canary/protection/enforce_admins",
    ],
    [
      "an admin enforcement delete",
      "gh api -X DELETE repos/made-up/app/branches/canary/protection/enforce_admins",
    ],
    [
      "a review rule update",
      "gh api -X PATCH repos/made-up/app/branches/canary/protection/required_pull_request_reviews -F required_approving_review_count=0",
    ],
    [
      "a review rule delete",
      "gh api -X DELETE repos/made-up/app/branches/main/protection/required_pull_request_reviews",
    ],
    [
      "a signature rule set",
      "gh api -X POST repos/made-up/app/branches/canary/protection/required_signatures",
    ],
    [
      "a signature rule delete",
      "gh api -X DELETE repos/made-up/app/branches/canary/protection/required_signatures",
    ],
    [
      "a status check update",
      "gh api -X PATCH repos/made-up/app/branches/canary/protection/required_status_checks -F strict=false",
    ],
    [
      "a status check delete",
      "gh api -X DELETE repos/made-up/app/branches/canary/protection/required_status_checks",
    ],
    [
      "a status context add",
      "gh api -X POST repos/made-up/app/branches/canary/protection/required_status_checks/contexts -f 'contexts[]=x'",
    ],
    [
      "a status context set",
      "gh api -X PUT repos/made-up/app/branches/canary/protection/required_status_checks/contexts -f 'contexts[]=x'",
    ],
    [
      "a status context delete",
      "gh api -X DELETE repos/made-up/app/branches/canary/protection/required_status_checks/contexts -f 'contexts[]=test'",
    ],
    [
      "a push restriction delete",
      "gh api -X DELETE repos/made-up/app/branches/main/protection/restrictions",
    ],
    [
      "an app restriction add",
      "gh api -X POST repos/made-up/app/branches/canary/protection/restrictions/apps -f 'apps[]=x'",
    ],
    [
      "a team restriction set",
      "gh api -X PUT repos/made-up/app/branches/canary/protection/restrictions/teams -f 'teams[]=x'",
    ],
    [
      "a user restriction delete",
      "gh api -X DELETE repos/made-up/app/branches/canary/protection/restrictions/users -f 'users[]=x'",
    ],
    [
      "a ruleset create",
      "gh api -X POST repos/made-up/app/rulesets -f name=x -f enforcement=active",
    ],
    ["a ruleset create by gh's default POST", "gh api repos/made-up/app/rulesets -f name=x"],
    ["a ruleset update", "gh api -X PUT repos/made-up/app/rulesets/5 -f enforcement=disabled"],
    ["a ruleset delete", "gh api -X DELETE repos/made-up/app/rulesets/5"],
    ["a ruleset patch", "gh api -X PATCH repos/made-up/app/rulesets/5 -f enforcement=disabled"],
  ])("%s", async (_, command) => {
    const reason = await as("worker", command, dirs.other)
    expect(reason).toContain("no-protected-push hook refuses this gh api")
    expect(reason).toContain("of made-up/app")
  })

  test.each([
    [
      "a protection delete by {branch}",
      "gh api -X DELETE repos/{owner}/{repo}/branches/{branch}/protection",
    ],
    ["a rename by :branch", "gh api repos/:owner/:repo/branches/:branch/rename -f new_name=x"],
  ])("from a checkout on canary or main: %s", async (_, command) => {
    for (const dir of [dirs.canary, dirs.main])
      expect(await as("worker", command, dir)).toContain(
        "no-protected-push hook refuses this gh api",
      )
    expect(await as("worker", command, dirs.app)).toContain("API_WRITES")
    expect(await as("worker", command, dirs.detached)).toContain("no-protected-push hook refuses")
  })

  test.each([
    [
      "a protection delete of another repository's canary",
      "gh api -X DELETE repos/made-up/other/branches/canary/protection",
    ],
    [
      "a rename of another repository's main",
      "gh api repos/made-up/other/branches/main/rename -f new_name=x",
    ],
    ["a protection read", "gh api repos/made-up/app/branches/canary/protection"],
    [
      "a protection read by -X GET",
      "gh api -X GET repos/made-up/app/branches/canary/protection/required_status_checks",
    ],
    ["a branch read", "gh api repos/made-up/app/branches/canary"],
    ["a ruleset list", "gh api repos/made-up/app/rulesets"],
    ["a ruleset read", "gh api -X GET repos/made-up/app/rulesets/5"],
    ["a ruleset history read", "gh api repos/made-up/app/rulesets/5/history"],
    [
      "a ruleset create in another repository",
      "gh api -X POST repos/made-up/other/rulesets -f name=x",
    ],
    ["a ruleset delete in another repository", "gh api -X DELETE repos/made-up/other/rulesets/5"],
  ])("runs: %s", async (_, command) => {
    expect(await as("worker", command, dirs.other)).toBeUndefined()
  })
})

describe("a gh api graphql call that merges or moves a ref is refused on any repository", () => {
  const mutation = `gh api graphql -f query='mutation { mergePullRequest(input: {pullRequestId: "x"}) { clientMutationId } }'`
  test.each([
    ["mergePullRequest for a worker", "worker", mutation, "app"],
    ["mergePullRequest for the Builder", "builder", mutation, "app"],
    ["mergePullRequest in another repository's checkout", "worker", mutation, "other"],
    [
      "updateRef",
      "worker",
      `gh api graphql -f query='mutation { updateRef(input: {refId: "x", oid: "y"}) { clientMutationId } }'`,
      "app",
    ],
    ["a query from a file", "worker", "gh api graphql -F query=@$S/merge.graphql", "app"],
  ] as const)("%s", async (_, session, command, dir) => {
    const reason = await as(session, command.replace("$S", scratch), dirs[dir])
    expect(reason).toContain("no-protected-push hook refuses this gh api graphql call")
    expect(reason).toContain("bun run pr:merge <n>")
    expect(reason).toContain("git push")
  })

  test.each([
    ["a read query", "gh api graphql -f query='query { viewer { login } }'"],
    [
      "a thread resolve",
      `gh api graphql -f query='mutation { resolveReviewThread(input: {threadId: "x"}) { clientMutationId } }'`,
    ],
  ])("runs: %s", async (_, command) => {
    expect(await as("worker", command)).toBeUndefined()
  })
})

// The writes the sessions' own calls send (#3437): each other write to the factory's repository is refused, its path read as GitHub routes it, past its dot segments.
describe("a gh api write to the factory's repository off the hook's list is refused", () => {
  test.each([
    ["a step back", "gh api -X DELETE repos/made-up/app/branches/x/../canary/protection"],
    ["a dot before the branch", "gh api -X DELETE repos/made-up/app/branches/./canary/protection"],
    ["a dot after the branch", "gh api -X DELETE repos/made-up/app/branches/canary/./protection"],
    [
      "an encoded step back",
      "gh api -X DELETE repos/made-up/app/branches/x/%2E%2E/canary/protection",
    ],
    [
      "a twice-encoded step back",
      "gh api -X DELETE repos/made-up/app/branches/x/%252E%252E/canary/protection",
    ],
    [
      "a step back over a backslash",
      "gh api -X DELETE 'repos/made-up/app/branches/x\\..\\canary/protection'",
    ],
    [
      "a ref move past a step back",
      "gh api -X PATCH repos/made-up/app/git/refs/heads/x/../canary -f sha=abc",
    ],
    [
      "a step back from another repository",
      "gh api -X PUT repos/made-up/other/../app/pulls/5/merge",
    ],
    [
      "a step back to another repository",
      "gh api -X POST repos/made-up/app/issues/../../other/issues/5/comments -f body=x",
    ],
  ])("a dot segment: %s", async (_, command) => {
    const reason = await as("worker", command, dirs.other)
    expect(reason).toContain("no-protected-push hook refuses this gh api")
    expect(reason).toContain("dot segment")
  })

  test.each([
    ["a default branch change", "gh api -X PATCH repos/made-up/app -f default_branch=work"],
    ["a branch update of a pull request", "gh api -X PUT repos/made-up/app/pulls/5/update-branch"],
    [
      "a file written to a work branch",
      "gh api -X PUT repos/made-up/app/contents/x -f branch=work -f message=m -f content=eA==",
    ],
    ["a merge into a work branch", "gh api repos/made-up/app/merges -f base=work -f head=feature"],
    ["a work branch moved", "gh api -X PATCH repos/made-up/app/git/refs/heads/work -f sha=abc"],
    [
      "a work branch renamed",
      "gh api -X POST repos/made-up/app/branches/work/rename -f new_name=x",
    ],
    [
      "a work branch's protection deleted",
      "gh api -X DELETE repos/made-up/app/branches/work/protection",
    ],
    ["a label of the repository made", "gh api repos/made-up/app/labels -f name=x"],
    ["a path in another case", "gh api repos/made-up/app/Issues/5/comments -f body=x"],
  ])("%s", async (_, command) => {
    const reason = await as("worker", command, dirs.other)
    expect(reason).toContain("is not on the hook's list of gh api writes (API_WRITES")
    expect(reason).toContain("gated line")
  })

  test("a write naming the repository by its id", async () => {
    expect(await as("worker", "gh api repositories/5/merges -f base=canary -f head=x")).toContain(
      "names a repository by its id",
    )
  })

  test.each([
    ["an issue comment", "gh api repos/made-up/app/issues/5/comments -F body=@x.md"],
    ["a label added", "gh api repos/made-up/app/issues/5/labels -f 'labels[]=Review • 4/5'"],
    [
      "a label removed by its encoded name",
      "gh api -X DELETE repos/made-up/app/issues/5/labels/Review%20%E2%80%A2%204%2F5",
    ],
    ["a review", "gh api repos/made-up/app/pulls/5/reviews --input $S/canary.json"],
    ["a body edit", "gh api -X PATCH repos/made-up/app/pulls/5 -F body=@x.md"],
    ["a thread reply", "gh api -X POST repos/made-up/app/pulls/5/comments/7/replies -F body=@x.md"],
    [
      "the ship step's tag",
      "gh api -X POST repos/made-up/app/git/refs -f ref=refs/tags/v1.2.3 -f sha=abc",
    ],
    ["a work branch deleted", "gh api -X DELETE repos/made-up/app/git/refs/heads/work"],
    ["a run approved", "gh api -X POST repos/made-up/app/actions/runs/9/approve"],
    ["a read past a step back", "gh api repos/made-up/app/branches/x/../canary/protection"],
    [
      "another repository's write past a step back",
      "gh api -X DELETE repos/made-up/other/branches/x/../canary/protection",
    ],
    ["another repository's write off the list", "gh api -X PATCH repos/made-up/other -f x=y"],
    ["a write outside any repository", "gh api markdown -f text=x"],
  ])("runs: %s", async (_, command) => {
    expect(await as("worker", command.replace("$S", scratch), dirs.other)).toBeUndefined()
  })

  test("a listed write that moves canary stays refused", async () => {
    expect(
      await as("worker", "gh api -X DELETE repos/made-up/app/git/refs/heads/canary", dirs.other),
    ).toContain("it writes canary of made-up/app")
  })
})

// A method the hook cannot read is no method on the list, since xargs' words or a variable may make it a DELETE or a PATCH with fields.
// A `..` -I's string gives may move another repository's write to the factory's, so its refusal names the call per item that runs.
describe("a gh api write whose endpoint -I's string builds", () => {
  test.each([
    ["a comment", "cat list | xargs -I{} gh api repos/made-up/other/issues/{}/comments -f body=x"],
    ["a merge", "cat list | xargs -I{} gh api -X PUT repos/made-up/other/pulls/{}/merge"],
    [
      "the factory's issue closed",
      "cat list | xargs -I{} gh api -X PATCH repos/made-up/app/issues/{} -f state=closed",
    ],
  ])("%s is refused, naming one call per item", async (_, command) => {
    const reason = await as("worker", command, dirs.other)
    expect(reason).toContain("builds its endpoint")
    expect(reason).toContain(
      "one gh api call per item, as gh api repos/<owner>/<repo>/issues/5/comments -f body=x; gh api repos/<owner>/<repo>/issues/6/comments -f body=x",
    )
  })

  test.each([
    ["chronic", "cat list | xargs -I{} chronic gh api -X PUT repos/made-up/app/collaborators/{}"],
    ["unbuffer", "cat list | xargs -I{} unbuffer gh api -X PUT repos/made-up/app/collaborators/{}"],
    [
      "chronic with a read input",
      "echo canary | xargs -I{} chronic gh api -X DELETE repos/made-up/app/branches/{}/protection",
    ],
    [
      "chronic on another repository",
      "cat list | xargs -I{} chronic gh api -X PUT repos/made-up/other/{}",
    ],
    [
      "a read xargs' appended words may give a method",
      "cat list | xargs chronic gh api -X GET repos/made-up/app/git/refs/heads/canary",
    ],
    [
      "a read under -n2",
      "cat list | xargs -n2 chronic gh api -X GET repos/made-up/app/git/refs/heads/canary",
    ],
    [
      "a read past -J's string",
      "cat list | xargs -J % chronic gh api -X GET repos/made-up/app/git/refs/heads/canary %",
    ],
    [
      "a read past -I's one argument",
      "cat list | xargs -I{} chronic gh api -X GET repos/made-up/app/pulls/5 {}",
    ],
    [
      "a read whose endpoint -I's string fills",
      "cat list | xargs -I{} chronic gh api repos/made-up/app/pulls/{}",
    ],
    [
      "a read with gh's placeholder",
      "cat list | xargs -I{} chronic gh api repos/{owner}/{repo}/pulls/5",
    ],
    [
      "a read with a header",
      "cat list | xargs -I{} chronic gh api repos/made-up/app/pulls/5 -H 'X: y'",
    ],
    ["another gh command", "cat list | xargs -I{} chronic gh pr view 5"],
    [
      "a write past watch, whose sh -c line splits the input again",
      "cat list | xargs -I{} watch gh api repos/made-up/app/git/refs/heads/{}",
    ],
    [
      "a read past watch whose endpoint -I's string fills",
      "cat list | xargs -I{} watch gh api repos/made-up/app/pulls/{}",
    ],
  ])("is refused past a program the hook does not follow: %s", async (_, command) => {
    expect(await as("worker", command, dirs.other)).toContain(
      "a program the hook does not follow, so it gets no reading of the input and runs there only as a literal read",
    )
  })

  test.each([
    [
      "rg's --pre",
      "cat list | xargs rg --pre gh api -X DELETE repos/made-up/app/git/refs/heads/canary",
    ],
    [
      "rg's --pre=",
      "cat list | xargs rg --pre=gh api -X DELETE repos/made-up/app/git/refs/heads/canary",
    ],
    [
      "ack's --pager",
      "cat list | xargs ack --pager gh api -X DELETE repos/made-up/app/git/refs/heads/canary",
    ],
    [
      "ag's --pager abbreviated",
      "cat list | xargs -I{} ag --pag 'gh api -X DELETE repos/made-up/app/git/refs/heads/main' pat f",
    ],
    [
      "ack's --pager abbreviated",
      "cat list | xargs ack --pag='gh api -X DELETE repos/made-up/app/git/refs/heads/main' pat",
    ],
    [
      "ag's pager after a ;",
      "cat list | xargs -I{} ag --pager='true;gh api -X DELETE repos/made-up/app/git/refs/heads/main' pat f",
    ],
    [
      "ag's pager inside sh -c's quotes",
      `cat list | xargs -I{} ag --pager='sh -c "gh api -X DELETE repos/made-up/app/git/refs/heads/main"' pat f`,
    ],
    [
      "ack's pager in a subshell",
      "cat list | xargs -I{} ack --pager='(gh api -X DELETE repos/made-up/app/git/refs/heads/main)' pat f",
    ],
    [
      "ag's pager in a command substitution",
      "cat list | xargs -I{} ag --pag='$(gh api -X DELETE repos/made-up/app/git/refs/heads/main)' pat f",
    ],
    [
      "ag's pager naming GH",
      "cat list | xargs -I{} ag --pager='true;GH api -X DELETE repos/made-up/app/git/refs/heads/main' pat f",
    ],
    [
      "ack's pager naming Gh",
      "cat list | xargs -I{} ack --pager='Gh api -X DELETE repos/made-up/app/git/refs/heads/main' pat f",
    ],
    [
      "ag's pager naming g\\h",
      "cat list | xargs -I{} ag --pager='g\\h api -X DELETE repos/made-up/app/git/refs/heads/main' pat f",
    ],
    [
      `ag's pager naming "g"h`,
      `cat list | xargs -I{} ag --pager='"g"h api -X DELETE repos/made-up/app/git/refs/heads/main' pat f`,
    ],
    ["ag's pager naming high", "cat list | xargs -I{} ag --pager='true;high' pat f"],
    ["ag's pager naming no gh", "cat list | xargs -I{} ag --page=less pat f"],
  ])(
    "is refused when ag or ack carries a pager or rg a --pre, whatever it names: %s",
    async (_, command) => {
      expect(await as("worker", command, dirs.other)).toContain("runs a program from its")
    },
  )

  test.each([
    ["rg naming gh with no option", "cat list | xargs rg gh"],
    ["rg naming gh after its --", "cat list | xargs rg -e x -- gh"],
    ["ag naming gh with plain options", "cat list | xargs -I{} ag -i -l gh {}"],
    ["rg naming GH", "cat list | xargs rg GH"],
  ])("is refused when rg, ag or ack names gh, since each may run it: %s", async (_, command) => {
    expect(await as("worker", command, dirs.other)).toContain(
      "a program the hook does not follow, so it gets no reading of the input and runs there only as a literal read",
    )
  })

  test.each([
    ["grep", "cat list | xargs grep -l gh"],
    ["wc", "cat list | xargs wc -l gh"],
  ])("runs: %s naming gh, which runs no program", async (_, command) => {
    expect(await as("worker", command, dirs.other)).toBeUndefined()
  })

  test.each([
    ["high", "cat list | xargs -I{} ag high {}"],
    ["HIGH", "cat list | xargs rg HIGH"],
    ["gh-pages", "cat list | xargs -I{} ag gh-pages {}"],
    ["night", "cat list | xargs -I{} ack night {}"],
    ["x.gh", "cat list | xargs -I{} ag x.gh {}"],
    ["g\\h", "cat list | xargs -I{} ag 'g\\h' {}"],
  ])("runs: a plain search for %s, with no pager or --pre", async (_, command) => {
    expect(await as("worker", command, dirs.other)).toBeUndefined()
  })

  test.each([
    [
      "on the factory's repository",
      "cat list | xargs -I{} chronic gh api repos/made-up/app/pulls/5 --jq .state",
    ],
    [
      "with -X GET on another repository",
      "cat list | xargs -I{} chronic gh api -X GET repos/made-up/other/pulls/5",
    ],
  ])("runs: a literal read past a program the hook does not follow %s", async (_, command) => {
    expect(await as("worker", command, dirs.other)).toBeUndefined()
  })

  test.each([
    [
      "op run",
      "echo 5 | xargs -I{} op run -- gh api -X PATCH repos/made-up/app/issues/{} -f state=closed",
    ],
    [
      "uv run",
      "echo 5 | xargs -I{} uv run gh api -X PATCH repos/made-up/app/issues/{} -f state=closed",
    ],
    [
      "run-slot.sh",
      "echo 5 | xargs -I{} ~/.playground/ops/run-slot.sh me -- gh api -X PATCH repos/made-up/app/issues/{} -f state=closed",
    ],
  ])("runs: a listed write it reads past %s, which it follows", async (_, command) => {
    expect(await as("worker", command, dirs.other)).toBeUndefined()
  })

  test("an unread input past uv run still builds its endpoint", async () => {
    expect(
      await as(
        "worker",
        "cat list | xargs -I{} uv run gh api -X PATCH repos/made-up/app/issues/{}",
        dirs.other,
      ),
    ).toContain("builds its endpoint")
  })

  test.each([
    [
      "a listed write",
      "echo 5 | xargs -I{} gh api -X PATCH repos/made-up/app/issues/{} -f state=closed",
    ],
  ])("runs on the factory's repository with an input it reads: %s", async (_, command) => {
    expect(await as("worker", command, dirs.other)).toBeUndefined()
  })

  test.each([
    [
      "an unlisted write",
      "echo 5 | xargs -I{} gh api -X PUT repos/made-up/app/pulls/{}/update-branch",
      "API_WRITES",
    ],
    [
      "a step back it reads",
      "echo ../../x/y | xargs -I{} gh api -X PATCH repos/made-up/app/issues/{}",
      "dot segment",
    ],
    [
      "canary it reads",
      "echo canary | xargs -I{} gh api -X DELETE repos/made-up/app/git/refs/heads/{}",
      "it writes canary",
    ],
  ])("is judged as filled on the factory's repository: %s", async (_, command, says) => {
    expect(await as("worker", command, dirs.other)).toContain(says)
  })

  test("runs: one call per item, each endpoint spelled out", async () => {
    expect(
      await as(
        "worker",
        "gh api repos/made-up/other/issues/5/comments -f body=x; gh api repos/made-up/other/issues/6/comments -f body=x",
        dirs.other,
      ),
    ).toBeUndefined()
  })
})

describe("a gh api write whose method the hook cannot read is refused on the factory's repository", () => {
  test.each([
    [
      "a read past -I's one argument",
      "cat list | xargs -I{} gh api -X GET repos/made-up/app/pulls/5 {}",
    ],
    [
      "a comment past -I's one argument",
      "cat list | xargs -I{} gh api -X POST repos/made-up/app/issues/5/comments -f body=x {}",
    ],
  ])("%s names the forms that run", async (_, command) => {
    const reason = await as("worker", command, dirs.other)
    expect(reason).toContain("whose method it cannot read")
    expect(reason).toContain("xargs -I{} gh api repos/<owner>/<repo>/pulls/{}")
    expect(reason).toContain("while read n; do gh api repos/<owner>/<repo>/pulls/$n; done < list")
  })

  test.each([
    ["a variable's method on a listed path", 'gh api -X "$M" repos/made-up/app/issues/5'],
    [
      "-I's string as the method on a listed path",
      "cat list | xargs -I{} gh api -X {} repos/made-up/app/issues/5",
    ],
    [
      "-I's string as the method on an unlisted path",
      "cat list | xargs -I{} gh api -X {} repos/made-up/app/pulls/5/update-branch",
    ],
  ])("%s", async (_, command) => {
    expect(await as("worker", command, dirs.other)).toContain("whose method it cannot read")
  })

  test("a branch-moving route keeps its own refusal", async () => {
    expect(
      await as(
        "worker",
        "cat list | xargs -I{} gh api -X {} repos/made-up/app/git/refs/heads/canary",
        dirs.other,
      ),
    ).toContain("canary of made-up/app")
  })

  test.each([
    ["-I's string inside the endpoint", "cat list | xargs -I{} gh api repos/made-up/app/pulls/{}"],
    ["a shell loop", "while read n; do gh api repos/made-up/app/pulls/$n; done < list"],
    [
      "another repository's read past -I's one argument",
      "cat list | xargs -I{} gh api -X GET repos/made-up/other/pulls/5 {}",
    ],
  ])("runs: %s", async (_, command) => {
    expect(await as("worker", command, dirs.other)).toBeUndefined()
  })
})

// The mutations the sessions' own calls run (#3438), on any repository, since a node id names none.
describe("a gh api graphql mutation off the hook's list is refused on any repository", () => {
  const run = (field: string) =>
    `gh api graphql -f query='mutation { ${field}(input: {id: "x"}) { clientMutationId } }'`
  test.each([
    "createBranchProtectionRule",
    "createPullRequest",
    "createRepositoryRuleset",
    "deleteBranchProtectionRule",
    "deleteRepositoryRuleset",
    "updateBranchProtectionRule",
    "updateRepositoryRuleset",
  ])("%s", async (field) => {
    for (const dir of [dirs.app, dirs.other]) {
      const reason = await as("worker", run(field), dir)
      expect(reason).toContain(`it runs the mutation ${field}, which is not on the hook's list`)
      expect(reason).toContain("MUTATIONS in scripts/hooks/no-protected-push.ts")
      expect(reason).toContain("gated line")
    }
  })

  test.each([
    [
      "an alias beside a listed one",
      `gh api graphql -f query='mutation M($t: ID!) { a: resolveReviewThread(input: {threadId: $t}) { clientMutationId } b: deleteBranchProtectionRule(input: {branchProtectionRuleId: "x"}) @include(if: true) { clientMutationId } }'`,
    ],
    [
      "a step back to graphql",
      `gh api x/../graphql -f query='mutation { deleteBranchProtectionRule(input: {branchProtectionRuleId: "x"}) { clientMutationId } }'`,
    ],
    [
      "graphql in capitals",
      `gh api GRAPHQL -f query='mutation { deleteBranchProtectionRule(input: {branchProtectionRuleId: "x"}) { clientMutationId } }'`,
    ],
    [
      "comments holding a block string's quotes",
      `gh api graphql -f query='# """\nmutation { deleteBranchProtectionRule(input: {branchProtectionRuleId: "x"}) { clientMutationId } }\n# """'`,
    ],
    [
      "--input's JSON",
      `echo '{"query": "mutation($id: ID!) { deleteRepositoryRuleset(input: {repositoryRulesetId: $id}) { clientMutationId } }", "variables": {"id": "x"}}' | gh api graphql --input -`,
    ],
    [
      "--input's JSON from echo with an escaped quote, which echo keeps (issue 3654)",
      String.raw`echo '{"query": "mutation { deleteBranchProtectionRule(input: {branchProtectionRuleId: \"x\"}) { clientMutationId } }"}' | gh api graphql --input -`,
    ],
  ])("%s", async (_, command) => {
    expect(await as("worker", command)).toContain("which is not on the hook's list")
  })

  test.each([
    [
      "a fragment in a mutation",
      `gh api graphql -f query='mutation { ...F } fragment F on Mutation { deleteBranchProtectionRule(input: {branchProtectionRuleId: "x"}) { clientMutationId } }'`,
    ],
    [
      "an inline fragment in a mutation",
      `gh api graphql -f query='mutation { ... on Mutation { deleteBranchProtectionRule(input: {branchProtectionRuleId: "x"}) { clientMutationId } } }'`,
    ],
    [
      "an open brace",
      `gh api graphql -f query='mutation { resolveReviewThread(input: {threadId: "x"}) { clientMutationId }'`,
    ],
    [
      "an open string",
      `gh api graphql -f query='mutation { resolveReviewThread(input: {threadId: "x}) }'`,
    ],
    [
      "an --input array",
      `echo '[{"query": "query { viewer { login } }"}]' | gh api graphql --input -`,
    ],
    [
      "an --input that is no JSON",
      `echo 'mutation { deleteRepositoryRuleset(input: {repositoryRulesetId: 5}) { clientMutationId } }' | gh api graphql --input -`,
    ],
    [
      "an --input from a printf format holding an escaped quote, which zsh and bash print apart (issue 3654)",
      String.raw`printf '{"query": "mutation { minimizeComment(input: {subjectId: \"x\", classifier: OUTDATED}) { clientMutationId } }"}' | gh api graphql --input -`,
    ],
  ])("a query it cannot read: %s", async (_, command) => {
    expect(await as("worker", command)).toContain("it sends a query the hook cannot read")
  })

  test.each([
    [
      "a read of the schema's mutations",
      `gh api graphql -f query='{ __schema { mutationType { fields { name } } } }'`,
    ],
    [
      "a reply and a resolve under aliases from a file",
      `gh api graphql -F query=@$S/reply.graphql`,
    ],
    [
      "a reply whose body names a refused mutation",
      `gh api graphql -f query='mutation { addPullRequestReviewThreadReply(input: {pullRequestReviewThreadId: "x", body: "deleteBranchProtectionRule(x) { } stays refused"}) { clientMutationId } }'`,
    ],
    [
      "a comment minimized",
      `gh api graphql -f query='mutation($id: ID!) { minimizeComment(input: {subjectId: $id, classifier: OUTDATED}) { clientMutationId } }' -f id=x`,
    ],
    [
      "a pull request out of the merge queue",
      `gh api graphql -f query='mutation { dequeuePullRequest(input: {id: "x"}) { clientMutationId } }'`,
    ],
    [
      "a discussion's comment",
      `gh api graphql -f query='mutation($id: ID!, $body: String!) { addDiscussionComment(input: {discussionId: $id, body: $body}) { comment { id } } }' -f id=x -f body=Approved`,
    ],
    [
      "--input's JSON with a discussion's comment",
      `echo '{"query": "mutation($id: ID!, $body: String!) { addDiscussionComment(input: {discussionId: $id, body: $body}) { comment { id } } }", "variables": {"body": "Approved", "id": "x"}}' | gh api graphql --input -`,
    ],
    [
      "--input's JSON with a listed mutation",
      `echo '{"query": "mutation($id: ID!) { resolveReviewThread(input: {threadId: $id}) { clientMutationId } }", "variables": {"id": "x"}}' | gh api graphql --input -`,
    ],
    [
      "--input's JSON from echo with a discussion's comment whose body is an escaped quote (issue 3654)",
      String.raw`echo '{"query": "mutation { addDiscussionComment(input: {discussionId: \"x\", body: \"Approved\"}) { comment { id } } }"}' | gh api graphql --input -`,
    ],
    [
      "--input's JSON from echo with a comment minimized by an escaped quote (issue 3654)",
      String.raw`echo '{"query": "mutation { minimizeComment(input: {subjectId: \"x\", classifier: OUTDATED}) { clientMutationId } }"}' | gh api graphql --input -`,
    ],
    [
      "--input's JSON from echo with a read and a key holding an escaped quote (issue 3654)",
      String.raw`echo '{"query": "query { viewer { login } }", "note": "a \"b\""}' | gh api graphql --input -`,
    ],
  ])("runs: %s", async (_, command) => {
    expect(await as("worker", command.replace("$S", scratch), dirs.other)).toBeUndefined()
  })
})

// A mutation the list refuses queues one line to the dispatcher, so a step that needs a new one gets a ruling at once; a queue write that fails or hangs leaves the verdict as it was.
describe("a mutation off the list tells the dispatcher", () => {
  const refused = `gh api graphql -f query='mutation { deleteBranchProtectionRule(input: {branchProtectionRuleId: "x"}) { clientMutationId } }'`
  const lines = async (dir: string) =>
    (
      await Bun.file(join(dir, "ops", "outbox", "ops-hook-refusal.jsonl"))
        .text()
        .catch(() => "")
    )
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as { job: string; text: string; to: string })
  const fresh = async (name: string) =>
    storeWith(join(scratch, name), {}, { "factory.repo": "made-up/app" })

  test("this file's refusals queue their lines in its own scratch data folder", async () => {
    expect(data.startsWith(scratch)).toBe(true)
    await as("worker", refused)
    expect((await lines(data)).length).toBeGreaterThan(0)
  })

  test("one line to the dispatcher, naming the session and the mutation", async () => {
    const dir = await fresh("tell")
    await Bun.write(
      join(dir, "roster.json"),
      JSON.stringify({ agents: [{ kind: "dispatcher", name: "alpha", status: "working" }] }),
    )
    const reason = await as("worker", refused, dirs.app, { PLAYGROUND_DATA_DIR: dir })
    expect(reason).toContain("The dispatcher has a line about this refusal.")
    const [line, ...more] = await lines(dir)
    expect(more).toEqual([])
    expect(line?.to).toBe("alpha")
    expect(line?.job).toBe("hook-refusal")
    expect(line?.text).toContain("deleteBranchProtectionRule")
    expect(line?.text).toContain(dirs.app)
  })

  test.each([
    [
      "a listed mutation",
      `gh api graphql -f query='mutation { resolveReviewThread(input: {threadId: "x"}) { clientMutationId } }'`,
    ],
    [
      "a merge, which has its own route",
      `gh api graphql -f query='mutation { mergePullRequest(input: {pullRequestId: "x"}) { clientMutationId } }'`,
    ],
    ["a REST write off the list", "gh api -X PATCH repos/made-up/app -f default_branch=work"],
  ])("no line for %s", async (_, command) => {
    const dir = await fresh(`quiet-${command.length}`)
    await as("worker", command, dirs.app, { PLAYGROUND_DATA_DIR: dir })
    expect(await lines(dir)).toEqual([])
  })

  test("a queue write that fails leaves the refusal as it was", async () => {
    const dir = await fresh("failed")
    await mkdir(join(dir, "ops"), { recursive: true })
    await Bun.write(join(dir, "ops", "outbox"), "a file where the folder goes\n")
    const reason = await as("worker", refused, dirs.app, { PLAYGROUND_DATA_DIR: dir })
    expect(reason).toContain("it runs the mutation deleteBranchProtectionRule")
    expect(reason).not.toContain("The dispatcher has a line")
  })

  test("a queue write that hangs leaves the refusal as it was, past TELL_MS alone", async () => {
    const dir = await fresh("hung")
    const outbox = join(dir, "ops", "outbox")
    await mkdir(outbox, { recursive: true })
    const fifo = join(outbox, "ops-hook-refusal.jsonl")
    expect(Bun.spawnSync(["mkfifo", fifo]).exitCode).toBe(0)
    const start = performance.now()
    const reason = await as("worker", refused, dirs.app, { PLAYGROUND_DATA_DIR: dir })
    const took = performance.now() - start
    // the write waits on the pipe for a reader, which this open and close gives it
    closeSync(openSync(fifo, constants.O_RDONLY | constants.O_NONBLOCK))
    expect(reason).toContain("it runs the mutation deleteBranchProtectionRule")
    expect(reason).not.toContain("The dispatcher has a line")
    expect(took).toBeGreaterThanOrEqual(TELL_MS - 50)
    expect(took).toBeLessThan(TELL_MS + 3000)
  })
})

describe("a GitHub tool's write to main or canary of the factory's repository is refused", () => {
  const app = { owner: "made-up", repo: "app" }
  test.each([
    ["a merge for a worker", "merge_pull_request", { ...app, pullNumber: 5 }, "worker"],
    [
      "a merge for the Builder",
      "merge_pull_request",
      { ...app, merge_method: "squash", pullNumber: 5 },
      "builder",
    ],
    [
      "files pushed to main",
      "push_files",
      { ...app, branch: "main", files: [], message: "m" },
      "worker",
    ],
    [
      "a file written to canary",
      "create_or_update_file",
      { ...app, branch: "canary", content: "x", message: "m", path: "x" },
      "worker",
    ],
    ["a file deleted with no branch", "delete_file", { ...app, message: "m", path: "x" }, "worker"],
    [
      "a file written with no repository named",
      "create_or_update_file",
      { branch: "main", content: "x", message: "m", path: "x" },
      "worker",
    ],
  ])("%s", async (_, name, input, session) => {
    expect(await tool(`mcp__github-shared__${name}`, input, session)).toContain(
      "no-protected-push hook refuses mcp__github-shared__",
    )
  })

  test.each([
    [
      "files pushed to the work branch",
      "mcp__github-shared__push_files",
      { ...app, branch: "work", files: [], message: "m" },
    ],
    [
      "a merge in another repository",
      "mcp__github-shared__merge_pull_request",
      { owner: "made-up", pullNumber: 5, repo: "other" },
    ],
    [
      "a branch made in another repository",
      "mcp__github-shared__create_branch",
      { branch: "x", from_branch: "main", owner: "made-up", repo: "other" },
    ],
    ["a read", "mcp__github-shared__get_file_contents", { ...app, path: "x" }],
    ["another server's write", "mcp__linear-shared__save_issue", { title: "x" }],
  ])("runs: %s", async (_, name, input) => {
    expect(await tool(name, input)).toBeUndefined()
  })
})

// no-playground-leak's own process takes the GitHub tools, so it runs this check on them too.
test("no-playground-leak's process refuses a GitHub tool's merge on the factory's repository", async () => {
  const proc = Bun.spawn(
    ["bun", "--no-env-file", join(import.meta.dir, "../../../scripts/hooks/no-playground-leak.ts")],
    {
      env: {
        ...process.env,
        CLAUDE_CONFIG_DIR: config(),
        PLAYGROUND_DATA_DIR: data,
        PLAYGROUND_ROLE: "worker",
      },
      stderr: "pipe",
      stdin: new TextEncoder().encode(
        JSON.stringify({
          hook_event_name: "PreToolUse",
          session_id: "s-worker",
          tool_input: { owner: "made-up", pullNumber: 5, repo: "app" },
          tool_name: "mcp__github-shared__merge_pull_request",
        }),
      ),
      stdout: "pipe",
    },
  )
  expect(await proc.exited).toBe(2)
  expect(await new Response(proc.stderr).text()).toContain("no-protected-push hook refuses")
})

// A ready mark hands a PR on to the owner or to merge-on-ready, so it goes through pr:ready, which first reads its threads (#3604).
describe("a ready mark outside pr:ready is refused, on every repository and for every role", () => {
  const READY = "no-protected-push hook refuses"
  test.each([
    ["by number", "gh pr ready 5", () => dirs.app],
    ["the current branch's", "gh pr ready", () => dirs.app],
    ["by URL", "gh pr ready https://github.com/made-up/other/pull/5", () => dirs.app],
    ["with -R", "gh pr ready 5 -R made-up/other", () => dirs.app],
    ["with --repo=", "gh pr ready --repo=made-up/other 5", () => dirs.app],
    ["in another repository's checkout", "gh pr ready 5", () => dirs.other],
    ["through run-slot", "~/.playground/ops/run-slot.sh w -- gh pr ready 5", () => dirs.app],
    ["through bash -c", "bash -c 'gh pr ready 5'", () => dirs.app],
    ["through xargs", "echo 5 | xargs gh pr ready", () => dirs.app],
    // gh reads a bool flag's last value, so a later false turns the pass flag off and the call marks the PR ready
    ["--undo turned off again", "gh pr ready 5 --undo --undo=false", () => dirs.app],
    ["-h turned off by --help=false", "gh pr ready 5 -h --help=false", () => dirs.app],
    ["--help turned off again", "gh pr ready 5 --help --help=false", () => dirs.app],
    ["--undo beside a word built at run time", 'gh pr ready 5 --undo "$FLAG"', () => dirs.app],
    ["--undo after --, where it is no flag", "gh pr ready 5 -- --undo", () => dirs.app],
    [
      "the GraphQL mutation",
      `gh api graphql -f query='mutation { markPullRequestReadyForReview(input: {pullRequestId: "x"}) { clientMutationId } }'`,
      () => dirs.app,
    ],
  ])("%s", async (_, command, dir) => {
    for (const session of ["builder", "worker"] as const) {
      const reason = await as(session, command, dir())
      expect(reason).toContain(READY)
      expect(reason).toContain("bun run --cwd")
      expect(reason).toContain("pr:ready")
    }
  })

  test("the GraphQL mutation tells the dispatcher nothing, since it has its own route", async () => {
    const reason = await as(
      "worker",
      `gh api graphql -f query='mutation { markPullRequestReadyForReview(input: {pullRequestId: "x"}) { clientMutationId } }'`,
    )
    expect(reason).not.toContain("The dispatcher has a line")
  })

  test.each([
    ["back to draft", "gh pr ready 5 --undo"],
    ["its help", "gh pr ready --help"],
    ["pr:merge, whose ready runs as its own child", "bun run pr:merge 5"],
    ["pr:ready", "bun run pr:ready 5 -R made-up/other"],
  ])("runs: %s", async (_, command) => {
    expect(await as("worker", command)).toBeUndefined()
  })

  test("the GitHub tool's update_pull_request with draft false is refused, on any repository", async () => {
    for (const repo of ["app", "other"])
      expect(
        await tool("mcp__github-shared__update_pull_request", {
          draft: false,
          owner: "made-up",
          pullNumber: 5,
          repo,
        }),
      ).toContain("pr:ready")
  })

  test.each([
    ["draft true", { draft: true }],
    ["no draft field", { title: "x" }],
  ])("runs: update_pull_request with %s", async (_, patch) => {
    expect(
      await tool("mcp__github-shared__update_pull_request", {
        owner: "made-up",
        pullNumber: 5,
        repo: "other",
        ...patch,
      }),
    ).toBeUndefined()
  })
})

describe("a contents-API write to another repository is refused (PG-3898)", () => {
  // GitHub writes a contents-API commit under the token account's email and signs it with no key of the owner's
  test.each([
    ["a PUT by -X", "gh api -X PUT repos/made-up/other/contents/x -f message=m -f content=Zg=="],
    [
      "a PUT by -X joined",
      "gh api -XPUT repos/made-up/other/contents/x -f message=m -f content=Zg==",
    ],
    [
      "a PUT by --method",
      "gh api --method PUT repos/made-up/other/contents/x -f message=m -f content=Zg==",
    ],
    [
      "a PUT by --method=",
      "gh api --method=PUT repos/made-up/other/contents/x -f message=m -f content=Zg==",
    ],
    ["a DELETE by -X", "gh api -X DELETE repos/made-up/other/contents/x -f message=m -f sha=abc"],
    [
      "a DELETE by --method",
      "gh api --method DELETE repos/made-up/other/contents/x -f message=m -f sha=abc",
    ],
    ["a method -f implies", "gh api repos/made-up/other/contents/x -f message=m -f content=Zg=="],
    ["a method -F implies", "gh api repos/made-up/other/contents/x -F message=m -F content=@f"],
    ["a method --input implies", `gh api repos/made-up/other/contents/x --input ${"$S"}/body.json`],
    ["a method --input - implies", "gh api repos/made-up/other/contents/x --input - < body.json"],
    [
      "a lowercase method",
      "gh api -X put repos/made-up/other/contents/x -f message=m -f content=Zg==",
    ],
    [
      "a leading slash",
      "gh api -X PUT /repos/made-up/other/contents/x -f message=m -f content=Zg==",
    ],
    [
      "a full URL",
      "gh api -X PUT https://api.github.com/repos/made-up/other/contents/x -f message=m",
    ],
    ["a nested path", "gh api -X PUT repos/made-up/other/contents/a/b/c.md -f message=m"],
    ["a path in another case", "gh api -X PUT repos/made-up/other/Contents/x -f message=m"],
    [
      "a dot segment into it",
      "gh api -X PUT repos/made-up/other/issues/../contents/x -f message=m",
    ],
    ["a repository of another owner", "gh api -X PUT repos/someone/notes/contents/x -f message=m"],
    ["under op run", "op run -- gh api -X PUT repos/made-up/other/contents/x -f message=m"],
    ["after a cd", "cd /tmp && gh api -X PUT repos/made-up/other/contents/x -f message=m"],
  ])("%s", async (_, command) => {
    const reason = await as("worker", command.replace("$S", scratch))
    expect(reason).toContain("no-protected-push hook refuses this gh api")
    expect(reason).toContain("contents API")
    expect(reason).toContain("local clone")
  })

  test("a PUT by {owner}/{repo} from another repository's folder", async () => {
    const reason = await as(
      "worker",
      "gh api -X PUT repos/{owner}/{repo}/contents/x -f message=m -f content=Zg==",
      dirs.other,
    )
    expect(reason).toContain("contents API")
  })

  test("a builder's PUT is refused too", async () => {
    const reason = await as("builder", "gh api -X PUT repos/made-up/other/contents/x -f message=m")
    expect(reason).toContain("contents API")
  })

  test("a method the hook cannot read", async () => {
    const reason = await as(
      "worker",
      'gh api -X "$M" repos/made-up/other/contents/x -f message=m -f content=Zg==',
    )
    expect(reason).toContain("no-protected-push hook refuses this gh api")
    expect(reason).toContain("contents API")
  })

  test.each([
    ["a GET", "gh api repos/made-up/other/contents/README.md"],
    ["a GET by -X", "gh api -X GET repos/made-up/other/contents/README.md -f ref=main"],
    ["a GET by --method", "gh api --method GET repos/made-up/other/contents/x"],
    ["a HEAD", "gh api -X HEAD repos/made-up/other/contents/x"],
    ["a GET by {owner}/{repo}", "gh api repos/{owner}/{repo}/contents/x"],
    ["a GET of the contents list", "gh api repos/made-up/other/contents"],
    ["another write to another repository", "gh api repos/made-up/other/issues -f title=x"],
  ])("%s passes", async (_, command) => {
    expect(await as("worker", command)).toBeUndefined()
  })

  test.each([
    [
      "a write to a work branch",
      "gh api -X PUT repos/made-up/app/contents/x -f branch=work -f message=m -f content=eA==",
      "is not on the hook's list of gh api writes",
    ],
    [
      "a write with no branch",
      "gh api -X PUT repos/made-up/app/contents/x -f message=m -f content=Zg==",
      "it names no branch, so it writes the default branch, canary",
    ],
    [
      "a delete on canary",
      "gh api -X DELETE repos/made-up/app/contents/x -f message=m -f sha=abc -f branch=canary",
      "it writes canary",
    ],
  ])("the factory's own repository keeps its verdict: %s", async (_, command, today) => {
    const reason = await as("worker", command)
    expect(reason).toContain(today)
    expect(reason).not.toContain("contents API")
  })
})

describe("every other route to an unsigned commit on another repository (PG-3958)", () => {
  const other = { owner: "made-up", repo: "other" }
  const API = "https://api.github.com/repos/made-up/other"
  test.each([
    [
      "a GitHub tool's file write",
      "mcp__github-shared__create_or_update_file",
      { ...other, branch: "work", content: "x", message: "m", path: "x" },
    ],
    [
      "a GitHub tool's file delete",
      "mcp__github-shared__delete_file",
      { ...other, branch: "work", message: "m", path: "x", sha: "abc" },
    ],
    [
      "a GitHub tool's files pushed",
      "mcp__github-shared__push_files",
      { ...other, branch: "work", files: [], message: "m" },
    ],
  ])("refused: %s", async (_, name, input) => {
    const reason = await tool(name, input)
    expect(reason).toContain(`no-protected-push hook refuses ${name}`)
    expect(reason).toContain("made-up/other")
    expect(reason).toContain("local clone")
  })

  test("a GitHub tool's file write whose repository it cannot read names that", async () => {
    const reason = await tool("mcp__github-shared__create_or_update_file", {
      branch: "work",
      content: "x",
      message: "m",
      path: "x",
    })
    expect(reason).toContain("a repository the hook cannot read")
    expect(reason).toContain("local clone")
  })

  test.each([
    ["a commit made", "gh api -X POST repos/made-up/other/git/commits -f message=m -f tree=t"],
    ["a ref moved", "gh api -X PATCH repos/made-up/other/git/refs/heads/main -f sha=s"],
    ["a blob made by its implied method", "gh api repos/made-up/other/git/blobs -f content=x"],
  ])("refused: %s", async (_, command) => {
    const reason = await as("worker", command)
    expect(reason).toContain("no-protected-push hook refuses this gh api")
    expect(reason).toContain("git-data API")
    expect(reason).toContain("local clone")
  })

  test.each([
    ["a file write", `curl -X PUT ${API}/contents/x -d @body.json`],
    ["a commit made", `curl -X POST ${API}/git/commits -d @commit.json`],
    [
      "a repository built at run time",
      'curl -X PUT "https://api.github.com/repos/$R/contents/x" -d @b',
    ],
  ])("refused: a curl %s", async (_, command) => {
    const reason = await as("worker", command)
    expect(reason).toContain("no-protected-push hook refuses this curl")
    expect(reason).toContain("local clone")
  })

  test("a method the hook cannot read says the call may commit", async () => {
    const reason = await as(
      "worker",
      'gh api -X "$M" repos/made-up/other/contents/x -f message=m -f content=Zg==',
    )
    expect(reason).toContain("it may commit to made-up/other")
  })

  test.each([
    ["a GitHub tool's read", "mcp__github-shared__get_file_contents", { ...other, path: "x" }],
    [
      "a GitHub tool's branch made",
      "mcp__github-shared__create_branch",
      { ...other, branch: "x", from_branch: "main" },
    ],
    [
      "a GitHub tool's file write to the factory's work branch",
      "mcp__github-shared__create_or_update_file",
      { branch: "work", content: "x", message: "m", owner: "made-up", path: "x", repo: "app" },
    ],
  ])("runs: %s", async (_, name, input) => {
    expect(await tool(name, input)).toBeUndefined()
  })

  test.each([
    ["a commit read", "gh api repos/made-up/other/git/commits/abc"],
    ["a ref read", "gh api repos/made-up/other/git/refs/heads/main"],
    ["a ref deleted", "gh api -X DELETE repos/made-up/other/git/refs/heads/x"],
    ["a tag object made", "gh api repos/made-up/other/git/tags -f tag=v1 -f object=s"],
    ["a curl read", `curl ${API}/contents/x`],
    [
      "a curl read with headers",
      `curl -H 'Accept: application/vnd.github.raw' -sL ${API}/contents/x`,
    ],
    ["a curl HEAD", `curl -I ${API}/contents/x`],
    ["a curl query", `curl -G ${API}/contents/x -d ref=main`],
    ["a curl ref deleted", `curl -X DELETE ${API}/git/refs/heads/x`],
    ["a curl comment", `curl -X POST ${API}/issues/5/comments -d '{"body":"x"}'`],
    ["a curl comment with -g", `curl -g -X POST ${API}/issues/5/comments -d '{"body":"x"}'`],
    [
      "a curl write elsewhere",
      "curl -X PUT https://example.com/repos/made-up/other/contents/x -d x",
    ],
    [
      "a curl write to the factory's own contents",
      "curl -X PUT https://api.github.com/repos/made-up/app/contents/x -d @body.json",
    ],
  ])("runs: %s", async (_, command) => {
    expect(await as("worker", command)).toBeUndefined()
  })

  test("the factory's own git-data write keeps its verdict", async () => {
    const reason = await as("worker", "gh api -X POST repos/made-up/app/git/commits -f message=m")
    expect(reason).toContain("is not on the hook's list of gh api writes")
    expect(reason).not.toContain("git-data API")
  })
})

describe("a curl write past the API host's own spelling (PG-4012)", () => {
  test.each([
    ["a write to a host that starts with the API's", "api.github.com.example.com"],
    ["a write to a host whose name runs on past the API's", "api.github.comx.io"],
    ["a write whose user part is the API's host", "api.github.com@example.com"],
  ])("runs: %s", async (_, host) => {
    expect(
      await as("worker", `curl -X PUT https://${host}/repos/made-up/other/contents/x -d x`),
    ).toBeUndefined()
    expect(await as("worker", `curl -X PUT "https://${host}/$P" -d x`)).toBeUndefined()
  })

  test.each([
    ["a read by id", "curl https://api.github.com/repositories/123/contents/x"],
    [
      "a comment by id",
      `curl -X POST https://api.github.com/repositories/123/issues/5/comments -d '{"body":"x"}'`,
    ],
    [
      "a ref deleted by id",
      "curl -X DELETE https://api.github.com/repositories/123/git/refs/heads/x",
    ],
  ])("runs: %s", async (_, command) => {
    expect(await as("worker", command)).toBeUndefined()
  })

  test("a write by id names the id as the reason", async () => {
    const reason = await as(
      "worker",
      "curl -X PUT https://api.github.com/repositories/123/contents/x -d x",
    )
    expect(reason).toContain("names a repository by its id")
    expect(reason).toContain("may commit to one other than the factory's")
  })
})

describe("a curl write whose API host is spelled longer (PG-4363)", () => {
  test.each([
    ["a brace right after the host", '"https://api.github.com{/repos/made-up/other/contents/x}"'],
    ["a range right after the host", '"https://api.github.com[/-/]repos/made-up/other/contents/x"'],
    ["an empty port", "https://api.github.com:/repos/made-up/other/contents/x"],
  ])("refused: %s", async (_, url) => {
    const reason = await as("worker", `curl -X PUT ${url} -d x`)
    expect(reason).toContain("no-protected-push hook refuses this curl")
  })

  test.each([
    ["a read with a brace after the host", 'curl "https://api.github.com{/repos/made-up/other}"'],
    [
      "a comment at an empty port",
      `curl -X POST https://api.github.com:/repos/made-up/other/issues/5/comments -d '{"body":"x"}'`,
    ],
    [
      "a write to the factory's own contents at an empty port",
      "curl -X PUT https://api.github.com:/repos/made-up/app/contents/x -d x",
    ],
  ])("runs: %s", async (_, command) => {
    expect(await as("worker", command)).toBeUndefined()
  })
})

describe("a curl write whose address curl reads another way (PG-4444)", () => {
  const PATH = "repos/made-up/other/contents/x"
  const BRACED = `"https://api.github.com/{repos}/made-up/other/contents/x"`
  test.each([
    ["globbing turned back on", `-g --no-globoff -X PUT ${BRACED}`],
    [
      "globbing off for an earlier transfer alone",
      `-g https://example.com/ --next -X PUT ${BRACED}`,
    ],
    ["a brace the shell expands under -g", `-g -X PUT https://api.github.com{/${PATH},/zen}`],
    ["a brace inside the host", `-X PUT "https://api.{github}.com/${PATH}"`],
    ["a percent escape in the host", `-X PUT https://api%2egithub.com/${PATH}`],
    ["a percent escape beside a brace in the host", `-X PUT "https://api%2e{github}.com/${PATH}"`],
    ["one slash after the scheme", `-X PUT https:/api.github.com/${PATH}`],
    ["three slashes after the scheme", `-X PUT https:///api.github.com/${PATH}`],
    ["a percent escape for a letter of the host", `-X PUT https://api.%67ithub.com/${PATH}`],
    ["a range for a letter of the host", `-X PUT "https://api.[f-h]ithub.com/${PATH}"`],
    ["a stepped range in the host", `-X PUT "https://api.[c-g:4]ithub.com/${PATH}"`],
    ["a number range in the host's escape", `-X PUT "https://api.%[66-67]ithub.com/${PATH}"`],
    [
      "a brace that closes in the path",
      `-X PUT "https://{api.github.com/repos}/made-up/other/contents/x"`,
    ],
    ["a brace that holds the slashes", `-X PUT "https:{//}api.github.com/${PATH}"`],
    ["a brace round the scheme", `-X PUT "{https}://api.github.com/${PATH}"`],
    ["a brace round the whole address", `-X PUT "{https://api.github.com/${PATH}}"`],
    ["a backslash in a brace", `-X PUT 'https://api.{\\github}.com/${PATH}'`],
    [
      "a brace whose second member is the host",
      `-X PUT "https://{example.com,api.github.com}/${PATH}"`,
    ],
    [
      "a brace whose first member names another host",
      `-X PUT "https://api.github.com{.example.com,}/${PATH}"`,
    ],
    ["a sequence the shell expands in the host", `-g -X PUT https://api.{f..h}ithub.com/${PATH}`],
    [
      "a brace the shell expands round a run-time part",
      "-g -X PUT https://api.github.com/{repos/$R/contents/x,zen}",
    ],
    ["a glob in the path alone", `-X PUT ${BRACED}`],
    ["a glob under --url", `-X PUT --url "https://api.{github}.com/${PATH}"`],
    ["a brace inside another host", `-X PUT "https://api.{gitlab}.com/${PATH}"`],
    ["a percent escape in another host", `-X PUT https://api%2eexample.com/${PATH}`],
    [
      "a brace that closes in another host's path",
      `-X PUT "https://{example.com/repos}/made-up/other/contents/x"`,
    ],
    [
      "a brace that makes the API's name the start of another host",
      `-X PUT "https://{api.github.com}.example.com/${PATH}"`,
    ],
    ["a range over many other hosts", `-X PUT "https://10.0.0.[1-254]/${PATH}"`],
    [
      "the factory's own contents under a percent escape",
      "-X PUT https://api%2egithub.com/repos/made-up/app/contents/x",
    ],
  ])("refused: %s", async (_, args) => {
    const reason = await as("worker", `curl ${args} -d x`)
    expect(reason).toContain("no-protected-push hook refuses this curl")
  })

  test.each([
    ["globbing turned off again", `--no-globoff -g -X PUT ${BRACED}`],
    ["one slash before another host", `-X PUT https:/example.com/${PATH}`],
    ["a range far past another host", `-X PUT "https://example.com/[1-99999]"`],
    ["globbing off in its long form", `--globoff -X PUT ${BRACED}`],
    ["a -g call that reads", `-g -G https://api.github.com/${PATH}`],
  ])("runs: %s", async (_, args) => {
    expect(await as("worker", `curl ${args} -d x`)).toBeUndefined()
  })
})

// The rows that hold the curl reader's conditions: with one taken out, a row here goes red (PG-4444)
describe("each part of a curl call is read as curl reads it (PG-4444)", () => {
  const HOST = "https://api.github.com"
  const PATH = "repos/made-up/other/contents/x"
  const URL = `${HOST}/${PATH}`
  test.each([
    ["-X with no data", `-X PUT ${URL}`],
    ["--request with no data", `--request PUT ${URL}`],
    ["the last of two methods", `-X GET -X PUT ${URL}`],
    ...["-d", "--data", "--data-raw", "--json", "-F", "--form", "--form-string"].map((flag) => [
      `${flag} with no method`,
      `${flag} a=b ${URL}`,
    ]),
    ["-T with no method", `-T x ${URL}`],
    ["--upload-file with no method", `--upload-file x ${URL}`],
    [
      "a transfer after -:",
      `-g https://example.com/ -: -X PUT "${HOST}/{repos}/made-up/other/contents/x"`,
    ],
    [
      "a brace in the host the reader cannot expand",
      `-g -X PUT https://api.{$H,github}.com/${PATH}`,
    ],
    ["a range in a harmless path", `-X PUT "${HOST}/[1-2]"`],
    [
      "a brace that names a harmless path first",
      `-X PUT "https://{api.github.com/zen?,api.github.com/}${PATH}"`,
    ],
    ["a repository's id, in capitals", `-X PUT ${HOST}/Repositories/123/contents/x`],
    ["a path in capitals", `-X PUT ${HOST}/Repos/made-up/other/Contents/x`],
    ["an address with no scheme", `-X PUT api.github.com/${PATH}`],
    ["an address over http", `-X PUT http://api.github.com/${PATH}`],
    ["an address in capitals", `-X PUT HTTPS://API.GITHUB.COM/${PATH}`],
    ["a user part built at run time", `-X PUT "${HOST.replace("//", "//$TOKEN@")}/${PATH}"`],
    ["a host with a trailing dot", `-X PUT https://api.github.com./${PATH}`],
    ["a run-time part right after the host", `-X PUT "${HOST}$P"`],
    ["a brace in the host over http", `-X PUT "http://api.{github}.com/${PATH}"`],
    ["a brace in the host after a scheme in capitals", `-X PUT "HTTPS://api.{github}.com/${PATH}"`],
    ["a brace in the host after three slashes", `-X PUT "https:///api.{github}.com/${PATH}"`],
    ["a host that a run-time part ends before an at sign", `-X PUT "${HOST}$X@localhost/x"`],
    ["a closing brace before an at sign", `-X PUT "${HOST}?}@"`],
    ["a user part with a question mark", `-X PUT "${HOST.replace("//", "//a?b@")}/${PATH}"`],
    ["a brace right after the host that makes another name", `-X PUT "${HOST}{a,b}/${PATH}"`],
    ["a bracket right after the host that never closes", `-X PUT "${HOST}[/${PATH}"`],
    [
      "a user part built at run time before a port",
      `-X PUT "${HOST.replace("//", "//$TOKEN@")}:443/${PATH}"`,
    ],
    ["a run-time part between two of the API's names", `-X PUT "${HOST}:$X@${HOST.slice(8)}"`],
    ["a query before an at sign", `-X PUT "${HOST}?@/{a,b}"`],
    ["a fragment before an at sign", `-X PUT "${HOST}#@/{a,b}"`],
    ["a port curl turns down", `-X PUT ${HOST}:99999/${PATH}`],
    ["a tab after a range's dash", `-X PUT "https://api.%[66-\t67]ithub.com/${PATH}"`],
    ["a brace in the host after one slash", `-X PUT "https:/api.{github}.com/${PATH}"`],
    ["an opening brace in the path", `-X PUT "${HOST}/zen{"`],
    ["a closing brace in the path", `-X PUT "${HOST}/zen}"`],
    ["a closing bracket in the path", `-X PUT "${HOST}/zen]"`],
    ["a blank after a range's dash", `-X PUT "https://api.%[66- 67]ithub.com/${PATH}"`],
    ["the first number of a range", `-X PUT "https://api.%[67-68]ithub.com/${PATH}"`],
    [
      "a stepped sequence the shell expands downwards",
      `-g -X PUT https://api.{h..f..-1}ithub.com/${PATH}`,
    ],
    [
      "a long list of sequences the shell expands",
      `-X PUT https://{a..z}{o..q}i.github.com/${PATH}`,
    ],
    [
      "a sequence the shell expands beside a run-time path",
      "-g -X PUT https://api.{f..h}ithub.com/$X",
    ],
    [
      "a list the shell expands inside another one",
      `-g -X PUT https://{example.com/a,{api,www}.github.com/${PATH}}`,
    ],
    [
      "a list the shell expands in the path under --url=",
      `-g -X PUT --url=${HOST}/repos/made-up/other/contents/{x,y}`,
    ],
    [
      "a list the shell expands in the host under --url=",
      `-g -X PUT --url=https://{api,www}.github.com/${PATH}`,
    ],
    ["a quoted brace in a list the shell expands", `-X PUT https://{"}",api}.github.com/${PATH}`],
    ["an escaped brace in a list the shell expands", `-X PUT https://{\\{,api}.github.com/${PATH}`],
    ["a quoted brace in a list under --url=", `-X PUT --url=https://{'}',api}.github.com/${PATH}`],
    [
      "two quoted braces that pair with each other",
      `-X PUT https://{api,"}x{"}.github.com/${PATH}`,
    ],
    ["a sequence from a digit to a letter", `-g -X PUT https://api.{0..z}ithub.com/${PATH}`],
    ["a sequence from a negative number", `-X PUT https://api.%6{-1..7}ithub.com/${PATH}`],
    ["a sequence from a signed number", `-X PUT https://api.%6{+1..7}ithub.com/${PATH}`],
    ["a sequence down to a negative number", `-X PUT https://api.%6{7..-1}ithub.com/${PATH}`],
    ["a sequence with a signed step", `-X PUT https://api.%6{1..7..+1}ithub.com/${PATH}`],
    ["an invisible character in the host", `-X PUT "https://api\u200d.github.com/${PATH}"`],
    ["another invisible character in the host", `-X PUT "https://api\u200c.github.com/${PATH}"`],
    ["an escape for an invisible character", `-X PUT "https://api%E2%80%8D.github.com/${PATH}"`],
    [
      "an escape for an invisible character beside a brace",
      `-X PUT "https://api%E2%80%8D.{github}.com/${PATH}"`,
    ],
    ["an escaped brace in a set of curl's", `-X PUT 'https://{\\{,api}.github.com/${PATH}'`],
    ["a colon with no port before the path", `-X PUT "${HOST.slice(8)}:/${PATH}"`],
    [
      "a comment through a brace in the host",
      `-X POST "https://api.{github}.com/repos/made-up/other/issues/5/comments" -d x`,
    ],
    [
      "an invisible character in another host",
      `-X PUT "https://api%E2%80%8D.example.com/${PATH}" -d x`,
    ],
    [
      "an upload to a long query with an at sign",
      `-T f "https://bucket.example.com?s=${"a".repeat(1100)}&u=a@b"`,
    ],
    [
      "a host that is not plain, a brace after it with globbing off, which curl itself turns down",
      '-g -X PUT "https://api.github.com{/repos/made-up/other/contents/x}" -d x',
    ],
    ["a host outside ASCII", '-X POST "https://m\u00fcnchen.example/x" -d x'],
    ["a port's set that holds another host", '-X POST "http://localhost:{1@localhost,2}/x" -d x'],
    ["a port's range of letters", '-X POST "http://localhost:[a-c]/x" -d x'],
    ["a user part in a brace", `-X PUT "https://{a@localhost/,b}@${HOST.slice(8)}/${PATH}"`],
    ["a range in the port of the API's own address", `-X PUT "${HOST}:[443-444]/zen"`],
    ["a set in a part of that port", `-X PUT "${HOST}:44{3,4}/${PATH}"`],
    ["a set the shell expands in a part of that port", `-g -X PUT ${HOST}:44{3,4}/${PATH}`],
    [
      "a port of 100,000 digits and a letter",
      `-X POST "http://localhost:${"1".repeat(100_000)}x/"`,
    ],
    ["a range in a user part", `-X PUT "${HOST}[a-c]@localhost/x"`],
    ["another host's name before the API's", `-X PUT "https://a@b@${HOST.slice(8)}/${PATH}"`],
    [
      "a brace round a run-time part in the host",
      `-X PUT "https://{$A,b}@${HOST.slice(8)}/${PATH}"`,
    ],
    ["a list the shell expands in the path under -g", `-g -X PUT ${HOST}/{${PATH},zen}`],
    ["an opening bracket in the path", `-X PUT "${HOST}/zen["`],
    ["a brace after a run-time user part", `-X PUT "https://$T@api.{github}.com/${PATH}"`],
    ["a trailing dot after a run-time user part", `-X PUT "https://$T@${HOST.slice(8)}./${PATH}"`],
    [
      "capitals after a run-time user part",
      `-X PUT "https://$T@${HOST.slice(8).toUpperCase()}/${PATH}"`,
    ],
    [
      "the API's host after a run-time part and a question mark",
      `-X PUT "$X?u:p@${HOST.slice(8)}/${PATH}"`,
    ],
    [
      "a glob on the API's host after a run-time part and a question mark",
      `-X PUT "$X?u:p@${HOST.slice(8)}{a,b}"`,
    ],
    ["a backslash in the host", `-X PUT 'https://api.github.com\\${PATH}'`],
    ["an at sign after another host's query opens", '-X POST "https://example.com?x=@y" -d x'],
    ["an at sign after another host's fragment opens", '-X POST "https://example.com#@y" -d x'],
    [
      "a scheme whose colon a sequence makes",
      `gophers{0..z}//${HOST.slice(8)}{0..z}443/_PUT%20/${PATH}`,
    ],
    [
      "a scheme whose colon a sequence down makes",
      `gophers{z..0}//${HOST.slice(8)}{z..0}443/_PUT%20/${PATH}`,
    ],
    [
      "a scheme whose colon a sequence between two signs makes",
      `gophers{+..";"}//${HOST.slice(8)}/_PUT%20/${PATH}`,
    ],
    ["a brace that holds a scheme and its colon", `{gophers:,x}//${HOST.slice(8)}/_PUT%20/${PATH}`],
    [
      "a brace that makes a scheme of its slashes",
      `"gophers:{//}api.github.com:443/_PUT%20/${PATH}"`,
    ],
    ["a scheme that sends the method alone", `-X PUT wss${HOST.slice(5)}/${PATH} -d x`],
    [
      "a scheme that sends a request of the caller's",
      `"gophers${HOST.slice(5)}:443/_PUT%20/${PATH}"`,
    ],
    ["such a scheme under -g", `-g "gophers${HOST.slice(5)}:443/_PUT%20/${PATH}"`],
    ["such a scheme with -I", `-I "gophers${HOST.slice(5)}:443/_PUT%20/${PATH}"`],
    ["such a scheme in a brace", `"{gophers,https}${HOST.slice(5)}:443/_PUT%20/${PATH}"`],
    [
      "such a scheme before a brace in the host",
      `"gophers://api.{github}.com:443/_PUT%20/${PATH}"`,
    ],
    ["a scheme in capitals with one slash", `"WSS:/api.github.com/${PATH}" -d x`],
    [
      "such a scheme before a list the shell expands with a quoted brace",
      `gophers://{"}",api}.github.com:443/_PUT%20/${PATH}`,
    ],
    ["an at sign in the path", `-X PUT ${URL}@b`],
    ["a tree made", `-X POST ${HOST}/repos/made-up/other/git/trees`],
    ["a query after the path", `-X POST ${HOST}/repos/made-up/other/git/blobs?a=b`],
    ["a fragment after the path", `-X POST ${HOST}/repos/made-up/other/git/blobs#a`],
    ["two slashes in the path", `-X PUT ${HOST}/repos//made-up/other//contents/x`],
    ["an address after --, past a word that looks like an option", `-d x -- -G ${URL}`],
  ])("refused: %s", async (_, args) => {
    expect(await as("worker", `curl ${args}`)).toContain("no-protected-push hook refuses this curl")
  })

  // read as an option of its own, the -X after each would make the call a GET
  test.each([
    "-d",
    "--data",
    "--data-ascii",
    "--data-binary",
    "--data-raw",
    "--data-urlencode",
    "-F",
    "--form",
    "--form-string",
    "--json",
    "-T",
    "--upload-file",
    "-A",
    "--user-agent",
    "-b",
    "--cookie",
    "-c",
    "--cookie-jar",
    "--cacert",
    "-D",
    "--dump-header",
    "-e",
    "--referer",
    "-H",
    "--header",
    "-K",
    "--config",
    "-m",
    "--max-time",
    "-o",
    "--output",
    "-u",
    "--user",
    "--url",
    "-w",
    "--write-out",
    "-x",
    "--proxy",
  ])("refused: %s takes the word after it as its value", async (flag) => {
    expect(await as("worker", `curl -d x ${flag} -X GET ${URL}`)).toContain(
      "no-protected-push hook refuses this curl",
    )
  })

  test("a refusal says when the hook cannot read the method, and that the call may commit", async () => {
    const reason = await as("worker", `curl -X "$M" ${URL}`)
    expect(reason).toContain("refuses this curl call, whose method it cannot read,")
    expect(reason).toContain("it may commit to made-up/other")
  })

  test.each([
    ["-I with data, which curl itself turns down", `-I -d a=b ${URL}`],
    ["--head with data, which curl itself turns down", `--head -d a=b ${URL}`],
    ["--get with data", `--get -d a=b ${URL}`],
    ["a read whose method is in small letters", `-X get ${URL}`],
    ["a host that ends in the API's name", `-X PUT https://x${HOST.slice(8)}/${PATH}`],
    ["an address that does not parse", `-X PUT "http://localhost:99999/${PATH}"`],
    ["a host built at run time", `-X PUT "https://$H/${PATH}"`],
    ["a path in the query of the API's own address", `-X PUT "${HOST}?a=/${PATH}"`],
    ["a path in the fragment of the API's own address", `-X PUT "${HOST}#/${PATH}"`],
    ["a range far past another host, in its query", '-X POST "https://example.com?a=[1-99999]"'],
    ["a range far past another host, in its fragment", '-X POST "https://example.com#[1-99999]"'],
    ["the factory's own contents in capitals", `-X PUT ${HOST}/repos/Made-Up/APP/contents/x`],
    ["a read over a range of many hosts", '"https://10.[0-255].[0-255].1/x"'],
    ["a read of a range of files", '-sSfLO "https://example.com/part[001-250].zip"'],
    ["a read of a set of localhost pages", '-s "http://localhost:3000/{a,b,c}"'],
    ["a read of a set of localhost pages the shell expands", "-s http://localhost:3000/{a,b,c}"],
    ["a write to a set of localhost pages", '-X POST "http://localhost:3000/{a,b}" -d x'],
    ["a write to a range of localhost ports", '-X POST "http://localhost:[3000-3009]/x" -d x'],
    [
      "a write to localhost ports the shell expands",
      "-X POST http://localhost:{3000..3005}/x -d x",
    ],
    [
      "a write to a list of localhost ports the shell expands",
      '-X POST http://"localhost":{3000,3001}/x -d x',
    ],
    [
      "a write to pages the shell expands beside a run-time part",
      "-X POST http://localhost:3000/{a,b}/$X -d x",
    ],
    [
      "a write to pages the shell expands with a quoted brace in the query",
      `-X POST http://localhost:3000/{a,b}?f='{"a":1}' -d x`,
    ],
    [
      "a comment, its scheme in capitals",
      `-X POST HTTPS${HOST.slice(5)}/repos/made-up/other/issues/5/comments -d x`,
    ],
    ["a sweep of localhost ports that reads", '"localhost:[1-65535]/x"'],
    [
      "a read with long JSON in an option the hook does not know",
      `-G --url-query '{"q":"${"a".repeat(3000)}"}' https://example.com/search`,
    ],
    ["a websocket on this machine", '"ws://localhost:3000/x"'],
    ["a write over a websocket on this machine", '-X POST "ws://localhost:3000/x" -d x'],
    ["a file read by its address", '"file:///tmp/a%20b"'],
    ["a file whose address opens like the API's", '"file:/api.github.com/x"'],
    ["a file whose name is no host", '"file:///tmp a/x"'],
    ["a host with an underscore", '-X POST "http://host_name:3000/x" -d x'],
    ["an IPv6 address with a zone", '-X POST "http://[fe80::1%25eth0]:3000/x" -d x'],
    ["a user part with an escape", '-X POST "http://u:p%40x@localhost:3000/x" -d x'],
    ["a query with an at sign after a run-time address", '-X POST "$URL?email=a@b" -d x'],
    ["pages the shell expands after a run-time address", "-X POST $URL{/a,/b} -d x"],
    ["a write to a set of localhost ports", '-X POST "http://localhost:{3000,3001}/x" -d x'],
    ["a host with a hyphen", '-X POST "http://my-host.example.com/x" -d x'],
    ["an IPv6 address with a dotted end", '-X POST "http://[::ffff:127.0.0.1]:3000/x" -d x'],
    ["a port a file gives", '-X POST "http://localhost:$(cat /tmp/made-up-port)/x" -d x'],
    [
      "another host after a run-time user part",
      `-X PUT "https://$T@${HOST.slice(8)}.example.com/{a,b}"`,
    ],
    ["a comment over http", "-X POST http://api.github.com/repos/made-up/other/issues/5/comments"],
    ["a read of a set of hosts with a port and no scheme", "{a,b}.example.com:3000/x"],
    ["a read of a set of addresses with ports and no scheme", "{localhost:3000,localhost:3001}/x"],
    ["a read of a sequence of hosts with a port and no scheme", "node{1..3}:9100/x"],
    ["a read of a sequence of letters with a port and no scheme", "node{a..c}:9100/x"],
    ["a read of a sequence of capitals with a port and no scheme", "node{A..C}:9100/x"],
    ["a write to a port that ends in a set", '-X POST "http://localhost:300{0,1}/x"'],
    ["a write to a port that ends in a range", '-X POST "http://localhost:300[0-1]/x"'],
    ["a write to a port that opens with a set", '-X POST "http://localhost:{30,31}00/x"'],
    ["a read of a host with a port and a brace in its query", "'localhost:3000?q={a}&m=b@c'"],
    ["a write to a stepped range of localhost ports", '-X POST "http://localhost:[3000-3010:2]/x"'],
    ["a read of a host outside ASCII with dots in its path", '"m\u00fcnchen.example/a/../x"'],
    ["a read of a set of paths on the API with a colon", '"api.github.com/repos/{a,b}?t=x:y"'],
    ["a read of a set of hosts over http", '"http://{a,b}.example.com/x"'],
    ["a read of a set of hosts, its scheme in capitals", '"HTTPS://{a,b}.example.com/x"'],
    ["a read of a host outside ASCII with a port", '"m\u00fcnchen.example:3000/x"'],
    ["a read of a set of paths on the API with a port", '"api.github.com:443/repos/{a,b}"'],
    [
      "a path in the query after a run-time user part",
      `-X PUT "https://$T@${HOST.slice(8)}?a=/${PATH}"`,
    ],
    ["a run-time port", '-X POST "http://localhost:$PORT/x" -d x'],
    ["a read of a host outside ASCII", '"https://m\u00fcnchen.example/x"'],
    ["a read of an escape in the host", '"https://api%2eexample.com/x"'],
    ["a read of a set of hosts with no scheme", '"{a,b}.example.com/x"'],
    ["a write to a path alone", "-X POST --unix-socket /var/run/a.sock http://localhost/x -d x"],
    ["another scheme on another host", '-X PUT "wss://example.com/x" -d x'],
    ["an upload over ftp to another host", '-T x "ftp://example.com/x"'],
    ["a read of a path with a port and no scheme", `"${HOST.slice(8)}:443/${PATH}"`],
    ["a read of a path the shell expands", `${HOST}/repos/made-up/other/contents/{x,y}`],
    ["a read of a host with no scheme and a quoted brace", `{api,www}.github.com/x?f='{a}'`],
    ["a write to an IPv6 address", '-X POST "http://[::1]:3000/x" -d x'],
    ["a write with a brace in its data alone", `-X POST http://localhost:3000/x -d '{"a":[1-2]}'`],
  ])("runs: %s", async (_, args) => {
    expect(await as("worker", `curl ${args}`)).toBeUndefined()
  })

  test("a refusal names a host the hook does not read as the reason", async () => {
    expect(await as("worker", `curl -X PUT "https://api.{github}.com/${PATH}"`)).toContain(
      "its address names its host in a way the hook does not read (write it out whole, over http or https),",
    )
  })

  // read as an address, each value would be a host the hook does not read
  test.each([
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
    "--output-dir",
    "--proxy-pass",
    "--request-target",
    "--noproxy",
    "--oauth2-bearer",
    "--pass",
    "--proto",
    "--proto-redir",
    "--proxy-header",
    "--proxy-user",
    "-Q",
    "--quote",
    "-r",
    "--range",
    "--resolve",
    "--time-cond",
    "--tls13-ciphers",
    "-U",
    "--url-query",
    "--variable",
    "-z",
  ])("runs: %s takes the word after it as its value", async (flag) => {
    expect(
      await as("worker", `curl -X POST ${flag} 'a,b: {"c":1}' http://localhost:3000/x -d x`),
    ).toBeUndefined()
  })

  test("a refusal names a glob as the reason", async () => {
    expect(await as("worker", `curl -X PUT "${HOST}/{zen}"`)).toContain("its address holds a glob,")
  })

  test("a refusal names a run-time path as the reason", async () => {
    expect(await as("worker", `curl -X PUT "${HOST}/$P"`)).toContain(
      "its path or port on GitHub's API is built at run time",
    )
  })

  test("with no factory repository to read, a curl write runs", async () => {
    const torn = storeWith(join(scratch, "torn"), {}, { "factory.repo": "made-up/app" })
    await Bun.write(join(torn, "extensions", "policy.json"), "{")
    const extra = { PLAYGROUND_DATA_DIR: torn }
    expect(await as("worker", `curl -X PUT ${URL} -d x`, dirs.app, extra)).toBeUndefined()
  })

  test("a curl call the hook fails on is refused", async () => {
    const environment = {
      get PLAYGROUND_DATA_DIR(): string {
        throw new Error("made up")
      },
    }
    expect(await check(input("curl https://example.com", "/tmp"), environment)).toContain(
      "could not read this call (Error: made up)",
    )
  })
})
