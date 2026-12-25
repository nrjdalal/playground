import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test"
import { chmodSync } from "node:fs"
import { mkdir, mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"

import { ownSkillNames, skillRoots, skillsIn } from "../../../packages/scripts/src/playground/orgs"
import * as settings from "../../../packages/settings/src/rendered"
import * as guardLists from "../../../scripts/hooks/lists"
import { check, inspectAs, type Policy } from "../../../scripts/hooks/no-playground-leak"
import { withDeadline } from "../../../scripts/hooks/shell"
import { OLD } from "../../session-names"
import { storeWith } from "./render-set"

const root = join(import.meta.dir, "..", "..", "..")
const script = join(root, "scripts", "hooks", "no-playground-leak.ts")
const NOT_RUN = "none of its commands ran"
let scratch = ""
// A Claude config folder whose roster names made-up agents, so no real session name is needed.
let config = ""
// The hook's lists: its terms as the repo holds them, and made-up cleared conversations.
let lists = ""
// Checkouts: Acme's (`lw`), one whose unpushed commit names a session (`leaky`), one on a branch named for one (`named`), one on an ordinary probe branch (`infra`), one with a tag whose message names OLD.dispatcher (`tagged`), and OLD.dispatcher's own (`made`).
const dirs = { infra: "", leaky: "", lw: "", made: "", named: "", tagged: "" }

function git(dir: string, ...args: string[]): void {
  const proc = Bun.spawnSync(
    ["git", "-C", dir, "-c", "user.name=t", "-c", "user.email=t@t", ...args],
    { stderr: "pipe" },
  )
  if (proc.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${proc.stderr.toString()}`)
}

async function checkout(name: string, url: string, message: string, branch = "main") {
  const dir = join(scratch, name)
  await mkdir(dir, { recursive: true })
  git(dir, "init", "-q", "-b", branch)
  git(dir, "remote", "add", "origin", url)
  git(dir, "commit", "-q", "--allow-empty", "-m", message)
  await Bun.write(join(dir, "clean.md"), "Fixes the export button.\n")
  await Bun.write(join(dir, "leaky.md"), "Built by worker-envy.\n")
  return dir
}

beforeAll(async () => {
  scratch = await mkdtemp(join(tmpdir(), "no-playground-leak-"))
  const lw = "https://github.com/acme-blue/app.git"
  dirs.lw = await checkout("lw", lw, "Fix the export button")
  dirs.leaky = await checkout("leaky", lw, "Fix from worker-envy")
  dirs.named = await checkout(
    "named",
    "git@github.com:acme-blue/app.git",
    "Fix",
    `${OLD.builder}/fix`,
  )
  dirs.infra = await checkout("infra", lw, "Raise the probe timeout", "fix/probe-timeout")
  dirs.tagged = await checkout("tagged", lw, "Fix")
  git(dirs.tagged, "tag", "-a", "v1", "-m", `Shipped by ${OLD.dispatcher}`)
  dirs.made = await checkout(
    "made",
    "https://github.com/acme/archive.git",
    `${OLD.dispatcher}: init`,
  )
  config = join(scratch, "config")
  await Bun.write(
    join(config, "playground", "roster.json"),
    JSON.stringify({
      agents: [
        { name: "falcon-scout", role: "worker" },
        { name: "quillwright", role: "manager" },
        { name: "planner", role: "manager" },
        { name: "probe-hatch", role: "worker" },
        { name: "acme-blue", role: "worker" },
        { name: 7, role: "worker" },
      ],
    }),
  )
  await Bun.write(join(scratch, "broken", "playground", "roster.json"), "{ not json")
  lists = join(scratch, "lists")
  await mkdir(lists)
  // The repo's terms, plus the stand-in old names a machine's own list holds and a made-up org's own words, as that org's extension adds them.
  const terms = await Bun.file(
    join(root, "extensions", "core", "lists", "playground-terms.json"),
  ).json()
  await Bun.write(
    join(lists, "playground-terms.json"),
    JSON.stringify({
      ...terms,
      aliases: [...terms.aliases, OLD.builder, OLD.ops, OLD.planner],
      everyday: [...terms.everyday, "acme", "acme-blue"],
      names: [...terms.names, OLD.dispatcher],
    }),
  )
  await Bun.write(
    join(lists, "slack-cleared.json"),
    JSON.stringify({
      C0EXAMPLE01: { name: "#playground", signature: "_Sent via Playground_" },
      D0EXAMPLE01: { name: "DM with a teammate" },
      D0EXAMPLE02: { name: "DM with another teammate" },
    }),
  )
  // the config's extensions hold the same lists, and ext.links links an extension to Acme's GitHub org, so its repositories are guarded
  storeWith(
    join(config, "playground"),
    {
      "playground-terms.json": await Bun.file(join(lists, "playground-terms.json")).text(),
      "slack-cleared.json": await Bun.file(join(lists, "slack-cleared.json")).text(),
    },
    { "ext.links": { "made-up-org": ["acme-blue"] } },
  )
})

describe("the guarded orgs", () => {
  test("a repository in an org ext.links does not name is not guarded, and with no extensions none is", async () => {
    const write = (command: string, environment: Record<string, string>) =>
      check(
        JSON.stringify({
          cwd: dirs.made,
          hook_event_name: "PreToolUse",
          tool_input: { command },
          tool_name: "Bash",
        }),
        environment,
        undefined,
        lists,
      )
    const comment = `gh issue comment 1 -R acme-blue/app --body "from ${OLD.dispatcher}"`
    expect(
      await write(comment, {
        CLAUDE_CONFIG_DIR: config,
        PLAYGROUND_DATA_DIR: join(config, "playground"),
      }),
    ).toContain(`"${OLD.dispatcher}"`)
    expect(
      await write(comment.replace("acme-blue", "acme"), {
        CLAUDE_CONFIG_DIR: config,
        PLAYGROUND_DATA_DIR: join(config, "playground"),
      }),
    ).toBeUndefined()
    expect(
      await write(comment, {
        CLAUDE_CONFIG_DIR: join(scratch, "none"),
        PLAYGROUND_DATA_DIR: join(join(scratch, "none"), "playground"),
      }),
    ).toBeUndefined()
  })
})

afterAll(async () => {
  await rm(scratch, { force: true, recursive: true })
})

const bash = (command: string, cwd = dirs.lw) =>
  check(
    JSON.stringify({
      cwd,
      hook_event_name: "PreToolUse",
      tool_input: { command },
      tool_name: "Bash",
    }),
    { CLAUDE_CONFIG_DIR: config, PLAYGROUND_DATA_DIR: join(config, "playground") },
    undefined,
    lists,
  )

const mcp = (
  tool_name: string,
  tool_input: unknown,
  environment = { CLAUDE_CONFIG_DIR: config, PLAYGROUND_DATA_DIR: join(config, "playground") },
) =>
  check(
    JSON.stringify({ hook_event_name: "PreToolUse", tool_input, tool_name }),
    environment,
    undefined,
    lists,
  )

const LW = "-R acme-blue/app"

describe(`a Acme write holding a ${OLD.dispatcher} term is refused`, () => {
  test.each([
    [
      "Linear save_issue",
      "mcp__linear-shared__save_issue",
      { team: "AI", title: "Fix by worker-envy" },
    ],
    [
      "Linear save_comment",
      "mcp__linear-shared__save_comment",
      { body: `${OLD.dispatcher} found it`, issueId: "ACME-1" },
    ],
    [
      "Linear on another server",
      "mcp__claude_ai_Linear__save_issue",
      { id: "ACME-1", description: "see roster.json" },
    ],
    [
      "Linear save_document",
      "mcp__linear-shared__save_document",
      { content: `from ${OLD.builder}` },
    ],
    [
      "Linear save_project",
      "mcp__linear-shared__save_project",
      { description: `Planned by ${OLD.planner}` },
    ],
    [
      "Slack chat_post_message",
      "mcp__slack-shared__chat_post_message",
      { channel: "C1", text: `${OLD.ops} says hi` },
    ],
    [
      "Slack chat_update",
      "mcp__slack-shared__chat_update",
      { text: "the live/dashboard branch shows it" },
    ],
    [
      "Slack on another server",
      "mcp__slack-local__chat_post_message",
      { text: "ask probe-greed-feed" },
    ],
    [
      "GitHub create_pull_request",
      "mcp__github-shared__create_pull_request",
      {
        body: "Notes in ~/.playground/asks",
        owner: "acme-blue",
        repo: "app",
        title: "x",
      },
    ],
    [
      "GitHub add_issue_comment",
      "mcp__github-shared__add_issue_comment",
      { body: "reviewer-greed scored it", issue_number: 1, owner: "Acme-Blue", repo: "app" },
    ],
    [
      "GitHub push_files, by its branch",
      "mcp__github-shared__push_files",
      {
        branch: "tester-lust/fix",
        files: [],
        message: "Fix",
        owner: "acme-blue",
        repo: "app",
      },
    ],
    [
      "GitHub pull_request_review_write",
      "mcp__github-shared__pull_request_review_write",
      { body: "playground-factory rule", owner: "acme-blue", repo: "app" },
    ],
    [
      "the backend's provider",
      "mcp__linear-shared__save_comment",
      { body: "Answered on Z.ai", issueId: "ACME-1" },
    ],
    [
      "the backend's model",
      "mcp__linear-shared__save_comment",
      { body: "Ran on GLM 5.3 today", issueId: "ACME-1" },
    ],
  ])("%s", async (_, tool, input) => {
    const reason = await mcp(tool, input)
    expect(reason).toContain("no-playground-leak hook refused")
    expect(reason).toContain("a factory term")
  })

  test.each([
    ["gh pr create", `gh pr create ${LW} --title "Fix export" --body "Made by worker-envy"`],
    [
      "gh pr create, by its head",
      `gh pr create ${LW} --title Fix --body ok --head runner-pride/fix`,
    ],
    [
      "gh pr comment on a URL",
      `gh pr comment https://github.com/acme-blue/app/pull/1 --body "${OLD.ops}"`,
    ],
    ["gh pr comment in the checkout", `gh pr comment 1 --body "the live/dashboard branch"`],
    ["gh pr comment from a file", "gh pr comment 1 --body-file leaky.md"],
    ["gh pr review", `gh pr review 1 --approve -b "${OLD.builder} approves"`],
    ["gh pr edit", `gh pr edit 1 ${LW} --title "worker-sloth: fix"`],
    ["gh pr merge", `gh pr merge 1 ${LW} --squash --subject "Fix (worker-wrath)"`],
    ["gh issue create", `gh issue create ${LW} -t "From ${OLD.dispatcher}" -b x`],
    ["gh issue comment", `gh issue comment 2 ${LW} -b "see .claude/acme/roster.json"`],
    ["gh release create", `gh release create v1 ${LW} --notes "by reviewer-pride"`],
    [
      "gh api comment",
      `gh api repos/acme-blue/app/issues/1/comments -f body="probe-tester-envy-login"`,
    ],
    ["gh api edit", `gh api -X PATCH repos/acme-blue/app/pulls/1 -f title="${OLD.dispatcher} fix"`],
    [
      "gh api in the checkout",
      `gh api repos/{owner}/{repo}/issues/1/comments -f body=${OLD.dispatcher}`,
    ],
    ["gh behind a wrapper", `vault run -- gh pr comment 1 ${LW} --body ${OLD.dispatcher}`],
    ["git commit -m", `git commit -m "Fix from worker-envy"`],
    ["git commit -F", "git commit -F leaky.md"],
    ["git -C commit", `git -C ${"$PWD"} commit -am "${OLD.dispatcher}"`],
    ["git push to a branch named for a session", "git push origin HEAD:worker-greed/fix"],
    [
      "git --attr-source <tree> before a push to a branch named for a session",
      "git --attr-source HEAD push origin HEAD:worker-greed/fix",
    ],
    ["curl to Slack", `curl -d text="${OLD.builder} here" https://slack.com/api/chat.postMessage`],
    [
      "curl to Linear",
      `curl -d '{"query":"mutation { commentCreate(input: {body: \\"${OLD.dispatcher}\\"}) { success } }"}' https://api.linear.app/graphql`,
    ],
    [
      "curl to a Acme repo",
      `curl -X POST -d '{"body":"worker-lust"}' https://api.github.com/repos/acme-blue/app/issues/1/comments`,
    ],
  ])("%s", async (_, command) => {
    const reason = await bash(command)
    expect(reason).toContain("no-playground-leak hook refused")
    expect(reason).toContain("a factory term")
  })

  // no-extension-repo-write reads `repo` as a gh verb after an unknown program, which must leave this verdict as it is
  test("an unknown program's words before a git push still carry it to the push", async () => {
    const reason = await bash(
      `$X repo git push https://github.com/acme-blue/app.git HEAD:${OLD.dispatcher}`,
    )
    expect(reason).toContain("no-playground-leak hook refused git push")
    expect(reason).toContain("a factory term")
  })

  test("git push of HEAD carries the branch it names on the remote", async () => {
    expect(await bash("git push -u origin HEAD", dirs.named)).toContain(`"${OLD.builder}"`)
    expect(await bash("git push origin @", dirs.named)).toContain(`"${OLD.builder}"`)
  })

  test("git push --tags carries an annotated tag's message", async () => {
    expect(await bash("git push --tags", dirs.tagged)).toContain(`"${OLD.dispatcher}"`)
    expect(await bash("git push --follow-tags", dirs.tagged)).toContain(`"${OLD.dispatcher}"`)
  })

  test("curl to GitHub's GraphQL endpoint is placed like gh api graphql", async () => {
    const body = String.raw`{"query":"mutation { addComment(input: {subjectId: \"X\", body: \"${OLD.dispatcher}\"}) { clientMutationId } }"}`
    expect(await bash(`curl -X POST -d '${body}' https://api.github.com/graphql`)).toContain(
      "cannot tell whether it writes to a guarded org",
    )
    expect(await bash(`curl -d '${body}' https://api.github.com:443/graphql`)).toContain(
      "cannot tell whether it writes to a guarded org",
    )
  })

  test("curl to a URL with no scheme is placed as curl reads it", async () => {
    expect(await bash(`curl -d text="${OLD.builder}" slack.com/api/chat.postMessage`)).toContain(
      `"${OLD.builder}"`,
    )
    expect(await bash(`curl -d '{"query":"${OLD.dispatcher}"}' api.linear.app/graphql`)).toContain(
      `"${OLD.dispatcher}"`,
    )
  })

  test("git push carries the messages of the commits the remote does not hold", async () => {
    expect(await bash("git push", dirs.leaky)).toContain('"worker-envy"')
    expect(await bash("git push -u origin main", dirs.leaky)).toContain('"worker-envy"')
  })

  test("a push's refusal names the commit whose message held the term, and the branch it names", async () => {
    const sha = Bun.spawnSync(["git", "-C", dirs.leaky, "rev-parse", "--short", "HEAD"])
      .stdout.toString()
      .trim()
    const message = await bash("git push", dirs.leaky)
    expect(message).toContain(`, in the message of commit ${sha}`)
    expect(message).toContain("git commit --amend")
    expect(await bash("git push", dirs.named)).toContain(", in the branch name it pushes")
  })

  test("git commit and git push carry the branch name", async () => {
    expect(await bash(`git commit -m "Fix"`, dirs.named)).toContain(`"${OLD.builder}"`)
    expect(await bash("git push", dirs.named)).toContain(`"${OLD.builder}"`)
  })

  test("gh pr create carries the branch it opens from and the commits it may push", async () => {
    expect(await bash(`gh pr create --title Fix --body ok`, dirs.named)).toContain(
      `"${OLD.builder}"`,
    )
    expect(await bash(`gh pr create --title Fix --body ok`, dirs.leaky)).toContain('"worker-envy"')
  })

  test("the refusal names the term it found, so the session can rephrase", async () => {
    expect(await bash(`gh pr comment 1 --body "Thanks, Worker-Greed"`)).toContain('"Worker-Greed"')
  })
})

// origin names Acme's repository, so the hook places it, while an insteadOf rule sends git's reads to a local bare repo; each test builds on the one before
describe("git push and gh pr create read the live branches of the remote they push to", () => {
  const url = "https://github.com/acme-blue/app.git"
  const pr = "gh pr create --title Fix --body ok"
  let dir = ""
  let bare = ""

  beforeAll(async () => {
    dir = join(scratch, "live")
    bare = join(scratch, "live.git")
    await mkdir(dir, { recursive: true })
    git(scratch, "init", "-q", "--bare", "-b", "main", bare)
    git(dir, "init", "-q", "-b", "main")
    git(dir, "remote", "add", "origin", url)
    git(dir, "config", `url.${bare}.insteadOf`, url)
    git(dir, "commit", "-q", "--allow-empty", "-m", "Fix the export button")
    git(dir, "push", "-q", "origin", "main")
    git(dir, "checkout", "-q", "-b", "fix/export")
    git(dir, "commit", "-q", "--allow-empty", "-m", "Fix from worker-envy")
    git(dir, "push", "-q", "origin", "fix/export")
    git(bare, "branch", "-D", "fix/export")
  })

  test("a commit only a stale tracking ref holds, its branch deleted on the remote, is read", async () => {
    expect(await bash("git push", dir)).toContain('"worker-envy"')
    expect(await bash("git push origin HEAD", dir)).toContain('"worker-envy"')
    expect(await bash(pr, dir)).toContain('"worker-envy"')
  })

  test("a commit another remote holds and the one it pushes to does not is read", async () => {
    git(dir, "update-ref", "-d", "refs/remotes/origin/fix/export")
    git(scratch, "init", "-q", "--bare", "-b", "main", join(scratch, "live-fork.git"))
    git(dir, "remote", "add", "fork", join(scratch, "live-fork.git"))
    git(dir, "push", "-q", "fork", "fix/export")
    expect(await bash(pr, dir)).toContain('"worker-envy"')
    expect(await bash("git push", dir)).toContain('"worker-envy"')
  })

  test("a commit the live remote holds stays out", async () => {
    git(dir, "push", "-q", "origin", "fix/export")
    expect(await bash(pr, dir)).toBeUndefined()
    expect(await bash("git push", dir)).toBeUndefined()
  })

  test("a remote it cannot read leaves every commit in", async () => {
    git(dir, "config", `url.${join(scratch, "nowhere.git")}.insteadOf`, url)
    git(dir, "config", "--unset", `url.${bare}.insteadOf`)
    expect(await bash(pr, dir)).toContain('"worker-envy"')
    expect(await bash("git push", dir)).toContain('"worker-envy"')
    expect(await bash(pr, dir)).toContain("Run the same push again")
    expect(await bash("git push", dir)).toContain("Run the same push again")
    const title = await bash('gh pr create --title "Fix from worker-envy" --body ok', dir)
    expect(title).toContain('"worker-envy"')
    expect(title).not.toContain("Run the same push again")
  })
})

// three checkouts whose origin names Acme's repository while an insteadOf rule sends git's reads to an ssh remote of its own whose ssh logs its arguments as it starts, then sleeps: the pushes of one call share one live-read budget (withLiveBudget), so the first read spends 5 s, the second the 1 s left, the third starts none and reads every commit, and the call ends inside the guard's timeout
test("three push scans in one call on a hung remote end within the budget", async () => {
  const url = "https://github.com/acme-blue/app.git"
  const ssh = join(scratch, "hung-ssh")
  const log = join(scratch, "hung-ssh.log")
  await Bun.write(ssh, `#!/bin/sh\necho "$*" >> '${log}'\nexec sleep 10\n`)
  await Bun.write(log, "")
  chmodSync(ssh, 0o755)
  const names = ["hung-a", "hung-b", "hung-c"]
  const dirs = names.map((name) => join(scratch, name))
  for (const [i, dir] of dirs.entries()) {
    await mkdir(dir, { recursive: true })
    git(dir, "init", "-q", "-b", "main")
    git(dir, "remote", "add", "origin", url)
    git(dir, "config", `url.ssh://git@example.invalid/${names[i]}.git.insteadOf`, url)
    git(dir, "config", "core.sshCommand", ssh)
    // a set variant skips git's ssh -G probe, so each read starts the fake once, naming its remote's path
    git(dir, "config", "ssh.variant", "ssh")
    // the test sandbox's git refuses ssh, so each checkout allows it for this fake alone
    git(dir, "config", "protocol.ssh.allow", "always")
  }
  // the first two scans find no term, so the hook reads all three; the third's commit names a session
  git(dirs[0], "commit", "-q", "--allow-empty", "-m", "Fix the export button")
  git(dirs[1], "commit", "-q", "--allow-empty", "-m", "Fix the import button")
  git(dirs[2], "commit", "-q", "--allow-empty", "-m", "Fix from worker-envy")
  const reason = await bash(dirs.map((dir) => `git -C ${dir} push`).join(" && "))
  expect(reason).toContain('"worker-envy"')
  const started = await Bun.file(log).text()
  expect(started).toContain("/hung-a.git")
  expect(started).not.toContain("/hung-c.git")
}, 12_000)

describe("the roster's names are terms too, since sessions are renamed", () => {
  const slack = "mcp__slack-shared__chat_post_message"

  test.each(["falcon-scout", "Quillwright"])(
    "a roster agent's name, %s, is refused",
    async (name) => {
      expect(await mcp(slack, { text: `Thanks ${name}` })).toContain(`"${name}"`)
    },
  )

  test("a probe the roster names is refused, whatever follows probe-", async () => {
    expect(await mcp(slack, { text: "ask probe-hatch" })).toContain('"probe-hatch"')
  })

  test("a roster name that is an everyday word, or Acme's own name, passes", async () => {
    expect(await mcp(slack, { text: "The planner shows it" })).toBeUndefined()
    expect(await mcp(slack, { text: "Merged into acme-blue/app" })).toBeUndefined()
  })

  test("with no roster, or one that does not read, the fixed terms still hold", async () => {
    for (const dir of [join(scratch, "none"), join(scratch, "broken")]) {
      const environment = { CLAUDE_CONFIG_DIR: dir, PLAYGROUND_DATA_DIR: join(dir, "playground") }
      expect(await mcp(slack, { text: "Thanks falcon-scout" }, environment)).toBeUndefined()
      expect(await mcp(slack, { text: `from ${OLD.dispatcher}` }, environment)).toContain(
        `"${OLD.dispatcher}"`,
      )
      expect(await mcp(slack, { text: `from ${OLD.builder}` }, environment)).toContain(
        `"${OLD.builder}"`,
      )
    }
  })
})

describe("our skills' names are terms too, read from each scope's skill folders", () => {
  const save = "mcp__linear-shared__save_issue"
  const linear = (description: string, environment?: Parameters<typeof mcp>[2]) =>
    mcp(save, { id: "ACME-1", description }, environment)
  // A checkout holding just the skills a case names
  const made = async (name: string, skills: string[]) => {
    const folder = join(scratch, name)
    await mkdir(folder, { recursive: true })
    for (const skill of skills) await Bun.write(join(folder, skill, "SKILL.md"), "---\n")
    return folder
  }
  // A data folder like the suite's own, its guarded orgs and installed extensions as given
  const store = async (name: string, links: Record<string, string[]>, skills: string[]) => {
    const data = join(scratch, name, "playground")
    storeWith(
      data,
      {
        "playground-terms.json": await Bun.file(join(lists, "playground-terms.json")).text(),
        "slack-cleared.json": await Bun.file(join(lists, "slack-cleared.json")).text(),
      },
      { "ext.links": links },
    )
    for (const skill of skills)
      await Bun.write(join(settings.extensionsDir(data), skill, "SKILL.md"), "---\n")
    return { CLAUDE_CONFIG_DIR: config, PLAYGROUND_DATA_DIR: data }
  }
  const comment = (
    repo: string,
    body: string,
    environment: Record<string, string>,
    checkout?: string,
  ) =>
    check(
      JSON.stringify({
        cwd: dirs.lw,
        hook_event_name: "PreToolUse",
        tool_input: { command: `gh issue comment 1 -R ${repo} --body "${body}"` },
        tool_name: "Bash",
      }),
      environment,
      checkout,
      lists,
    )

  test.each([
    "code-review-loop",
    "core-audit",
    "plain-words",
    "pr-board",
    "shell-pane",
    "to-inbox",
  ])(
    "%s, a skill of core's own, is refused on a write, which names the word and says to write it another way",
    async (name) => {
      const said = await linear(`Checked with ${name}`)
      expect(said).toContain(`"${name}"`)
      expect(said).toContain("Say it without the term")
      expect(await bash(`gh pr comment 1 ${LW} --body "ran ${name}"`)).toContain(`"${name}"`)
    },
  )

  test.each([
    "yard",
    "playbook",
    "research",
    "the PR body",
    "code-review",
    "writing-for-agents",
    "design",
    "gh-commit",
    "agent-desktop",
    "app-install",
    "plain words",
  ])("%s passes: one word, another's published skill, or an everyday name", async (text) => {
    expect(await linear(`The ${text} fix`)).toBeUndefined()
  })

  // Both lists are held, so each change shows up here
  test("our own skills' names, as they are refused and as they pass today", async () => {
    const data = join(scratch, "no-data", "playground")
    const { everyday } = await Bun.file(join(lists, "playground-terms.json")).json()
    const own = ownSkillNames(root, data, everyday)!
    const refused = [...own.core, ...[...own.extensions.values()].flat()].sort()
    const passing = skillRoots(root, data)
      .flatMap(([, folders]) => folders)
      .filter((folder) => !folder.endsWith("skills/zerostarter"))
      .flatMap((folder) => [...skillsIn(folder).keys()])
      .filter((name) => !refused.includes(name))
      .sort()
    expect(refused).toEqual([
      "code-review-loop",
      "core-audit",
      "plain-words",
      "pr-board",
      "shell-pane",
      "to-inbox",
    ])
    expect(passing).toEqual([
      "agent-desktop",
      "app-install",
      "code-review",
      "codebase-design",
      "diagnosing-bugs",
      "domain-modeling",
      "handoff",
      "playbook",
      "pr",
      "research",
      "setup",
      "slack",
      "tdd",
      "to-spec",
      "whatsapp",
      "writing-for-agents",
      "yard",
    ])
  })

  test("every skill git tracks sits under a folder the guard lists", () => {
    const data = join(config, "playground")
    // what the guard reads, not only where it looks, so a skill in a folder it skips shows up here
    const read = new Set(
      skillRoots(root, data)
        .flatMap(([, folders]) => folders)
        .flatMap((folder) => [...skillsIn(folder).values()]),
    )
    const tracked = Bun.spawnSync(["git", "-C", root, "ls-files", "*SKILL.md"])
      .stdout.toString()
      .split("\n")
      .filter((path) => path && !path.startsWith("tests/"))
    expect(tracked.length).toBeGreaterThan(0)
    expect(tracked.filter((path) => !read.has(dirname(join(root, path))))).toEqual([])
    expect(ownSkillNames(root, data, [])?.core).toContain("code-review-loop")
    expect(ownSkillNames(root, data, ["Code-Review-Loop"])?.core).not.toContain("code-review-loop")
  })

  test("a new skill is picked up with no edit, core's and an installed extension's", async () => {
    const checkout = await made("checkout", [
      "extensions/core/skills/quill-mark",
      // core's own skill under a name ZeroStarter publishes is an ordinary word
      "extensions/core/skills/ink-well",
      "skills/zerostarter/ink-well",
    ])
    const environment = await store("added", { "made-up-org": ["acme-blue"] }, [
      "own-login/skills/paper-trail",
    ])
    for (const name of ["quill-mark", "paper-trail"])
      expect(await comment("acme-blue/app", `via ${name}`, environment, checkout)).toContain(
        `"${name}"`,
      )
    expect(await comment("acme-blue/app", "via ink-well", environment, checkout)).toBeUndefined()
  })

  test("an org's own extension names its skills in that org's words: they pass where only its orgs can read, and are refused elsewhere", async () => {
    const skills = ["acme-ext/skills/release-train"]
    const one = await store("one-org", { "acme-ext": ["acme-blue"] }, skills)
    expect(await comment("acme-blue/app", "the release-train run", one)).toBeUndefined()
    expect(await linear("the release-train run", one)).toBeUndefined()
    const two = await store(
      "two-orgs",
      { "acme-ext": ["acme-blue"], "other-ext": ["globex"] },
      skills,
    )
    expect(await comment("acme-blue/app", "the release-train run", two)).toBeUndefined()
    expect(await comment("globex/app", "the release-train run", two)).toContain('"release-train"')
    expect(await linear("the release-train run", two)).toContain('"release-train"')
    const fork = { organization: "acme-blue", owner: "globex", repo: "release-train" }
    expect(await mcp("mcp__github__fork_repository", fork, two)).toContain('"release-train"')
  })

  test("with no guarded GitHub org, an extension linked everywhere still has its names refused on Linear", async () => {
    const environment = await store("no-org", { "own-login": ["*"] }, [
      "own-login/skills/paper-trail",
    ])
    expect(await linear("the paper-trail run", environment)).toContain('"paper-trail"')
  })

  test("an org's own names are judged by each repository a call writes to, in any letter case", async () => {
    const environment = await store(
      "by-target",
      { "acme-ext": ["acme-blue"], "other-ext": ["globex"] },
      ["acme-ext/skills/release-train"],
    )
    expect(await comment("Acme-Blue/app", "the release-train run", environment)).toBeUndefined()
    const post = { body: "the release-train run", owner: "acme-blue", repo: "app" }
    expect(await mcp("mcp__github__add_issue_comment", post, environment)).toBeUndefined()
    const both = JSON.stringify({
      cwd: dirs.lw,
      tool_input: {
        command: ["acme-blue", "globex"]
          .map((org) => `gh issue comment 1 -R ${org}/app --body "the release-train run"`)
          .join(" && "),
      },
      tool_name: "Bash",
    })
    expect(await check(both, environment, undefined, lists)).toContain("globex/app")
  })

  test("an org's own names pass where the one guarded org a write reaches is linked, and every other write counts as going to every guarded org, on each path", async () => {
    const environment = await store(
      "by-places",
      { "acme-ext": ["acme-blue"], "other-ext": ["globex"] },
      ["acme-ext/skills/release-train"],
    )
    const run = (cwd: string, tool_name: string, tool_input: object) =>
      check(JSON.stringify({ cwd, tool_input, tool_name }), environment, undefined, lists)
    const bash = (command: string, cwd = scratch) => run(cwd, "Bash", { command })
    const https = (org: string, repo = "app") => `https://github.com/${org}/${repo}.git`
    let made = 0
    const clone = async (remotes: string[]) => {
      const cwd = await checkout(`places-${made++}`, remotes[0]!, "the release-train run", "fix")
      remotes.slice(1).forEach((url, at) => git(cwd, "remote", "add", `r${at}`, url))
      return cwd
    }
    const words = "the release-train run"
    const fromCheckout = {
      commit: async (remotes: string[]) => bash(`git commit -m "${words}"`, await clone(remotes)),
      "bare push": async (remotes: string[]) => bash("git push", await clone(remotes)),
      "pr create": async (remotes: string[]) =>
        bash(`gh pr create -R acme-blue/app --title Fix --body "${words}"`, await clone(remotes)),
      "comment in the checkout": async (remotes: string[]) =>
        bash(`gh pr comment 1 -b "${words}"`, await clone(remotes)),
    }
    const oneLinked = [
      [https("acme-blue")],
      [https("acme-blue"), https("quillco")],
      [https("acme-blue"), "git@github.com:acme-blue/app.git"],
      [https("acme-blue"), https("Acme-Blue", "docs")],
    ]
    const beside = [https("globex"), "/srv/mirror.git"]
    for (const [name, write] of Object.entries(fromCheckout)) {
      for (const remotes of oneLinked)
        expect([name, await write(remotes)]).toEqual([name, undefined])
      // gh posts to a GitHub remote alone, so a local path beside one is no place for its comment
      for (const other of name === "comment in the checkout" ? [beside[0]!] : beside)
        for (const remotes of [
          [https("acme-blue"), other],
          [other, https("acme-blue")],
        ])
          expect([name, remotes, await write(remotes)]).toEqual([
            name,
            remotes,
            expect.stringContaining('"release-train"'),
          ])
    }

    // a push goes to the remote it names alone, and gh pr create pushes unless --head names the branch
    const besideOther = await clone([https("acme-blue"), https("globex")])
    const create = `gh pr create -R acme-blue/app --title Fix --body "${words}"`
    for (const command of [
      "git push origin HEAD",
      "git push --repo origin",
      `${create} --head fix`,
    ])
      expect([command, await bash(command, besideOther)]).toEqual([command, undefined])
    for (const [command, cwd] of [
      [create, scratch],
      ...['""', '" "', '"$BRANCH"', "'fix*'"].map((head) => [
        `${create} --head ${head}`,
        besideOther,
      ]),
    ])
      expect([command, await bash(command!, cwd)]).toEqual([
        command,
        expect.stringContaining('"release-train"'),
      ])

    const comment = (org: string) => `https://api.github.com/repos/${org}/app/issues/1/comments`
    const curl = (...urls: string[]) => bash(`curl -d "${words}" ${urls.join(" ")}`)
    for (const urls of [
      [comment("acme-blue")],
      [comment("acme-blue"), comment("quillco")],
      [comment("acme-blue"), comment("acme-blue")],
    ])
      expect(await curl(...urls)).toBeUndefined()
    for (const other of [
      comment("globex"),
      "https://api.linear.app/graphql",
      "https://example.com/in",
      '"$OTHER"',
    ])
      for (const urls of [
        [comment("acme-blue"), other],
        [other, comment("acme-blue")],
      ])
        expect([urls, await curl(...urls)]).toEqual([
          urls,
          expect.stringContaining('"release-train"'),
        ])
    const post = `gh pr comment https://github.com/acme-blue/app/pull/1 -b "${words}"`
    expect(await bash(post)).toBeUndefined()
    expect(await bash(`${post} -R acme-blue/app`)).toBeUndefined()
    for (const other of ["globex/app", '"$OTHER"'])
      expect(await bash(`${post} -R ${other}`)).toContain('"release-train"')

    const api = (org: string) =>
      bash(`gh api repos/${org}/app/issues/1/comments -f body="${words}"`)
    const mcp = (owner: string) =>
      run(scratch, "mcp__github__add_issue_comment", { body: words, owner, repo: "app" })
    for (const write of [api, mcp]) {
      expect(await write("acme-blue")).toBeUndefined()
      expect(await write("globex")).toContain('"release-train"')
    }
    expect(await run(scratch, "mcp__linear__save_comment", { body: words })).toContain(
      '"release-train"',
    )

    // with one org guarded, or an extension linked to each guarded org, a write that counts as going to all of them is still the org's own
    const linear = JSON.stringify({
      tool_input: { body: words },
      tool_name: "mcp__linear__save_comment",
    })
    for (const [name, linked] of [
      ["one-guarded", ["acme-blue"]],
      ["all-linked", ["acme-blue", "globex"]],
    ] as const) {
      const only = await store(name, { "acme-ext": [...linked] }, ["acme-ext/skills/release-train"])
      expect(await check(linear, only, undefined, lists)).toBeUndefined()
    }
  }, 30_000)

  test("a bundled extension and an installed one of the same name both have their names refused", async () => {
    const checkout = await made("same-scope", [
      "extensions/core/skills/quill-mark",
      "extensions/acme-ext/skills/ink-well",
    ])
    const environment = await store("same-scope-data", { "made-up-org": ["acme-blue"] }, [
      "acme-ext/skills/paper-trail",
    ])
    for (const name of ["ink-well", "paper-trail"])
      expect(await comment("acme-blue/app", `via ${name}`, environment, checkout)).toContain(
        `"${name}"`,
      )
  })

  test("with no skill in core's folders, each write of text to a guarded org is refused, naming Ops, and nothing else is", async () => {
    const checkout = await made("moved", [
      "skills/zerostarter/design",
      "extensions/slack/skills/slack",
    ])
    const environment = {
      CLAUDE_CONFIG_DIR: config,
      PLAYGROUND_DATA_DIR: join(config, "playground"),
    }
    const said = await comment("acme-blue/app", "Fixes the export button", environment, checkout)
    expect(said).toContain("its text holds words that cannot be checked for a skill's name")
    expect(said).toContain("no skill name can be read")
    expect(said).toContain("Ops")
    expect(
      await comment("acme/archive", "Fixes the export button", environment, checkout),
    ).toBeUndefined()
    const status = JSON.stringify({
      cwd: dirs.lw,
      tool_input: { command: "git status && gh pr view 1 -R acme-blue/app" },
      tool_name: "Bash",
    })
    expect(await check(status, environment, checkout, lists)).toBeUndefined()

    const run = (tool_name: string, tool_input: object) =>
      check(JSON.stringify({ cwd: dirs.lw, tool_input, tool_name }), environment, checkout, lists)
    const api = "https://api.github.com/repos/acme-blue/app/issues"
    for (const command of [
      `curl ${api}/1`,
      "gh pr merge 1 -R acme-blue/app",
      "gh issue close 1 -R acme-blue/app",
    ])
      expect([command, await run("Bash", { command })]).toEqual([command, undefined])
    const merge = { owner: "acme-blue", pullNumber: 1, repo: "app" }
    expect(await run("mcp__github__merge_pull_request", merge)).toBeUndefined()
    const at = { owner: "acme-blue", repo: "app" }
    const body = { ...at, body: "Fixes it", issue_number: 1 }
    expect(await run("mcp__github__add_issue_comment", body)).toContain("cannot be checked")
    const squash = { ...at, draft: false, merge_method: "squash", pullNumber: 1 }
    expect(await run("mcp__github__merge_pull_request", squash)).toBeUndefined()
    const move = { id: "ACME-1", teamId: "T1" }
    expect(await run("mcp__linear__save_issue", move)).toBeUndefined()
    expect(await check("{ gh pr comment 1 -b Fix", environment, checkout, lists)).toContain(
      "could not parse its input",
    )
    // a value that is no text is still read for the terms
    expect(await run("Bash", { command: `curl ${api}?q=com.playground` })).toContain(
      '"com.playground"',
    )
  })
})

describe("the same Acme writes without a term pass", () => {
  test.each([
    [
      "a word that holds z.ai's letters but not its dot",
      "mcp__linear-shared__save_comment",
      { body: "The zxai export is fixed", issueId: "ACME-1" },
    ],
    [
      "Linear save_issue",
      "mcp__linear-shared__save_issue",
      { team: "AI", title: "Fix the export button" },
    ],
    [
      "Linear save_comment",
      "mcp__linear-shared__save_comment",
      { body: "Fixed in #12", issueId: "ACME-1" },
    ],
    [
      "Slack chat_post_message",
      "mcp__slack-shared__chat_post_message",
      { channel: "C1", text: "PR is up" },
    ],
    [
      "Slack, a message about the dashboard",
      "mcp__slack-shared__chat_post_message",
      { text: "Left it at the dashboard" },
    ],
    [
      "GitHub create_pull_request",
      "mcp__github-shared__create_pull_request",
      { body: "Fixes the export", owner: "acme-blue", repo: "app", title: "Fix export" },
    ],
  ])("%s", async (_, tool, input) => {
    expect(await mcp(tool, input)).toBeUndefined()
  })

  test.each([
    [
      "gh pr create",
      `gh pr create ${LW} --title "Fix export" --body "Fixes the export" --head fix/export`,
    ],
    ["gh pr comment", `gh pr comment 1 --body "Looks good at the dashboard"`],
    ["gh pr comment from a file", "gh pr comment 1 --body-file clean.md"],
    ["gh pr comment by a number in a variable", `gh pr comment "$PR" ${LW} --body "Fixed"`],
    [
      "gh api comment",
      `gh api repos/acme-blue/app/issues/1/comments -f body="Fixed" -F number="$N"`,
    ],
    ["git commit", `git commit -m "Fix the export button"`],
    ["git commit with a date it cannot read", `git commit -m "Fix" --date "$(date)"`],
    ["git push", "git push origin HEAD:fix/export"],
    ["git push of the current branch", "git push"],
    [
      "curl to Slack",
      `curl -H "Authorization: Bearer $SLACK_TOKEN" -d text="PR is up" https://slack.com/api/chat.postMessage`,
    ],
    [
      "words that only hold a term",
      `gh pr comment 1 --body "spotquillwright envy worker readiness-probe-timeout dashboard"`,
    ],
    ["a probe-based check", `git commit -m "Add a probe-based health check"`],
    ["a probe path", `git commit -m "Set the liveness probe-path to /healthz"`],
    [
      "worker, runner and tester words",
      `gh pr comment 1 --body "worker-pool worker-thread runner-config tester-utils"`,
    ],
  ])("%s", async (_, command) => {
    expect(await bash(command)).toBeUndefined()
  })

  test("a commit and a push on an ordinary probe branch", async () => {
    expect(await bash(`git commit -m "Raise the timeout"`, dirs.infra)).toBeUndefined()
    expect(await bash("git push -u origin HEAD", dirs.infra)).toBeUndefined()
  })

  test("a read through a literal -c alias, and a push through one to a clean branch", async () => {
    expect(await bash("git -c alias.l=log l")).toBeUndefined()
    expect(await bash("git -c alias.p=push p -u origin HEAD", dirs.infra)).toBeUndefined()
  })
})

describe("writes elsewhere pass, terms and all", () => {
  test.each([
    [
      "a acme/archive PR comment",
      `gh pr comment 1 -R acme/archive --body "${OLD.dispatcher}: worker-envy is done"`,
    ],
    [
      "a URL on acme/archive",
      `gh pr comment https://github.com/acme/archive/pull/9 -b "${OLD.builder}"`,
    ],
    [
      "gh api on acme/archive",
      `gh api repos/acme/archive/issues/9/comments -f body="${OLD.dispatcher}"`,
    ],
    ["curl to another API", `curl -d text="${OLD.dispatcher}" https://example.com/hook`],
    [
      "curl on acme/archive",
      `curl -d body="${OLD.dispatcher}" https://api.github.com/repos/acme/archive/issues/9/comments`,
    ],
    ["a push to acme/archive", `git push https://github.com/acme/archive.git HEAD:worker-envy/fix`],
  ])("%s", async (_, command) => {
    expect(await bash(command)).toBeUndefined()
  })

  test(`a commit and a push in ${OLD.dispatcher}'s checkout`, async () => {
    expect(await bash(`git commit -m "${OLD.dispatcher}: worker-envy"`, dirs.made)).toBeUndefined()
    expect(await bash("git push origin HEAD:worker-envy/fix", dirs.made)).toBeUndefined()
    expect(await bash(`gh pr comment 1 --body "${OLD.ops}"`, dirs.made)).toBeUndefined()
  })

  test("a commit in a checkout with no remote", async () => {
    const dir = join(scratch, "local")
    await mkdir(dir, { recursive: true })
    git(dir, "init", "-q")
    expect(await bash(`git commit -m "${OLD.dispatcher}"`, dir)).toBeUndefined()
  })

  test.each([
    [
      "the GitHub MCP on acme-owner",
      "mcp__github-shared__add_issue_comment",
      { body: OLD.dispatcher, owner: "acme-owner", repo: OLD.dispatcher },
    ],
    [
      "the GitHub MCP with no owner",
      "mcp__github-shared__create_gist",
      { description: OLD.dispatcher },
    ],
    ["a Linear read", "mcp__linear-shared__list_issues", { query: OLD.dispatcher }],
    ["a Linear get", "mcp__linear-shared__get_issue", { id: OLD.dispatcher }],
    ["a Slack search", "mcp__slack-shared__search_messages", { query: OLD.dispatcher }],
    [
      "a Slack history read",
      "mcp__slack-shared__conversations_history",
      { channel: OLD.dispatcher },
    ],
    ["another server", "mcp__notes__save_note", { text: OLD.dispatcher }],
  ])("%s", async (_, tool, input) => {
    expect(await mcp(tool, input)).toBeUndefined()
  })

  test("reads through gh and curl", async () => {
    expect(
      await bash(
        `gh api repos/acme-blue/app/pulls -q '.[] | select(.title | test("${OLD.dispatcher}"))'`,
      ),
    ).toBeUndefined()
    expect(
      await bash(`gh api graphql -f query='{ search(query: "${OLD.dispatcher}") { issueCount } }'`),
    ).toBeUndefined()
    expect(await bash(`gh pr view 1 ${LW}`)).toBeUndefined()
  })
})

describe("a new or forked repository and an added remote are judged", () => {
  test.each([
    ["a description", `gh repo create acme-blue/x --private -d "${OLD.dispatcher}"`],
    ["a name", `gh repo new acme-blue/${OLD.dispatcher}`],
    ["a name in a URL", `gh repo create git@github.com:acme-blue/${OLD.dispatcher}`],
    ["a fork's name", `gh repo fork acme/tool --org acme-blue --fork-name ${OLD.dispatcher}`],
    [
      "a fork by gh api",
      `gh api repos/acme/tool/forks -f organization=acme-blue -f name=${OLD.dispatcher}`,
    ],
    [
      "a fork by gh api's query",
      `gh api "repos/acme/tool/forks?organization=acme-blue" -f name=${OLD.dispatcher}`,
    ],
  ])("is refused at a term in %s", async (_, command) => {
    expect(await bash(command)).toContain(`"${OLD.dispatcher}"`)
  })

  test("is refused at a term by the GitHub MCP's fork", async () => {
    const input = { organization: "acme-blue", owner: "acme", repo: OLD.dispatcher }
    expect(await mcp("mcp__github__fork_repository", input)).toContain(`"${OLD.dispatcher}"`)
    const unread = { organization: "acme-blue", owner: 1 }
    expect(await mcp("mcp__github__fork_repository", unread)).toContain("its owner is not text")
  })

  test("passes with no owner named, which is the signed-in account", async () => {
    expect(await bash(`gh repo create ${OLD.dispatcher} --private`)).toBeUndefined()
    expect(await bash(`gh repo fork acme/tool --fork-name ${OLD.dispatcher}`)).toBeUndefined()
  })

  test("passes in an account that is not guarded, whatever its name and text", async () => {
    for (const command of [
      `gh repo create acme/${OLD.dispatcher} -d "${OLD.dispatcher}"`,
      'gh repo create "acme/$NAME" --source . --push',
      `gh repo fork acme/tool --org acme --fork-name ${OLD.dispatcher}`,
    ])
      expect(await bash(command)).toBeUndefined()
  })

  test("is refused at a create whose arguments xargs adds", async () => {
    const call = "echo a | xargs -I{} gh repo create acme-blue/x --private --source . {}"
    expect(await bash(call)).toContain("cannot read its text")
  })

  test("passes a create whose --push is off", async () => {
    expect(await bash("gh repo create acme-blue/x --source . --push=false")).toBeUndefined()
  })

  test("counts the checkout's name for a fork that names none", async () => {
    const dir = await checkout("forked", `https://github.com/acme/${OLD.dispatcher}.git`, "Init")
    expect(await bash("gh repo fork --org acme-blue", dir)).toContain(`"${OLD.dispatcher}"`)
    expect(await bash("gh repo fork --org acme-blue --fork-name tool", dir)).toBeUndefined()
    expect(await bash('cd "$D" && gh repo fork --org acme-blue')).toContain("cannot read its text")
  })

  test("takes the name as unread for a fork after a create adds a remote", async () => {
    const dir = await checkout("sourced", "https://github.com/acme/tool.git", "Init")
    const call = "gh repo create mine --source . && gh repo fork --org acme-blue"
    expect(await bash(call, dir)).toContain("cannot read its text")
  })

  test("takes the name as unread for a fork after the call changes a remote", async () => {
    const dir = await checkout("renamed", "https://github.com/acme/tool.git", "Init")
    const move = `git remote set-url origin https://github.com/acme/${OLD.dispatcher}.git`
    expect(await bash(`${move} && gh repo fork --org acme-blue`, dir)).toContain(
      "cannot read its text",
    )
  })

  test.each([
    [
      "an owner it cannot read",
      'gh repo create "$NAME" --private',
      "Write the owner and the name plainly",
    ],
    [
      "an owner it cannot read after a host",
      "gh repo create github.com/$SLUG --private",
      "Write the owner and the name plainly",
    ],
    [
      "an owner xargs supplies",
      "echo acme-blue/x | xargs gh repo create --private",
      "Write the owner and the name plainly",
    ],
    [
      "a create that also pushes",
      "gh repo create acme-blue/x --source . --push",
      "Create it without --push, then push in a call of its own",
    ],
  ])("%s is refused with its way out", async (_, command, way) => {
    expect(await bash(command)).toContain(way)
  })

  test("keeps a guarded push address for a commit after gh adds a remote", async () => {
    const dir = await checkout("pushed", "https://github.com/acme/tool.git", "Init")
    const adds = ["gh repo fork --remote", "gh repo create mine --source ."]
    const commit = 'git commit --allow-empty -m "$M"'
    for (const add of adds) expect(await bash(`${add} && ${commit}`, dir)).toBeUndefined()
    git(dir, "remote", "set-url", "--push", "origin", "https://github.com/acme-blue/tool.git")
    for (const add of adds)
      expect(await bash(`${add} && ${commit}`, dir)).toContain("cannot read its text")
  })

  test("tells a push after a repointed remote to name its place", async () => {
    const dir = await checkout("repointed", "https://github.com/acme/tool.git", OLD.dispatcher)
    const said = await bash(
      "git remote set-url origin https://github.com/acme/x.git && git push",
      dir,
    )
    expect(said).toContain("by its literal value")
    expect(said).not.toContain("run the commit")
  })

  test("leaves a commit beside a readable open remote as it was", async () => {
    const dir = await checkout("beside", "https://github.com/acme/tool.git", "Init")
    const call = `gh repo create mine --source . && git commit -m "${OLD.dispatcher}"`
    expect(await bash(call, dir)).toBeUndefined()
  })

  test("a commit after the call adds a remote is judged, and names its way out", async () => {
    const dir = join(scratch, "new")
    await mkdir(dir, { recursive: true })
    git(dir, "init", "-q")
    const add = "git remote add origin https://github.com/acme/archive.git"
    expect(await bash(`${add} && git commit -m "${OLD.dispatcher}"`, dir)).toContain(
      "then run the commit in a call of its own",
    )
    expect(await bash(`${add} && git commit -m "Fix the export button"`, dir)).toBeUndefined()
    const lost = `cd "$D" && ${add} && git commit -m "${OLD.dispatcher}"`
    expect(await bash(lost, dir)).toContain("by its literal value")
    for (const by of ["gh repo create acme/archive --source .", "gh repo fork --remote"])
      expect(await bash(`${by} && git commit -m "${OLD.dispatcher}"`, dir)).toContain(
        "then run the commit in a call of its own",
      )
  })
})

describe("a push is judged by the messages made earlier in its call", () => {
  const url = "https://github.com/acme-blue/app.git"
  const push = `git push ${url} HEAD`
  const made = "made earlier in this call"
  let dir = ""
  let other = ""

  beforeAll(async () => {
    const bare = join(scratch, "made-first.git")
    git(scratch, "init", "-q", "--bare", "-b", "main", bare)
    dir = join(scratch, "made-first")
    other = join(scratch, "made-elsewhere")
    for (const each of [dir, other]) {
      await mkdir(each, { recursive: true })
      git(each, "init", "-q", "-b", "fix")
      git(each, "commit", "-q", "--allow-empty", "-m", "Fix")
    }
    git(dir, "config", `url.${bare}.insteadOf`, url)
    git(dir, "checkout", "-q", "-b", "side")
    git(dir, "commit", "-q", "--allow-empty", "-m", OLD.dispatcher)
    git(dir, "branch", "held")
    git(dir, "checkout", "-q", "fix")
    git(dir, "worktree", "add", "-q", join(scratch, "made-tree"), "held")
  })

  test.each([
    ["a message on the command line", (words: string) => `git commit -m "${words}" && ${push}`],
    ["a message in a combined flag", (words: string) => `git commit -am "${words}" && ${push}`],
    [
      "a message that replaces the last one",
      (words: string) => `git commit --amend -m "${words}" && ${push}`,
    ],
    ["a message from a heredoc", (words: string) => `git commit -F - <<'M'\n${words}\nM\n${push}`],
    ["a trailer", (words: string) => `git commit -m ok --trailer "Note: ${words}" && ${push}`],
    ["a message of a merge", (words: string) => `git merge --no-ff -m "${words}" side && ${push}`],
    [
      "a message of a tag",
      (words: string) => `git tag -a v1 -m "${words}" && git push ${url} --tags`,
    ],
    [
      "a trailer of a tag",
      (words: string) => `git tag -a v1 -m ok --trailer "Note: ${words}" && git push ${url} --tags`,
    ],
    [
      "a message of a tag from a heredoc",
      (words: string) => `git tag -a v1 -F - <<'M'\n${words}\nM\ngit push ${url} --tags`,
    ],
    [
      "a message of a merge from a heredoc",
      (words: string) => `git merge --no-ff --file - side <<'M'\n${words}\nM\n${push}`,
    ],
    [
      "a message of a tag in its long form",
      (words: string) => `git tag v1 --message "${words}" && git push ${url} --tags`,
    ],
    [
      "a remote that the call adds",
      (words: string) =>
        `git commit -m "${words}" && git remote add origin ${url} && git push -u origin HEAD`,
    ],
    [
      "a message made in a folder it cannot tell",
      (words: string) => `git -C "$D" merge --no-ff -m "${words}" side && ${push}`,
    ],
    [
      "the first of two messages",
      (words: string) => `git commit -m "${words}" && git commit -m ok && ${push}`,
    ],
    [
      "a message that a pull request may carry",
      (words: string) =>
        `git commit -m "${words}" && gh pr create -R acme-blue/app --title Fix --body ok`,
    ],
  ])("%s is refused at a term and passes without one", async (_, command) => {
    const said = await bash(command(OLD.dispatcher), dir)
    expect(said).toContain(`"${OLD.dispatcher}"`)
    expect(said).toContain("Reword that message first")
    expect(await bash(command("Fix the export button"), dir)).toBeUndefined()
  })

  test("reads the message another commit lends", async () => {
    expect(await bash(`git commit --allow-empty -C held && ${push}`, dir)).toContain(made)
  })

  test("leaves out a message made in another repository", async () => {
    const elsewhere = `git -C ${other} commit -m "${OLD.dispatcher}"`
    expect(await bash(`${elsewhere} && ${push}`, dir)).toBeUndefined()
    const slot = `~/.playground/ops/run-slot.sh w -- env -C ${other} git commit -m`
    expect(await bash(`${slot} "${OLD.dispatcher}" && ${push}`, dir)).toBeUndefined()
    const commit = `git commit -m "${OLD.dispatcher}"`
    const away = `~/.playground/ops/run-slot.sh w -- env -C ${other}`
    for (const call of [push, "gh pr create -R acme-blue/app --title Fix --body ok"])
      expect(await bash(`${commit} && ${away} ${call}`, dir)).toBeUndefined()
    expect(await bash(`${commit} && ${away} env -C ${dir} ${push}`, dir)).toContain(made)
  })

  test("counts a message made through a program it does not know", async () => {
    for (const through of ["tool run", '~/.playground/ops/run-slot.sh w "$S"']) {
      const call = `${through} git commit -m "${OLD.dispatcher}" && ${push}`
      expect(await bash(call, dir)).toContain(`"${OLD.dispatcher}"`)
    }
    const call = `git commit -m "${OLD.dispatcher}" && tool run ${push}`
    expect(await bash(call, dir)).toContain(`"${OLD.dispatcher}"`)
  })

  test("counts a message of another folder for a push that names its repository", async () => {
    const commit = `git -C ${other} commit -m "${OLD.dispatcher}"`
    const named = `git --git-dir=${other}/.git push ${url} HEAD`
    expect(await bash(`${commit} && ${named}`, dir)).toContain(made)
    expect(await bash(`${commit} && git -c user.name=t push ${url} HEAD`, dir)).toBeUndefined()
  })

  test("counts a message for a push whose ref it cannot read, and not for a deletion", async () => {
    const commit = `git commit -m "${OLD.dispatcher}"`
    expect(await bash(`${commit} && git push "$R" "$B"`, dir)).toContain(`"${OLD.dispatcher}"`)
    for (const deletion of ["--delete old", ":old", "+:old"])
      expect(await bash(`${commit} && git push ${url} ${deletion}`, dir)).toBeUndefined()
  })

  test("leaves a push to a repository that is not guarded", async () => {
    const own = "git push https://github.com/acme/app.git HEAD"
    expect(await bash(`git commit -m "${OLD.dispatcher}" && ${own}`, dir)).toBeUndefined()
  })

  test("leaves a pull request from a named branch", async () => {
    const pr = "gh pr create -R acme-blue/app --head fix --title Fix --body ok"
    expect(await bash(`git commit -m "${OLD.dispatcher}" && ${pr}`, dir)).toBeUndefined()
  })

  test.each([
    [
      "a worktree that the call adds",
      (words: string) =>
        `git worktree add -q ../made-new -b new && git -C ../made-new commit -m "${words}" && ${push}`,
    ],
    [
      "a worktree of the same repository",
      (words: string) => `git -C ${join(scratch, "made-tree")} commit -m "${words}" && ${push}`,
    ],
    [
      "a commit that names its repository",
      (words: string) => `git -C ${other} --git-dir=${dir}/.git commit -m "${words}" && ${push}`,
    ],
    [
      "a push that names its repository by another variable",
      (words: string) =>
        `git -C ${other} commit -m "${words}" && GIT_COMMON_DIR=${other}/.git git push ${url} HEAD`,
    ],
    ["a push that names no ref", (words: string) => `git commit -m "${words}" && git push ${url}`],
    [
      "a push after the call exports its repository",
      (words: string) =>
        `git -C ${other} commit -m "${words}" && export GIT_DIR=${other}/.git && git push ${url} HEAD`,
    ],
    [
      "tags that go with a deletion",
      (words: string) => `git tag -a v1 -m "${words}" && git push ${url} :old --tags`,
    ],
    [
      "a pull request that names its repository by a variable",
      (words: string) =>
        `git -C ${other} commit -m "${words}" && GIT_DIR=${other}/.git gh pr create -R acme-blue/app --title Fix --body ok`,
    ],
    [
      "a pull request after the call exports its repository",
      (words: string) =>
        `git -C ${other} commit -m "${words}" && export GIT_DIR=${other}/.git && gh pr create -R acme-blue/app --title Fix --body ok`,
    ],
  ])("counts a message for %s", async (_, command) => {
    expect(await bash(command(OLD.dispatcher), dir)).toContain(`"${OLD.dispatcher}"`)
    expect(await bash(command("Fix the export button"), dir)).toBeUndefined()
  })

  test("reads no message from the value of an option", async () => {
    for (const call of [
      `git merge -Xignore-space-change main && ${push}`,
      `git merge -srecursive main && ${push}`,
      `git tag -ucafe v1 && git push ${url} --tags`,
      `git tag --sort -creatordate && ${push}`,
      "git tag --sort -creatordate && gh pr create -R acme-blue/app --title Fix --body ok",
      `git merge -Scafe main && ${push}`,
      `git merge -sFancy main && ${push}`,
      `git merge -XFancy main && ${push}`,
      `git tag -uFACE v1 && git push ${url} --tags`,
    ])
      expect(await bash(call, dir)).toBeUndefined()
  })

  test("counts a message of another folder for a push from a folder it cannot tell", async () => {
    const call = `git -C ${other} commit -m "${OLD.dispatcher}" && git -C "$D" push ${url} HEAD`
    expect(await bash(call, dir)).toContain(`"${OLD.dispatcher}"`)
  })

  test("passes a message that nothing in the call publishes", async () => {
    const quiet = await checkout("made-quiet", url, "Fix")
    const merge = `git merge --no-ff -m "${OLD.dispatcher}" side`
    expect(await bash(merge, quiet)).toBeUndefined()
  })

  test("refuses a push after a trailer or a file name it cannot read", async () => {
    for (const make of [
      'git commit -m ok --trailer "$NOTE"',
      'echo Fix | git merge --no-ff -F "-$NOTE" side',
    ])
      expect(await bash(`${make} && ${push}`, dir)).toContain("cannot read its text")
  })

  test("counts other folders for the one push that names its repository", async () => {
    const commit = `git -C ${other} commit -m "${OLD.dispatcher}"`
    const named = `git --git-dir=${dir}/.git push "$R" :old`
    expect(await bash(`${commit} && ${named} && ${push}`, dir)).toBeUndefined()
  })

  test("reads a message from a file as it was when the message was made", async () => {
    await mkdir(join(dir, "sub"), { recursive: true })
    await Bun.write(join(dir, "sub", "words"), OLD.dispatcher)
    await Bun.write(join(dir, "words"), "Fix")
    const merge = 'git merge --no-ff -m "$(cat words)" side'
    for (const call of [
      `cd sub && ${merge} && cd .. && ${push}`,
      `cd sub && ${merge} && echo Fix > words && ${push}`,
    ])
      expect(await bash(call, dir)).toContain(`"${OLD.dispatcher}"`)
    expect(await bash(`${merge} && cd sub && ${push}`, dir)).toBeUndefined()
  })

  test("counts a message when a folder change before it may not have run", async () => {
    const commit = `git commit -m "${OLD.dispatcher}"`
    for (const call of [
      `cd ${other} || true; ${commit}; git -C ${dir} push ${url} HEAD`,
      `cd ${other} || true; git -C . commit -m "${OLD.dispatcher}"; git -C ${dir} push ${url} HEAD`,
      `${commit}; cd ${other} || true; ${push}`,
      `${commit}; cd ${other} || true; gh pr create -R acme-blue/app --title Fix --body ok`,
    ])
      expect(await bash(call, dir)).toContain(`"${OLD.dispatcher}"`)
    const back = `f() { cd ${dir}; }; cd ${other}; f`
    const unread = `cd ${other}; f() { cd "$X"; }; f`
    for (const move of [back, unread])
      for (const call of [
        `${move}; ${commit}; git -C ${dir} push ${url} HEAD`,
        `${commit}; ${move}; ${push}`,
        `${commit}; ${move}; gh pr create -R acme-blue/app --title Fix --body ok`,
      ])
        expect(await bash(call, dir)).toContain(`"${OLD.dispatcher}"`)
    const known = `cd ${other} || true; git -C ${other} commit -m "${OLD.dispatcher}"`
    expect(await bash(`${known}; git -C ${dir} push ${url} HEAD`, dir)).toBeUndefined()
  })

  test("names the way out of a message it cannot read", async () => {
    const commit = await bash(`git commit -m "$(cat note)" && ${push}`, dir)
    expect(commit).toContain("Run the commit in a call of its own")
    const tag = await bash(`git tag -a v1 -m "$(cat note)" && git push ${url} --tags`, dir)
    expect(tag).toContain("write the text to a file")
  })
})

describe("Slack writes to the conversations the owner cleared pass, terms and all", () => {
  const post = "mcp__slack-shared__chat_post_message"
  const API = "https://slack.com/api/chat.postMessage"

  const SIGNED = `${OLD.builder} merged it\n_Sent via Playground_`
  const CLEARED = "C0EXAMPLE01"

  test("#playground passes a signed post and a signed thread reply", async () => {
    expect(await mcp(post, { channel: CLEARED, text: SIGNED })).toBeUndefined()
    expect(
      await mcp(post, { channel: CLEARED, text: `${SIGNED}\n`, thread_ts: "1791529307.301699" }),
    ).toBeUndefined()
    expect(
      await mcp("mcp__slack-shared__chat_update", { channel: CLEARED, text: SIGNED, ts: "1.2" }),
    ).toBeUndefined()
  })

  test.each([
    ["an unsigned post", { channel: CLEARED, text: "Question: does it build?" }],
    ["a post signed mid-text", { channel: CLEARED, text: "_Sent via Playground_\nquillwright" }],
    ["a misspelt signature", { channel: CLEARED, text: "hi\n_sent via Playground_" }],
    ["an unsigned thread reply", { channel: CLEARED, text: "Ack: done", thread_ts: "1.2" }],
    ["a signed post with blocks", { blocks: [], channel: CLEARED, text: SIGNED }],
    ["a post with no text, only blocks", { blocks: [], channel: CLEARED }],
    ["a signed post with attachments", { attachments: [], channel: CLEARED, text: SIGNED }],
    ["a post in markdown_text", { channel: CLEARED, markdown_text: "hi" }],
    ["a text that is not text", { channel: CLEARED, text: 7 }],
    ["a post with no text at all", { channel: CLEARED }],
    ["an edit with no text", { channel: CLEARED, ts: "1.2" }],
  ])("#playground refuses %s", async (_, input) => {
    expect(await mcp(post, input)).toContain("ends with the line _Sent via Playground_")
  })

  // A #playground post's link chips: rich_text sections of text and links, the last line the italic signature.
  const link = (url: string, text?: string) => ({ ...(text ? { text } : {}), type: "link", url })
  const words = (text: string, style?: Record<string, boolean>) => ({
    ...(style ? { style } : {}),
    text,
    type: "text",
  })
  const SIGNATURE = words("\nSent via Playground", { italic: true })
  const chips = (...elements: Record<string, unknown>[]) => [
    { elements: [{ elements, type: "rich_text_section" }], type: "rich_text" },
  ]
  const CHIPS = chips(
    words(`Finding: ${OLD.builder} merged `),
    link("https://github.com/acme/archive/pull/643", "#643"),
    SIGNATURE,
  )

  test.each([
    [
      "chat_post_message",
      "mcp__slack-shared__chat_post_message",
      { channel: CLEARED, text: SIGNED },
    ],
    [
      "chat_update",
      "mcp__slack-shared__chat_update",
      { channel: CLEARED, text: SIGNED, ts: "1.2" },
    ],
    [
      "the connector",
      "mcp__claude_ai_Slack__slack_send_message",
      { channel_id: CLEARED, message: SIGNED },
    ],
  ])("#playground passes link chips through %s", async (_, tool, input) => {
    expect(await mcp(tool, { ...input, blocks: CHIPS })).toBeUndefined()
  })

  test("#playground passes chips as a JSON string, and terms in a link's label and url", async () => {
    expect(
      await mcp(post, { blocks: JSON.stringify(CHIPS), channel: CLEARED, text: SIGNED }),
    ).toBeUndefined()
    const blocks = chips(
      link(`https://example.com/${OLD.builder}`, `${OLD.builder}'s PR`),
      SIGNATURE,
    )
    expect(await mcp(post, { blocks, channel: CLEARED, text: SIGNED })).toBeUndefined()
  })

  test("#playground passes a signature in a section of its own", async () => {
    const blocks = [
      {
        elements: [
          { elements: [link("https://example.com", "PR")], type: "rich_text_section" },
          { elements: [words("Sent via Playground", { italic: true })], type: "rich_text_section" },
        ],
        type: "rich_text",
      },
    ]
    expect(await mcp(post, { blocks, channel: CLEARED, text: SIGNED })).toBeUndefined()
  })

  test.each([
    ["a section block", [{ text: { text: "hi", type: "mrkdwn" }, type: "section" }]],
    [
      "a rich_text list",
      [
        {
          elements: [{ elements: [], style: "bullet", type: "rich_text_list" }],
          type: "rich_text",
        },
      ],
    ],
    ["a user element", chips({ type: "user", user_id: "U0EXAMPLE04" }, SIGNATURE)],
    ["a usergroup element", chips({ type: "usergroup", usergroup_id: "S0" }, SIGNATURE)],
    ["an emoji element", chips({ name: "tada", type: "emoji" }, SIGNATURE)],
    ["a link with no url", chips({ text: "PR", type: "link" }, SIGNATURE)],
    ["no signature as the last line", chips(link("https://example.com"))],
    [
      "a signature that is not italic",
      chips(link("https://example.com"), words("\nSent via Playground")),
    ],
    [
      "a signature split across elements",
      chips(words("\nSent via "), words("Playground", { italic: true })),
    ],
    ["a signature mid-blocks", chips(SIGNATURE, words("\nmore"))],
    [
      "a link with an empty label after the signature",
      chips(SIGNATURE, { text: "", type: "link", url: "https://example.com" }),
    ],
    [
      "a link with a blank label after the signature",
      chips(SIGNATURE, { text: " ", type: "link", url: "https://example.com" }),
    ],
    ["blocks that do not parse", "[{"],
    ["a block with no elements", [{ type: "rich_text" }]],
  ])("#playground refuses blocks with %s", async (_, blocks) => {
    expect(await mcp(post, { blocks, channel: CLEARED, text: SIGNED })).toContain(
      "ends with the line _Sent via Playground_",
    )
  })

  test.each([
    [
      "an unsigned text fallback",
      { blocks: CHIPS, channel: CLEARED, text: `${OLD.builder} merged it` },
    ],
    ["attachments beside them", { attachments: [], blocks: CHIPS, channel: CLEARED, text: SIGNED }],
    [
      "markdown_text beside them",
      { blocks: CHIPS, channel: CLEARED, markdown_text: "hi", text: SIGNED },
    ],
  ])("#playground refuses chips with %s", async (_, input) => {
    expect(await mcp(post, input)).toContain("ends with the line _Sent via Playground_")
  })

  test("blocks anywhere else are judged as before, their link urls and labels read", async () => {
    const blocks = (url: string, text: string) => chips(link(url, text))
    expect(
      await mcp(post, {
        blocks: blocks(`https://example.com/${OLD.builder}`, "PR"),
        channel: "C0MADEUP02",
        text: "PR",
      }),
    ).toContain(`"${OLD.builder}"`)
    expect(
      await mcp(post, {
        blocks: blocks("https://example.com", OLD.builder),
        channel: "C0MADEUP02",
        text: "PR",
      }),
    ).toContain(`"${OLD.builder}"`)
  })

  test.each([
    ["an unsigned post", `curl -d channel=${CLEARED} -d text="Question: hi" ${API}`],
    ["a post naming it in the URL", `curl -d text="hi" "${API}?channel=${CLEARED}"`],
    [
      "a signed post",
      `curl -d '{"channel":"${CLEARED}","text":"hi\\n_Sent via Playground_"}' ${API}`,
    ],
    [
      "a post with its fields in the query alone",
      `curl -X POST "${API}?channel=${CLEARED}&text=hi"`,
    ],
  ])("curl to #playground is refused, even %s", async (_, command) => {
    expect(await bash(command)).toContain("through the Slack MCP chat tools")
  })

  test.each([
    ["a history read", `curl "https://slack.com/api/conversations.history?channel=${CLEARED}"`],
    ["a -G read", `curl -G -d channel=${CLEARED} https://slack.com/api/conversations.replies`],
    ["a --get read", `curl --get -d channel=${CLEARED} https://slack.com/api/conversations.info`],
  ])("curl reading #playground passes: %s", async (_, command) => {
    expect(await bash(command)).toBeUndefined()
  })

  test.each(["D0EXAMPLE01", "D0EXAMPLE02"])("%s, a post and a thread reply", async (channel) => {
    expect(await mcp(post, { channel, text: `${OLD.builder} merged it` })).toBeUndefined()
    expect(
      await mcp(post, { channel, text: OLD.dispatcher, thread_ts: "1791529307.301699" }),
    ).toBeUndefined()
  })

  test.each([
    ["a form post", `curl -d channel=D0EXAMPLE01 -d text="${OLD.builder}" ${API}`],
    [
      "a form hidden in a JSON-looking body",
      `curl -d '{"channel":"D0EXAMPLE01","x":"&channel=C0MADEUP02&text=${OLD.builder}&"}' ${API}`,
    ],
    [
      "a url-encoded text",
      `curl --data-urlencode channel=D0EXAMPLE01 --data-urlencode "text=${OLD.builder}" ${API}`,
    ],
  ])("curl to a cleared DM is judged as before: %s", async (_, command) => {
    expect(await bash(command)).toContain(`"${OLD.builder}"`)
  })

  test.each([
    ["another channel", "C0MADEUP02"],
    ["another DM", "D0MADEUP12"],
    ["a group DM", "G0MADEUP19"],
    ["a channel by name", "#playground"],
  ])("%s is refused as before", async (_, channel) => {
    expect(await mcp(post, { channel, text: OLD.builder })).toContain("hook refused")
    expect(
      await mcp(post, { channel, text: OLD.builder, thread_ts: "1791529307.301699" }),
    ).toContain("hook refused")
    expect(await bash(`curl -d channel=${channel} -d text="${OLD.builder}" ${API}`)).toContain(
      "hook refused",
    )
  })

  test("a write that also names another channel is refused", async () => {
    expect(
      await bash(
        `curl -d channel=D0EXAMPLE01 -d channel=C0MADEUP02 -d text="${OLD.builder}" ${API}`,
      ),
    ).toContain(`"${OLD.builder}"`)
    expect(
      await bash(
        `curl -d channel=D0EXAMPLE01 -d text="${OLD.builder}" "${API}?channel=C0MADEUP02"`,
      ),
    ).toContain(`"${OLD.builder}"`)
  })

  test.each([
    [
      "a webhook, which posts where its URL is bound",
      `curl -d '{"channel":"D0EXAMPLE01","text":"${OLD.builder}"}' https://hooks.slack.com/services/T0/B0/X0`,
    ],
    [
      "files.upload, which posts to channels",
      `curl -d channel=D0EXAMPLE01 -d channels=C0MADEUP02 -d content=${OLD.builder} https://slack.com/api/files.upload`,
    ],
    [
      "files.completeUploadExternal, which posts to channel_id",
      `curl -d channel=D0EXAMPLE01 -d channel_id=C0MADEUP02 -d initial_comment=${OLD.builder} https://slack.com/api/files.completeUploadExternal`,
    ],
    [
      "a chat method naming another destination too",
      `curl -d channel=D0EXAMPLE01 -d channel_id=C0MADEUP02 -d text=${OLD.builder} ${API}`,
    ],
    [
      "a chat method over http",
      `curl -d channel=D0EXAMPLE01 -d text=${OLD.builder} http://slack.com/api/chat.postMessage`,
    ],
  ])("a cleared channel field does not clear %s", async (_, command) => {
    expect(await bash(command)).toContain(`"${OLD.builder}"`)
  })

  test.each([
    ["channel_id", { channel: "D0EXAMPLE01", channel_id: "C0MADEUP02", text: OLD.builder }],
    ["channels", { channel: "D0EXAMPLE01", channels: "C0MADEUP02", text: OLD.builder }],
    [
      "conversation_id",
      { channel: "D0EXAMPLE01", conversation_id: "C0MADEUP02", text: OLD.builder },
    ],
  ])("an MCP write that also names %s is judged as before", async (_, input) => {
    expect(await mcp("mcp__slack-x__chat_post_message", input)).toContain(`"${OLD.builder}"`)
  })

  test.each(["usergroups_me", "users_conversations"])(
    "%s, a read only a Slack gate passes, is still judged by the terms its input names with no gate",
    async (tool) => {
      expect(await mcp(`mcp__slack-x__${tool}`, { query: OLD.builder })).toContain(
        `"${OLD.builder}"`,
      )
    },
  )

  test.each(["usergroups_create", "usergroups_update"])(
    "an MCP %s naming a cleared channel is judged as before",
    async (tool) => {
      const input = { channel: "D0EXAMPLE01", name: OLD.builder }
      expect(await mcp(`mcp__slack-shared__${tool}`, input)).toContain(`"${OLD.builder}"`)
    },
  )

  test.each(["mcp__claude_ai_Slack__slack_send_message", "mcp__slack-x__slack_send_message"])(
    "the connector's %s passes a signed post to #playground, refuses an unsigned one, and clears no DM",
    async (tool) => {
      expect(await mcp(tool, { channel_id: CLEARED, message: SIGNED })).toBeUndefined()
      expect(
        await mcp(tool, { channel_id: CLEARED, message: SIGNED, thread_ts: "1.2" }),
      ).toBeUndefined()
      expect(await mcp(tool, { channel_id: CLEARED, message: "Question: hi" })).toContain(
        "ends with the line _Sent via Playground_",
      )
      expect(await mcp(tool, { channel_id: CLEARED })).toContain(
        "ends with the line _Sent via Playground_",
      )
      for (const channel_id of ["D0EXAMPLE01", "D0EXAMPLE02", "C0MADEUP02"]) {
        expect(await mcp(tool, { channel_id, message: OLD.builder })).toContain(`"${OLD.builder}"`)
      }
      expect(
        await mcp(tool, { channel: "C0MADEUP02", channel_id: CLEARED, message: SIGNED }),
      ).toContain("hook refused")
    },
  )

  test("a write whose channel it cannot read is refused", async () => {
    expect(await mcp(post, { text: OLD.builder })).toContain(`"${OLD.builder}"`)
    expect(await mcp(post, { channel: ["D0EXAMPLE01"], text: OLD.builder })).toContain(
      `"${OLD.builder}"`,
    )
    expect(await bash(`curl -d channel="$CH" -d text="${OLD.builder}" ${API}`)).toContain(
      `"${OLD.builder}"`,
    )
    expect(await bash(`curl -d text="${OLD.builder}" ${API}`)).toContain(`"${OLD.builder}"`)
  })
})

describe("a Acme write it cannot read is refused", () => {
  test.each([
    ["a body in a variable", `gh pr comment 1 ${LW} --body "$MSG"`],
    ["a body file that does not exist yet", `gh pr comment 1 ${LW} --body-file later.md`],
    ["a commit message in a variable", `git commit -m "$MSG"`],
    ["a pushed branch in a variable", `git push origin "$BRANCH"`],
    [
      "curl to Slack from a missing file",
      "curl -d @missing.json https://slack.com/api/chat.postMessage",
    ],
    ["a Linear body from stdin", "make-body | curl -d @- https://api.linear.app/graphql"],
  ])("%s", async (_, command) => {
    expect(await bash(command)).toContain("cannot read its text")
  })

  test.each([
    ["a --body-file named through a variable", `gh pr comment 1 ${LW} --body-file "$S/comment.md"`],
    [
      "a --body-file a heredoc writes in the same call",
      `cat > /tmp/body.md <<EOF\nShipped $VERSION\nEOF\ngh pr comment 1 ${LW} --body-file /tmp/body.md`,
    ],
  ])(
    "a refusal for text it cannot read names the Write-then-literal-path recipe (%s)",
    async (_, command) => {
      const reason = await bash(command)
      expect(reason).toContain("cannot read its text")
      expect(reason).toContain("write the text to a file with the Write tool first")
      expect(reason).toContain("--body-file /abs/body.md")
      expect(reason).toContain(NOT_RUN)
    },
  )

  test.each([
    [
      "whose input is not an object",
      "mcp__slack-shared__chat_post_message",
      "text",
      "is not an object",
    ],
    [
      "on GitHub whose owner it cannot read",
      "mcp__github-shared__add_issue_comment",
      { body: "x", owner: 7 },
      "owner is not text",
    ],
  ])("an MCP write %s names the input fix, not the Bash recipe", async (_, tool, input, cause) => {
    const reason = await mcp(tool, input)
    expect(reason).toContain(cause)
    expect(reason).toContain("Pass the input as an object whose fields are strings.")
    expect(reason).not.toContain("--body-file")
  })
})

describe("a pull request opened from a pushed branch is judged on its own text (#1941)", () => {
  const file = (name: string) => join(dirs.lw, name)
  const pulls = (title: string, body: string) =>
    `gh api repos/acme-blue/app/pulls -X POST -F title=@${file(title)} -F body=@${file(body)} -f head=fix/export -f base=main`
  const create = (title: string, body: string) =>
    `gh pr create ${LW} --head fix/export --title "${title}" --body-file ${file(body)}`

  test("gh api's pulls POST is refused for a factory term in its title or body file, and passes clean", async () => {
    expect(await bash(pulls("leaky.md", "clean.md"), scratch)).toContain('"worker-envy"')
    expect(await bash(pulls("clean.md", "leaky.md"), scratch)).toContain('"worker-envy"')
    expect(await bash(pulls("clean.md", "clean.md"), scratch)).toBeUndefined()
  })

  test("gh pr create with --head, outside a checkout, is judged on its title and body file", async () => {
    expect(await bash(create("Fix export", "clean.md"), scratch)).toBeUndefined()
    expect(await bash(create("Fix export", "leaky.md"), scratch)).toContain('"worker-envy"')
    expect(await bash(create("Fix by worker-envy", "clean.md"), scratch)).toContain('"worker-envy"')
  })

  test.each(["-H fix/export", "--head=fix/export", "-Hfix/export", "-dH fix/export"])(
    "gh pr create %s, outside a checkout, is judged on its text alone",
    async (head) => {
      const command = `gh pr create ${LW} ${head} --title "Fix export" --body-file ${file("clean.md")}`
      expect(await bash(command, scratch)).toBeUndefined()
    },
  )

  test("gh pr create --head from a checkout whose unpushed commit holds a term reads no commits, since it pushes none", async () => {
    expect(await bash(create("Fix export", "clean.md"), dirs.leaky)).toBeUndefined()
    expect(
      await bash(
        `gh pr create ${LW} --title "Fix export" --body-file ${file("clean.md")}`,
        dirs.leaky,
      ),
    ).toContain('"worker-envy"')
  })

  test("gh pr create with no --head, outside a checkout, stays refused for the commits it may push", async () => {
    const reason = await bash(
      `gh pr create ${LW} --title "Fix export" --body-file ${file("clean.md")}`,
      scratch,
    )
    expect(reason).toContain("cannot read its text")
    expect(reason).toContain("the commits it may push")
  })
})

describe("a write it cannot place", () => {
  test("is refused when its text holds a term", async () => {
    expect(await bash(`gh pr comment "$N" -R acme/archive --body ${OLD.dispatcher}`)).toContain(
      "cannot tell whether it writes to a guarded org",
    )
    expect(
      await bash(
        `gh api graphql -f query='mutation { addComment(input: {body: "${OLD.dispatcher}"}) { clientMutationId } }'`,
      ),
    ).toContain("cannot tell whether it writes to a guarded org")
  })

  test.each([
    ["a pull request in a variable", `gh pr comment "$N" -R acme/archive --body ${OLD.dispatcher}`],
    ["a checkout in a variable", `git -C "$WT" commit -m ${OLD.dispatcher}`],
    ["a URL in a variable", `curl -d text=${OLD.dispatcher} "$URL"`],
  ])("names the literal fix and that none of the call ran (%s)", async (_, command) => {
    const reason = await bash(command)
    expect(reason).toContain("cannot tell whether it writes to a guarded org")
    expect(reason).toContain("by its literal value")
    expect(reason).toContain("git -C /abs/checkout")
    expect(reason).toContain(NOT_RUN)
  })

  test.each([
    [
      "a pull request in a variable",
      `gh pr comment "$N" -R acme/archive --body "${OLD.dispatcher} found it"`,
      "the pull request number or URL",
      `gh pr comment 5 -R acme/archive --body "${OLD.dispatcher} found it"`,
    ],
    [
      "a GraphQL node id",
      `gh api graphql -f query='mutation { addComment(input: {body: "${OLD.dispatcher}"}) { clientMutationId } }'`,
      "a REST endpoint naming the repository in place of a GraphQL node id",
      `gh api repos/acme/archive/issues/5/comments -f body=${OLD.dispatcher}`,
    ],
  ])("names the fix that clears %s, and that fix passes", async (_, command, fix, fixed) => {
    expect(await bash(command)).toContain(fix)
    expect(await bash(fixed)).toBeUndefined()
  })

  test("a bare pull request number outside any checkout is told to name the repository or give the URL", async () => {
    const edit = (which: string) => `gh pr edit ${which} --body "${OLD.dispatcher} found it"`
    const reason = await bash(edit("5"), scratch)
    expect(reason).toContain("https://github.com/<owner>/<repo>/pull/<n>")
    expect(reason).toContain("-R <owner>/<repo>")
    expect(await bash(edit("https://github.com/acme/archive/pull/5"), scratch)).toBeUndefined()
    expect(await bash(edit("5 -R acme/archive"), scratch)).toBeUndefined()
  })

  const lost = (write: string) => `W=${dirs.lw}; cd $W && ${write}`

  test.each([
    ["gh pr create", () => lost(`gh pr create -d -B develop -t t -F "$S/x"`)],
    ["gh pr comment", () => lost(`gh pr comment 5613 -F "$S/x"`)],
    ["gh pr comment on an unreadable number", () => lost(`gh pr comment $N -F "$S/x"`)],
    ["gh pr edit", () => lost("gh pr edit 5613 --body ok")],
    ["gh issue create", () => lost("gh issue create -t t --body ok")],
    ["gh api {owner}", () => lost(`gh api repos/{owner}/{repo}/issues/5/comments -F body=@$S/x`)],
    [
      "gh api {owner} with a readable body",
      () => lost("gh api repos/{owner}/{repo}/issues/5/comments -f body=ok"),
    ],
    ["gh through env -C", () => `env -C "$W" gh pr comment 5613 --body ok`],
  ])(
    "%s with no --repo, from a directory it cannot follow, is refused whatever its text",
    async (_, command) => {
      const reason = await bash(command(), dirs.made)
      expect(reason).toContain("cannot tell which repository it writes to")
      expect(reason).toContain("--repo <owner>/<name>")
      expect(reason).toContain(NOT_RUN)
    },
  )

  test("the same write behind a literal cd is judged on its body", async () => {
    expect(
      await bash(`cd ${dirs.lw} && gh pr create -d -B develop -t t -F "$S/x"`, dirs.made),
    ).toContain("cannot read its text")
    expect(await bash(`cd ${dirs.lw} && gh pr comment 5613 --body ok`, dirs.made)).toBeUndefined()
  })

  test("a write naming --repo behind cd $W is judged on its body", async () => {
    expect(await bash(lost(`gh pr comment 5613 ${LW} -F "$S/x"`), dirs.made)).toContain(
      "cannot read its text",
    )
    expect(await bash(lost(`gh pr comment 5613 ${LW} --body ok`), dirs.made)).toBeUndefined()
    expect(
      await bash(
        lost(`gh pr comment 5613 --repo acme/archive --body ${OLD.dispatcher}`),
        dirs.made,
      ),
    ).toBeUndefined()
    expect(
      await bash(
        lost(`gh api repos/acme/archive/issues/5/comments -f body=${OLD.dispatcher}`),
        dirs.made,
      ),
    ).toBeUndefined()
    expect(
      await bash(
        lost(`gh pr comment https://github.com/acme-blue/app/pull/5 -F "$S/x"`),
        dirs.made,
      ),
    ).toContain("cannot read its text")
    expect(
      await bash(lost(`GH_REPO=acme-blue/app gh pr comment 5 -F "$S/x"`), dirs.made),
    ).toContain("cannot read its text")
  })

  test("passes when its text holds none, readable or not", async () => {
    expect(await bash(`gh pr comment "$N" -R acme/archive --body "Fixed"`)).toBeUndefined()
    expect(await bash(`gh pr comment "$N" -R acme/archive --body "$MSG"`)).toBeUndefined()
  })

  test.each([
    ["-R in a variable", `gh pr comment 1 -R "$REPO" --body "Fixed"`],
    ["-R in a variable with a body it cannot read", `gh pr comment 1 -R "$REPO" -F "$S/x"`],
    ["GH_REPO in a variable", `GH_REPO=$R gh pr comment 5 --body ok`],
    ["a gh api repository in a variable", `gh api repos/$R/issues/5/comments -f body=ok`],
    ["a gh api endpoint in a variable", `gh api "$E" -f body=ok`],
    ["a gh api repository path in a variable", `gh api "repos/$R" -X PATCH -f description=ok`],
  ])("a gh write naming its repository by %s is refused whatever its text", async (_, command) => {
    const reason = await bash(command)
    expect(reason).toContain("names it through a value the hook cannot read")
    expect(reason).toContain("--repo <owner>/<name>")
    expect(reason).toContain(NOT_RUN)
  })

  test("a gh api endpoint whose repository is literal is placed by it", async () => {
    expect(
      await bash(`gh api repos/acme/archive/issues/$N/comments -f body=${OLD.dispatcher}`),
    ).toBeUndefined()
    expect(
      await bash(`gh api repos/acme-blue/app/issues/$N/comments -f body=${OLD.dispatcher}`),
    ).toContain("a factory term")
  })

  test("a gh api endpoint outside any repository, with a variable in it, is judged on its text", async () => {
    expect(await bash("gh api -X PATCH notifications/threads/$ID -f body=ok")).toBeUndefined()
    expect(await bash("gh api -X PUT user/starred/$X")).toBeUndefined()
    expect(
      await bash(`gh api -X PATCH notifications/threads/$ID -f body=${OLD.dispatcher}`),
    ).toContain("cannot tell whether it writes to a guarded org")
  })
})

describe("its input", () => {
  test("refuses input it cannot parse that may carry a term to Acme", async () => {
    expect(
      await check(
        `{ not json: slack ${OLD.dispatcher}`,
        { CLAUDE_CONFIG_DIR: config, PLAYGROUND_DATA_DIR: join(config, "playground") },
        undefined,
        lists,
      ),
    ).toContain("could not parse")
  })

  test("allows input it cannot parse that holds no term", async () => {
    expect(
      await check(
        "{ not json: slack hello",
        { CLAUDE_CONFIG_DIR: config, PLAYGROUND_DATA_DIR: join(config, "playground") },
        undefined,
        lists,
      ),
    ).toBeUndefined()
  })

  test("an error inside the hook refuses only a call that may carry a term", async () => {
    const deep = "$(".repeat(200_000)
    expect(await bash(`gh pr comment 1 --body hi && echo ${deep}`)).toBeUndefined()
    expect(await bash(`gh pr comment 1 --body ${OLD.dispatcher} && echo ${deep}`)).toContain(
      "could not read this call",
    )
  })
})

type Entry = { hooks: { command: string; timeout?: number; type: string }[]; matcher: string }

describe("as Claude Code runs it", () => {
  const entry = async () => {
    const settings = (await Bun.file(join(root, "scripts", "factory-settings.json")).json()) as {
      hooks: { PreToolUse: Entry[] }
    }
    const found = settings.hooks.PreToolUse.find((e) =>
      e.hooks.some((h) => h.command.includes("scripts/hooks/bundled/no-playground-leak.js")),
    )
    if (!found)
      throw new Error("scripts/factory-settings.json registers no no-playground-leak hook")
    return found
  }

  test("the factory settings' matcher takes the Linear, Slack and GitHub tools, Bash reaching it through guards", async () => {
    const matcher = new RegExp((await entry()).matcher)
    for (const tool of [
      "mcp__linear-shared__save_issue",
      "mcp__claude_ai_Linear__save_comment",
      "mcp__slack-shared__chat_post_message",
      "mcp__slack-local__chat_update",
      "mcp__github-shared__create_pull_request",
      "mcp__GitHub__add_issue_comment",
    ]) {
      expect(matcher.test(tool)).toBe(true)
    }
    for (const tool of ["Bash", "Read", "Write", "Edit", "mcp__notes__save_note"]) {
      expect(matcher.test(tool)).toBe(false)
    }
  })

  const hook = async (command: string, payload: object, env: Record<string, string>) => {
    const proc = Bun.spawn(["bash", "-c", command], {
      cwd: scratch,
      env: { ...process.env, PLAYGROUND_ROLE: "worker", ...env },
      stderr: "pipe",
      stdin: new Blob([JSON.stringify(payload)]),
      stdout: "pipe",
    })
    return { code: await proc.exited, stderr: await new Response(proc.stderr).text() }
  }

  const leaky = {
    tool_input: { text: OLD.dispatcher },
    tool_name: "mcp__slack-shared__chat_post_message",
  }
  // The config folder whose list holds the stand-in old names, so a run refuses one.
  const listed = () => ({
    CLAUDE_CONFIG_DIR: config,
    PLAYGROUND_DATA_DIR: join(config, "playground"),
  })

  // CLAUDE_PROJECT_DIR is a folder in no repository, so only PLAYGROUND_REPO can name the checkout
  const away = (home: string, repo: string) => ({
    CLAUDE_PROJECT_DIR: home,
    GIT_CEILING_DIRECTORIES: scratch,
    HOME: home,
    PLAYGROUND_REPO: repo,
  })

  test("its command runs the script from the checkout PLAYGROUND_REPO names, with no skills in HOME, and exits 2 to refuse", async () => {
    const home = join(scratch, "home")
    await mkdir(home, { recursive: true })
    const [{ command }] = (await entry()).hooks
    const refused = await hook(command, leaky, { ...away(home, root), ...listed() })
    expect(refused.code).toBe(2)
    expect(refused.stderr).toContain("no-playground-leak hook refused")
    const clean = { ...leaky, tool_input: { text: "PR is up" } }
    expect(await hook(command, clean, away(home, root))).toEqual({ code: 0, stderr: "" })
  })

  test("a hook that finds no checkout refuses a factory session's call and lets any other through", async () => {
    const home = join(scratch, "nowhere")
    await mkdir(home, { recursive: true })
    const [{ command }] = (await entry()).hooks
    const refused = await hook(command, leaky, away(home, ""))
    expect(refused.code).toBe(2)
    expect(refused.stderr).toContain("Restoring the main checkout")
    expect(await hook(command, leaky, { ...away(home, ""), PLAYGROUND_ROLE: "" })).toEqual({
      code: 0,
      stderr: "",
    })
  })

  test("the script runs on its own", async () => {
    const proc = Bun.spawn(["bun", script], {
      env: { ...process.env, ...listed(), PLAYGROUND_ROLE: "worker" },
      stderr: "pipe",
      stdin: new Blob([JSON.stringify(leaky)]),
    })
    expect(await proc.exited).toBe(2)
  })
})

describe("an org whose extension gates its Slack sends", () => {
  // Acme's extension declares its Slack gate: the servers its workspace posts through, its self-DM and the send path every other post takes
  const GATE = {
    path: "the acme extension's post.ts",
    selfDm: "D0MADE0501",
    servers: ["slack-acme", "claude_ai_Slack"],
  }
  const gated = async (gate: unknown) => {
    const data = join(scratch, "gated-" + Math.random().toString(36).slice(2), "playground")
    const links = { "ext.links": { "made-up-org": ["acme-blue"] } }
    const lists = {
      "playground-terms.json": await Bun.file(
        join(config, "playground", "extensions", "hooks", "playground-terms.json"),
      ).text(),
      "slack-cleared.json": await Bun.file(
        join(config, "playground", "extensions", "hooks", "slack-cleared.json"),
      ).text(),
    }
    storeWith(data, lists, links, { "acme-blue": { ...links, "slack.gatedSends": gate } })
    return { CLAUDE_CONFIG_DIR: config, PLAYGROUND_DATA_DIR: data }
  }

  test.each([
    "chat_me_message",
    "chat_post_ephemeral",
    "chat_post_message",
    "chat_schedule_message",
    "chat_update",
  ])("refuses %s on its server to any other conversation, naming its send path", async (tool) => {
    const reason = await mcp(
      `mcp__slack-acme__${tool}`,
      { channel: "C0MADE0101", text: "the fix is up" },
      await gated(GATE),
    )
    expect(reason).toContain("gates its Slack sends")
    expect(reason).toContain("the acme extension's post.ts")
  })

  test("refuses the claude.ai connector's send, and a cleared channel or DM gets no pass on a gated server", async () => {
    const env = await gated(GATE)
    expect(
      await mcp(
        "mcp__claude_ai_Slack__slack_send_message",
        { channel_id: "C0MADE0101", message: "hi" },
        env,
      ),
    ).toContain("gates its Slack sends")
    expect(
      await mcp(
        "mcp__slack-acme__chat_post_message",
        { channel: "C0EXAMPLE01", text: "hi\n_Sent via Playground_" },
        env,
      ),
    ).toContain("gates its Slack sends")
    expect(
      await mcp("mcp__slack-acme__chat_post_message", { channel: "D0EXAMPLE01", text: "hi" }, env),
    ).toContain("gates its Slack sends")
  })

  test.each([
    ["chat_delete", "mcp__slack-acme__chat_delete", { channel: "D0MADE0501", ts: "1.2" }],
    [
      "reactions_add",
      "mcp__slack-acme__reactions_add",
      { channel: "C0MADE0101", name: "eyes", timestamp: "1.2" },
    ],
    [
      "reactions_remove",
      "mcp__slack-acme__reactions_remove",
      { channel: "C0MADE0101", name: "eyes", timestamp: "1.2" },
    ],
    ["conversations_join", "mcp__slack-acme__conversations_join", { channel: "C0MADE0101" }],
    ["conversations_leave", "mcp__slack-acme__conversations_leave", { channel: "C0MADE0101" }],
    [
      "conversations_mark",
      "mcp__slack-acme__conversations_mark",
      { channel: "C0MADE0101", ts: "1.2" },
    ],
    ["usergroups_create", "mcp__slack-acme__usergroups_create", { name: "fixers" }],
    [
      "usergroups_users_update",
      "mcp__slack-acme__usergroups_users_update",
      { usergroup: "S0GROUP01", users: "U0ONE" },
    ],
    [
      "the connector's slack_schedule_message",
      "mcp__claude_ai_Slack__slack_schedule_message",
      { channel_id: "C0MADE0101", message: "hi", post_at: 1 },
    ],
    [
      "the connector's slack_send_message_draft",
      "mcp__claude_ai_Slack__slack_send_message_draft",
      { channel_id: "C0MADE0101", message: "hi" },
    ],
    [
      "the connector's slack_create_canvas",
      "mcp__claude_ai_Slack__slack_create_canvas",
      { content: "hi", title: "notes" },
    ],
  ])(
    "refuses any other Slack write on its server, %s among them, with no self-DM pass",
    async (_, tool, input) => {
      const reason = await mcp(tool, input, await gated(GATE))
      expect(reason).toContain("gates its Slack sends")
      expect(reason).toContain("the acme extension's post.ts")
    },
  )

  test("lets every read on its server through, the connector's slack_read_ and slack_search_ tools included", async () => {
    const env = await gated(GATE)
    for (const [tool, input] of [
      ["mcp__slack-acme__conversations_replies", { channel: "C0MADE0101", ts: "1.2" }],
      ["mcp__slack-acme__users_search", { query: "a" }],
      ["mcp__slack-acme__users_conversations", { limit: 100 }],
      ["mcp__slack-acme__usergroups_me", {}],
      ["mcp__claude_ai_Slack__slack_read_channel", { channel_id: "C0MADE0101" }],
      ["mcp__claude_ai_Slack__slack_search_public", { query: "the fix" }],
    ] as const)
      expect(await mcp(tool, input, env)).toBeUndefined()
  })

  test("refuses a curl that writes to Slack's API while any org declares a gate, naming its send path, and lets a read and an ungated machine's curl be judged as before", async () => {
    const post =
      'curl -H "Authorization: Bearer $SLACK_TOKEN" -d channel=C0MADE0101 -d text="PR is up" https://slack.com/api/chat.postMessage'
    const asCurl = async (command: string, environment: Record<string, string>) =>
      check(
        JSON.stringify({
          cwd: dirs.made,
          hook_event_name: "PreToolUse",
          tool_input: { command },
          tool_name: "Bash",
        }),
        environment,
        undefined,
        lists,
      )
    for (const env of [await gated(GATE), await gated({ servers: "slack-acme" })]) {
      expect(await asCurl(post, env)).toContain("slack.gatedSends")
      expect(
        await asCurl(
          "curl https://slack.com/api/reactions.add?channel=C0MADE0101&name=eyes&timestamp=1.2",
          env,
        ),
      ).toContain("slack.gatedSends")
      // every other Slack URL is refused: an incoming webhook, a path that is not /api/<method>, a host behind user info or a trailing dot
      for (const write of [
        "curl -X POST -H 'Content-type: application/json' -d '{\"text\":\"hi\"}' https://hooks.slack.com/services/T0AAA/B0BBB/XXXX",
        "curl -d channel=C0MADE0101 -d text=hi https://slack.com//api/chat.postMessage",
        "curl -d channel=C0MADE0101 -d text=hi https://slack.com/api/conversations.history/../chat.postMessage",
        // joined, so the user info does not read as an address
        [
          "curl -d channel=C0MADE0101 -d text=hi https://x:y",
          "slack.com/api/chat.postMessage",
        ].join("@"),
        "curl -d channel=C0MADE0101 -d text=hi https://slack.com./api/chat.postMessage",
        "curl -d channel=C0MADE0101 -d text=hi slack.com/api/chat.postMessage",
      ])
        expect([write, await asCurl(write, env)]).toEqual([
          write,
          expect.stringContaining("slack.gatedSends"),
        ])
      expect(
        await asCurl(
          'curl -G -d channel=C0MADE0101 -H "Authorization: Bearer $SLACK_TOKEN" https://slack.com/api/conversations.history',
          env,
        ),
      ).toBeUndefined()
    }
    // the reads the firefighting watcher makes, and the token check, stay open under a gate
    for (const env of [await gated(GATE), await gated({ servers: "slack-acme" })])
      for (const read of [
        'curl -G -d channel=C0MADE0101 -d limit=100 -H "Authorization: Bearer $SLACK_TOKEN" https://slack.com/api/conversations.history',
        'curl -G -d channel=C0MADE0101 -d ts=1.2 -H "Authorization: Bearer $SLACK_TOKEN" https://slack.com/api/conversations.replies',
        'curl -H "Authorization: Bearer $SLACK_TOKEN" https://slack.com/api/auth.test',
        'curl -G -d query=MADECEDAR-1 -H "Authorization: Bearer $SLACK_TOKEN" https://slack.com/api/search.messages',
      ])
        expect([read, await asCurl(read, env)]).toEqual([read, undefined])
    expect(await asCurl(post, await gated(GATE))).toContain("the acme extension's post.ts")
    expect(
      await asCurl(post, {
        CLAUDE_CONFIG_DIR: config,
        PLAYGROUND_DATA_DIR: join(config, "playground"),
      }),
    ).toBeUndefined()
  })

  test("leaves the declared send path's own run alone: the extension's post.ts posts its lines through its own client, and the MCP reads the watcher makes pass", async () => {
    const env = await gated(GATE)
    const asBash = (command: string) =>
      check(
        JSON.stringify({
          cwd: dirs.made,
          hook_event_name: "PreToolUse",
          tool_input: { command },
          tool_name: "Bash",
        }),
        env,
        undefined,
        lists,
      )
    for (const run of [
      "bun --no-env-file /Users/someone/.claude-ext/acme-blue/skills/templates/scripts/post.ts review-request --pr https://github.com/acme-blue/app/pull/7 --ticket ACME-1",
      "bun --no-env-file /Users/someone/.claude-ext/acme-blue/skills/templates/scripts/post.ts triage-start --ticket ACME-1 --thread C0MADE0101/1.2",
    ])
      expect([run, await asBash(run)]).toEqual([run, undefined])
    for (const [tool, input] of [
      ["mcp__slack-acme__conversations_history", { channel: "C0MADE0101", limit: 100 }],
      ["mcp__slack-acme__conversations_replies", { channel: "C0MADE0101", ts: "1.2" }],
    ] as const)
      expect(await mcp(tool, input, env)).toBeUndefined()
  })

  test("passes a post whose only destination is the self-DM, still judged by its text", async () => {
    const env = await gated(GATE)
    expect(
      await mcp(
        "mcp__slack-acme__chat_post_message",
        { channel: "D0MADE0501", text: "MADECEDAR-1 \u00B7 triaging" },
        env,
      ),
    ).toBeUndefined()
    expect(
      await mcp(
        "mcp__slack-acme__chat_update",
        { channel: "D0MADE0501", text: "MADECEDAR-1 \u00B7 done", ts: "1.2" },
        env,
      ),
    ).toBeUndefined()
    expect(
      await mcp(
        "mcp__claude_ai_Slack__slack_send_message",
        { channel_id: "D0MADE0501", message: "hi" },
        env,
      ),
    ).toBeUndefined()
    expect(
      await mcp(
        "mcp__slack-acme__chat_post_message",
        { channel: "D0MADE0501", text: `from ${OLD.dispatcher}` },
        env,
      ),
    ).toContain(OLD.dispatcher)
  })

  test.each([
    ["a second channel key", { channel: "D0MADE0501", channel_id: "C0MADE0101", text: "hi" }],
    ["a conversation key", { channel: "D0MADE0501", conversation: "C0MADE0101", text: "hi" }],
    ["a channel list", { channel: "D0MADE0501", channels: ["C0MADE0101"], text: "hi" }],
    ["no channel", { text: "hi" }],
    ["a channel that is not text", { channel: ["D0MADE0501"], text: "hi" }],
  ])("refuses a self-DM post with %s", async (_, input) => {
    expect(await mcp("mcp__slack-acme__chat_post_message", input, await gated(GATE))).toContain(
      "gates its Slack sends",
    )
  })

  test("leaves reads, other servers and every org with no declaration as they are", async () => {
    const env = await gated(GATE)
    expect(
      await mcp("mcp__slack-acme__conversations_history", { channel: "C0MADE0101" }, env),
    ).toBeUndefined()
    expect(
      await mcp("mcp__slack-other__chat_post_message", { channel: "C0MADE0101", text: "hi" }, env),
    ).toBeUndefined()
    for (const none of [
      await gated(""),
      { CLAUDE_CONFIG_DIR: config, PLAYGROUND_DATA_DIR: join(config, "playground") },
    ])
      expect(
        await mcp(
          "mcp__slack-acme__chat_post_message",
          { channel: "C0MADE0101", text: "the fix is up" },
          none,
        ),
      ).toBeUndefined()
  })

  test.each([
    ["servers as text", { ...GATE, servers: "slack-acme" }],
    ["no send path", { selfDm: "D0MADE0501", servers: ["slack-acme"] }],
    ["a self-DM that is a channel", { ...GATE, selfDm: "C0MADE0101" }],
    ["a key it does not know", { ...GATE, extra: true }],
  ])(
    "a declaration with %s refuses every write on a Slack server, naming the fix, and lets a read and another server through",
    async (_, gate) => {
      const env = await gated(gate)
      expect(
        await mcp(
          "mcp__github-shared__chat_post_message",
          { channel: "D0MADE0501", text: "hi" },
          env,
        ),
      ).toBeUndefined()
      for (const tool of [
        "mcp__slack-acme__chat_post_message",
        "mcp__slack-other__chat_post_message",
        "mcp__slack-other__reactions_add",
      ]) {
        const reason = await mcp(tool, { channel: "D0MADE0501", text: "hi" }, env)
        expect(reason).toContain("slack.gatedSends")
        expect(reason).toContain(
          '{"path": "<its send path>", "selfDm": "D\u2026", "servers": ["<MCP server>"]}',
        )
      }
      expect(
        await mcp("mcp__slack-acme__conversations_history", { channel: "C0MADE0101" }, env),
      ).toBeUndefined()
    },
  )
})

describe("each inspectAs call keeps its own policy (PG-1702)", () => {
  const guards = (repo: string): Policy => ({
    anyWrite: true,
    find: () => undefined,
    git: true,
    guard: "A",
    guarded: (r) => `${r.owner}/${r.repo}`.toLowerCase() === repo,
    hosts: false,
    place: "p",
    what: "w",
    why: "y",
  })
  const none: Policy = {
    ...guards(""),
    anyWrite: undefined,
    guard: "B",
    guarded: () => false,
    hosts: true,
  }
  const input = (command: string) =>
    JSON.stringify({
      cwd: tmpdir(),
      hook_event_name: "PreToolUse",
      tool_input: { command },
      tool_name: "Bash",
    })
  const env = { HOME: tmpdir(), PATH: process.env.PATH }
  const judge = (policy: Policy, command: string) =>
    withDeadline(10_000, () => inspectAs(policy, input(command), env))
  // reading files first gives the walk awaits, so the other check runs inside it
  const merge = "cat /etc/hosts /etc/shells > /dev/null; gh pr merge 1 -R acme/ext"
  const read = "gh pr list -R other/x"

  test("a write the hook fails on is refused while its text cannot be checked", async () => {
    const failing: Policy = {
      ...none,
      guarded: () => {
        throw new Error("made up")
      },
    }
    const write = "gh pr comment 1 -R acme/ext -b done"
    expect(await judge(failing, write)).toBeUndefined()
    const unchecked = { detail: "d", fix: "f" }
    expect(await judge({ ...failing, unchecked }, write)).toContain("could not read this call")
  })

  test("two overlapping checks under different policies in one Promise.all both keep their verdicts", async () => {
    const alone = [await judge(guards("acme/ext"), merge), await judge(none, merge)]
    expect(alone[0]).toContain("A hook refused")
    expect(alone[1]).toBeUndefined()
    const partners = [await judge(none, read), await judge(guards("acme/ext"), read)]
    const first = await Promise.all([judge(guards("acme/ext"), merge), judge(none, read)])
    const second = await Promise.all([judge(none, merge), judge(guards("acme/ext"), read)])
    expect([first, second]).toEqual([
      [alone[0], partners[0]],
      [alone[1], partners[1]],
    ])
  })
})

describe("a Bash call no list can refuse passes before any list is read (PG-3260)", () => {
  test.each([
    ["ls -la", false],
    ["cat notes.md | wc -l", false],
    ["git log --oneline -5", true],
    ["cu''rl -s https://example.com", true],
    [String.raw`echo $'\x67it'`, true],
    ["linear issue create --title x", true],
    ["echo the repo alias", true],
  ])("%s reads the lists and the policy: %p", async (command, reads) => {
    const list = spyOn(guardLists, "guardList")
    const policy = spyOn(settings, "readPolicy")
    try {
      await bash(command)
      expect([list.mock.calls.length > 0, policy.mock.calls.length > 0]).toEqual([reads, reads])
    } finally {
      list.mockRestore()
      policy.mockRestore()
    }
  })

  test("an MCP tool still reads them", async () => {
    const list = spyOn(guardLists, "guardList")
    const policy = spyOn(settings, "readPolicy")
    try {
      await mcp("mcp__linear-shared__list_issues", { team: "AI" })
      expect([list.mock.calls.length > 0, policy.mock.calls.length > 0]).toEqual([true, true])
    } finally {
      list.mockRestore()
      policy.mockRestore()
    }
  })
})
