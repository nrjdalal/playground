import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { branchMatches, type Decision, isGo, repoOf } from "../../../scripts/hooks/hooks-off"
import { check } from "../../../scripts/hooks/no-ours-merge"
import { git } from "./scratch-git"

const NOW = new Date("2026-10-06T12:00:00Z")
let scratch = ""
let data = ""
let develop = ""
let hotfix = ""
let other = ""

// An answered decision in the shape bun run ask get prints it, its words made up: a pick of option A, a go row.
const answered = (answer: Record<string, unknown>, status = "approved"): Decision => ({
  answer: { at: "2026-10-06T09:45:43.422Z", ...answer },
  preview: {
    deny: "Hold the fix",
    options: [
      { description: "Each PR says why.", label: "Commit with hooks off" },
      { description: "Slower.", label: "Fix the audit first" },
    ],
    text: "The fix is ready, but the repository's own hook fails on what it does not touch.",
    type: "ask",
  },
  status,
})
const DECISIONS: Record<string, Decision> = {
  i1: answered({ choice: "approve", option: 0 }),
  i2: { answer: null, preview: answered({}).preview, status: "open" },
  i3: answered({ choice: "deny" }, "denied"),
  i4: answered({ choice: "deny" }),
  i5: answered({ choice: "approve", option: 7 }),
  i6: answered({ choice: "clear" }, "cleared"),
}
const read = async (ref: string): Promise<Decision> => {
  const found = DECISIONS[ref]
  if (!found) throw new Error(`no item ${ref}`)
  return found
}

const exceptions = (day: string, list: unknown) =>
  Bun.write(
    join(data, "ticket-approvals", `hooks-off-${day}.json`),
    JSON.stringify({ exceptions: list }),
  )

const repo = async (name: string, url: string, branch: string) => {
  const dir = join(scratch, name)
  git(scratch, "init", "-q", "-b", branch, dir)
  git(dir, "remote", "add", "origin", url)
  return dir
}

const commit = (cwd: string, command: string, now = NOW) =>
  check(
    JSON.stringify({
      cwd,
      hook_event_name: "PreToolUse",
      tool_input: { command },
      tool_name: "Bash",
    }),
    { PLAYGROUND_DATA_DIR: data },
    now,
    read,
  )

beforeAll(async () => {
  scratch = await mkdtemp(join(tmpdir(), "hooks-off-"))
  data = join(scratch, "data")
  develop = await repo("develop", "https://github.com/acme/widgets.git", "fix-123-develop")
  hotfix = await repo("hotfix", "git@github.com:Acme/Widgets.git", "hotfix/fix-123-main")
  other = await repo("other", "https://github.com/acme/gadgets.git", "fix-123-develop")
  await exceptions("2026-10-06", [
    { ask: "#i1", branch: "fix-123", repo: "acme/widgets" },
    { ask: "#i1", branch: "hotfix/fix-123", repo: "acme/widgets" },
    { ask: "#i1", branch: "fix-12", repo: "acme/gadgets" },
  ])
  await exceptions("2026-10-05", [{ ask: "#i1", branch: "fix-9", repo: "acme/widgets" }])
})

afterAll(async () => {
  await rm(scratch, { force: true, recursive: true })
})

describe("an owner's exception passes a commit with its hooks off", () => {
  test.each([
    ["--no-verify in its folder", () => develop, "git commit --no-verify -m x"],
    ["-n in its folder", () => develop, "git commit -n -m x"],
    [
      "git -C <folder>",
      () => scratch,
      `git -C ${join(scratch, "develop")} commit --no-verify -m x`,
    ],
    ["a second prefix on an ssh origin", () => hotfix, "git commit --no-verify -m x"],
    ["a quoted message", () => develop, 'git commit -n -m "fix: a message"'],
    ["a single-quoted message", () => develop, "git commit -n -m 'costs $5, `as is`'"],
  ])("%s", async (_, cwd, command) => {
    expect(await commit(cwd(), command)).toBeUndefined()
  })
})

test("the exception's reads of the repo each end within 2 s", async () => {
  const spawn = spyOn(Bun, "spawnSync")
  try {
    expect(await commit(develop, "git commit -n -m x")).toBeUndefined()
    const reads = spawn.mock.calls.filter(([argv]) => (argv as unknown as string[])[2] === develop)
    expect(reads.map(([, options]) => options?.timeout)).toEqual([2_000, 2_000])
  } finally {
    spawn.mockRestore()
  }
})

describe("a commit with its hooks off is still refused", () => {
  // the hook reads the branch and origin before the line runs, so a command beside the commit could move either first
  test.each([
    ["after a switch to another branch", "git switch -c main && git commit -n -m x"],
    ["after a checkout of another branch", "git checkout main; git commit -n -m x"],
    [
      "after origin is moved",
      "git remote set-url origin https://github.com/acme/secret.git && git commit -n -m x",
    ],
    ["after a cd", `cd ${join("..", "develop")} && git commit -n -m x`],
    ["beside a background checkout", "git checkout main & git commit -n -m x"],
    ["after a pipe", "git checkout main | git commit -n -m x"],
    ["inside a subshell", "(git checkout main; git commit -n -m x)"],
    ["inside a brace group", "{ git checkout main; git commit -n -m x; }"],
    ["inside bash -c", "bash -c 'git checkout main; git commit -n -m x'"],
    ["alone inside bash -c", "bash -c 'git commit -n -m x'"],
    ["beside a substitution in its message", 'git commit -n -m "$(git checkout main)"'],
    ["beside a backtick substitution", "git commit -n -m `git checkout main`"],
    ["beside a process substitution", "git commit -n -F <(git checkout main)"],
    ["inside a function", "f() { git commit -n -m x; }; f"],
  ])("%s", async (_, command) => {
    expect(await commit(develop, command)).toContain("no-ours-merge hook refuses")
  })

  // every word outside the plain literals is refused, since the shell may run code or read a path while it expands it, before git starts
  test.each([
    ["a glob", "git commit -n -m x -- *"],
    ["a ? glob", "git commit -n -m x -- a?"],
    ["a [ glob", "git commit -n -m x -- [a]"],
    ["a glob qualifier that runs code", "git commit -n -m x -- *(e:'git checkout main':)"],
    ["a glob qualifier that calls a function", "git commit -n -m x -- *(+f)"],
    ["a tilde", "git commit -n -F ~/msg.txt"],
    ["history", "git commit -n -m x !!"],
    ["a brace list", "git commit -n -m {a,b}"],
    ["an EQUALS word", "git commit -n -m x =ls"],
    ["a variable", "git commit -n -m $X"],
    ["a $ in double quotes", 'git commit -n -m "$X"'],
    ["a backtick in double quotes", 'git commit -n -m "`git checkout main`"'],
    ["a backslash in double quotes", 'git commit -n -m "a\\$X"'],
    ["a ! in double quotes", 'git commit -n -m "a!"'],
    ["a redirect", "git commit -n -m x > /dev/null"],
    ["a newline", "git commit -n -m x\ngit checkout main"],
    ["behind run-slot", `/opt/run-slot.sh w -- git -C ${join("..", "develop")} commit -n -m x`],
    ["behind a wrapper the hook cannot read", "uv run git commit -n -m x"],
    [
      "behind a wrapper whose folder option the hook does not follow",
      "sudo -D ../other git commit -n -m x",
    ],
    ["behind env and another wrapper", "env sudo -D ../other git commit -n -m x"],
    ["behind command", "command git commit -n -m x"],
    ["behind exec", "exec git commit -n -m x"],
    ["behind nice", "nice git commit -n -m x"],
    ["behind nohup", "nohup git commit -n -m x"],
    ["behind timeout", "timeout 5 git commit -n -m x"],
    ["behind xargs", "xargs git commit -n -m x"],
    ["by its path", "/usr/bin/git commit -n -m x"],
    ["behind env with an assignment", "env NODE_ENV=production git commit --no-verify -m x"],
    ["behind env with its options", "env -i -u HOME -- git commit -n -m x"],
    ["with an assignment before it", "NODE_ENV=production git commit -n -m x"],
    [
      "behind env --sp",
      String.raw`env --sp='sh -c "git checkout -q main; exec \$0 \$@"' git commit -n -m x`,
    ],
    ["behind env -iC", "env -iC../other git commit -n -m x"],
    ["behind env -vC", "env -vC../other git commit -n -m x"],
    ["behind env -0C", "env -0C../other git commit -n -m x"],
    ["behind env --ch", "env --ch=../other git commit -n -m x"],
    ["behind env --chdi", "env --chdi=../other git commit -n -m x"],
    ["behind env with a PATH", "env PATH=/tmp/evil git commit -n -m x"],
    [
      "with a config that runs code",
      "git -c core.fsmonitor='git symbolic-ref HEAD refs/heads/main; true' commit -n -a -m x",
    ],
    [
      "with a config from a variable",
      "F='git checkout -q main' git --config-env=core.fsmonitor=F commit -n -a -m x",
    ],
    ["with a config file", "git -c include.path=/tmp/cfg commit -n -a -m x"],
    ["with PATH set before it", "PATH=/tmp/evil git commit -n -m x"],
    ["with HOME set before it", "HOME=/tmp/evil git commit -n -m x"],
    ["with XDG_CONFIG_HOME set before it", "XDG_CONFIG_HOME=/tmp/evil git commit -n -m x"],
    ["with LD_PRELOAD set before it", "LD_PRELOAD=/tmp/x.so git commit -n -m x"],
    ["a GIT_ variable", "GIT_COMMON_DIR=x git commit -n -m x"],
    ["a GIT_ variable behind env", "env GIT_INDEX_FILE=x git commit -n -m x"],
    [
      "a GIT_CONFIG_COUNT",
      "GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=core.hooksPath GIT_CONFIG_VALUE_0=/dev/null git commit -n -m x",
    ],
  ])("%s", async (_, command) => {
    expect(await commit(develop, command)).toContain("run it as a plain git commit")
  })

  test("on another repository, whose prefix fix-12 does not cover fix-123", async () => {
    expect(await commit(other, "git commit --no-verify -m x")).toContain(
      "today's exceptions name no prefix of fix-123-develop in acme/gadgets",
    )
  })

  test("on another branch", async () => {
    git(develop, "symbolic-ref", "HEAD", "refs/heads/main")
    try {
      expect(await commit(develop, "git commit --no-verify -m x")).toContain(
        "no prefix of main in acme/widgets",
      )
    } finally {
      git(develop, "symbolic-ref", "HEAD", "refs/heads/fix-123-develop")
    }
  })

  test("on the day after its exception", async () => {
    const reason = await commit(
      develop,
      "git commit --no-verify -m x",
      new Date("2026-10-07T00:00:01Z"),
    )
    expect(reason).toContain("no exception is recorded for today")
    expect(reason).toContain("hooks-off-2026-10-07.json")
  })

  test("when the decision is not answered with a go", async () => {
    for (const [ask, why] of [
      ["#i2", "#i2 is not answered with a go (status open)"],
      ["#i3", "#i3 is not answered with a go (status denied)"],
      ["#i4", "#i4 is not answered with a go"],
      ["#i5", "#i5 is not answered with a go"],
      ["#i6", "#i6 is not answered with a go (status cleared)"],
      ["#i99", "#i99 cannot be read (no item i99)"],
    ]) {
      await exceptions("2026-10-08", [{ ask, branch: "fix-123", repo: "acme/widgets" }])
      const reason = await commit(
        develop,
        "git commit --no-verify -m x",
        new Date("2026-10-08T12:00:00Z"),
      )
      expect(reason).toContain(why)
    }
  })

  test("beside another command, behind env -C, from another folder git -C names, or with GIT_DIR naming another tree", async () => {
    expect(await commit(develop, 'cd "$X"; git commit --no-verify -m x')).toContain(
      "run it as a plain git commit",
    )
    expect(await commit(develop, "git -C ../other commit --no-verify -m x")).toContain(
      "no prefix of fix-123-develop in acme/gadgets",
    )
    expect(await commit(develop, "env -C ../other git commit --no-verify -m x")).toContain(
      "run it as a plain git commit",
    )
    expect(
      await commit(develop, `GIT_DIR=${join(other, ".git")} git commit --no-verify -m x`),
    ).toContain("run it as a plain git commit")
  })

  test.each([
    ["a merge", "git merge --no-verify origin/canary"],
    ["a pull", "git pull --no-verify origin canary"],
    ["an ours merge", "git merge -s ours origin/canary"],
    ["an alias", "git -c alias.c='commit --no-verify' c -m x"],
  ])("%s, whatever the exception", async (_, command) => {
    expect(await commit(develop, command)).toContain("no-ours-merge hook refuses")
  })

  test("when the Inbox read does not answer inside its budget", async () => {
    const stalled = () => new Promise<Decision>(() => {})
    const raw = JSON.stringify({
      cwd: develop,
      hook_event_name: "PreToolUse",
      tool_input: { command: "git commit -n -m x" },
      tool_name: "Bash",
    })
    expect(await check(raw, { PLAYGROUND_DATA_DIR: data }, NOW, stalled, 1000)).toContain(
      "#i1 cannot be read (timed out after 1s)",
    )
  })

  test("by a file that is not the exceptions list", async () => {
    await Bun.write(join(data, "ticket-approvals", "hooks-off-2026-10-09.json"), "{ not json")
    expect(await commit(develop, "git commit -n -m x", new Date("2026-10-09T12:00:00Z"))).toContain(
      "is not JSON",
    )
  })
})

describe("a hook manager switch while an exception is live", () => {
  // the exception covers a commit's --no-verify and -n alone, so a switch keeps its own refusal on every verb
  test.each(
    ["commit -m x", "merge origin/canary", "pull", "push"].flatMap((verb) => [
      `LEFTHOOK=0 git ${verb}`,
      `env LEFTHOOK_EXCLUDE=pre-commit git ${verb}`,
      `export LEFTHOOK=0; git ${verb}`,
    ]),
  )("refuses %s, without the variable", async (command) => {
    const reason = await commit(develop, command)
    expect(reason).toContain("no-ours-merge hook refuses")
    expect(reason).toContain("without the variable")
  })

  // a commit with its hooks off keeps the exception's own reason
  test.each(["LEFTHOOK=0 git commit -n -m x", "env LEFTHOOK=0 git commit --no-verify -m x"])(
    "refuses %s as not a plain git commit",
    async (command) => {
      const reason = await commit(develop, command)
      expect(reason).toContain("run it as a plain git commit")
      expect(reason).toContain("without the variable")
    },
  )

  test("passes a commit with hooks on and another variable set", async () => {
    expect(await commit(develop, "NODE_ENV=production git commit -m x")).toBeUndefined()
  })
})

describe("the exception's pure readers", () => {
  test("repoOf reads owner/name from https, ssh and scp-like URLs", () => {
    expect(repoOf("https://github.com/acme/widgets.git")).toBe("acme/widgets")
    expect(repoOf("git@github.com:Acme/Widgets.git")).toBe("acme/widgets")
    expect(repoOf("ssh://git@github.com/acme/widgets")).toBe("acme/widgets")
  })

  test("branchMatches takes the prefix whole or up to a - or /", () => {
    expect(branchMatches("fix-123", "fix-123")).toBe(true)
    expect(branchMatches("fix-123-main", "fix-123")).toBe(true)
    expect(branchMatches("fix-123/main", "fix-123")).toBe(true)
    expect(branchMatches("fix-1234", "fix-123")).toBe(false)
    expect(branchMatches("hotfix/fix-123-main", "fix-123")).toBe(false)
  })

  test("isGo takes a plain approve or a pick of a go row alone", () => {
    expect(isGo(DECISIONS.i1)).toBe(true)
    expect(isGo(answered({ choice: "approve" }))).toBe(true)
    for (const ref of ["i2", "i3", "i4", "i5", "i6"]) expect(isGo(DECISIONS[ref])).toBe(false)
  })
})
