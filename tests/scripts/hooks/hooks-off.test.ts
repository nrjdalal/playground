import { afterAll, beforeAll, describe, expect, test } from "bun:test"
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
    ["behind env", () => develop, "env NODE_ENV=production git commit --no-verify -m x"],
  ])("%s", async (_, cwd, command) => {
    expect(await commit(cwd(), command)).toBeUndefined()
  })
})

describe("a commit with its hooks off is still refused", () => {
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

  test("from a folder it cannot prove, or with GIT_DIR naming another tree", async () => {
    expect(await commit(develop, 'cd "$X"; git commit --no-verify -m x')).toContain(
      "cannot prove which folder",
    )
    expect(
      await commit(develop, `GIT_DIR=${join(other, ".git")} git commit --no-verify -m x`),
    ).toContain("cannot prove which folder")
  })

  test.each([
    ["a merge", "git merge --no-verify origin/canary"],
    ["a pull", "git pull --no-verify origin canary"],
    ["an ours merge", "git merge -s ours origin/canary"],
    ["an alias", "git -c alias.c='commit --no-verify' c -m x"],
  ])("%s, whatever the exception", async (_, command) => {
    expect(await commit(develop, command)).toContain("no-ours-merge hook refuses")
  })

  test("by a file that is not the exceptions list", async () => {
    await Bun.write(join(data, "ticket-approvals", "hooks-off-2026-10-09.json"), "{ not json")
    expect(await commit(develop, "git commit -n -m x", new Date("2026-10-09T12:00:00Z"))).toContain(
      "is not JSON",
    )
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
