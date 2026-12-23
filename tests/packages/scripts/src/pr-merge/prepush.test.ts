import { afterAll, describe, expect, test } from "bun:test"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import type { Run } from "../../../../../packages/scripts/src/pr-merge/merge"
import { prePushRefusal } from "../../../../../packages/scripts/src/pr-merge/prepush"

const env = {
  ...process.env,
  GIT_AUTHOR_EMAIL: "acct-t",
  GIT_AUTHOR_NAME: "t",
  GIT_COMMITTER_EMAIL: "acct-t",
  GIT_COMMITTER_NAME: "t",
}

const ZERO = "0".repeat(40)
const repos: string[] = []
afterAll(() => {
  for (const repo of repos) rmSync(repo, { force: true, recursive: true })
})

// A scratch clone: origin/canary adds a line to a.ts after the PR branched, and the PR merges it in.
function world() {
  const repo = mkdtempSync(join(tmpdir(), "prepush-"))
  repos.push(repo)
  const git = (...args: string[]) => {
    const proc = Bun.spawnSync(["git", "-C", repo, ...args], { env })
    if (proc.exitCode !== 0) throw new Error(proc.stderr.toString())
    return proc.stdout.toString().trim()
  }
  const run: Run = async (args) => {
    const proc = Bun.spawnSync(["git", "-C", repo, ...args], { env })
    return {
      code: proc.exitCode ?? 1,
      stderr: proc.stderr.toString(),
      stdout: proc.stdout.toString(),
    }
  }
  const write = (file: string, text: string) => writeFileSync(join(repo, file), text)
  const commit = (message: string) => {
    git("add", "-A")
    git("commit", "--quiet", "--no-verify", "-m", message)
    return git("rev-parse", "HEAD")
  }
  git("init", "--quiet", "--initial-branch=canary")
  write("a.ts", "export const a = 1\nexport const b = 2\n")
  commit("base")
  git("checkout", "--quiet", "-b", "pr")
  write("pr.ts", "export const pr = true\n")
  commit("pr: its own file")
  git("checkout", "--quiet", "canary")
  write("a.ts", "export const a = 1\nexport const b = 2\nexport const canaryAdded = 3\n")
  commit("canary: a new line")
  git("update-ref", "refs/remotes/origin/canary", "canary")
  git("checkout", "--quiet", "pr")
  const stdin = (local: string, remote = ZERO) => `refs/heads/pr ${local} refs/heads/pr ${remote}\n`
  return { commit, git, run, stdin, write }
}

describe("prePushRefusal", () => {
  test("a push whose canary merge dropped a line git merged clean is refused, naming the file and the merge", async () => {
    const w = world()
    w.git("merge", "--quiet", "--no-commit", "origin/canary")
    w.write("a.ts", "export const a = 1\nexport const b = 2\n")
    const merge = w.commit("Merge canary, dropping its line")
    const refusal = await prePushRefusal(w.run, w.stdin(merge))
    expect(refusal).toContain(`a.ts (dropped in ${merge.slice(0, 7)})`)
    expect(refusal).toContain("redo that merge plainly")
  })

  test("a plain merge of canary passes, its tree git's own merge of its parents", async () => {
    const w = world()
    w.git("merge", "--quiet", "--no-edit", "origin/canary")
    const merge = w.git("rev-parse", "HEAD")
    expect(w.git("rev-parse", `${merge}^{tree}`)).toBe(
      w.git("merge-tree", "--write-tree", `${merge}^1`, `${merge}^2`),
    )
    expect(await prePushRefusal(w.run, w.stdin(merge))).toBeNull()
  })

  // The branch's tree was made on the old canary; `parent` is the commit its squash lands on.
  const squashOn = (w: ReturnType<typeof world>, parent: string) => {
    w.git("reset", "--quiet", "--soft", parent)
    return w.commit("pr: squashed")
  }

  test("a squash of an old tree onto a newer canary is refused, naming the file and the commit it undoes", async () => {
    const w = world()
    const added = w.git("rev-parse", "origin/canary")
    const head = squashOn(w, added)
    const refusal = await prePushRefusal(w.run, w.stdin(head))
    expect(refusal).toContain(`a.ts (undoes ${added.slice(0, 7)})`)
    expect(refusal).toContain("pinned sha")
  })

  test("the same branch rebased onto canary passes", async () => {
    const w = world()
    w.git("rebase", "--quiet", "origin/canary")
    expect(await prePushRefusal(w.run, w.stdin(w.git("rev-parse", "HEAD")))).toBeNull()
  })

  test("a squash onto an older canary passes, since git's squash keeps canary's lines", async () => {
    const w = world()
    const head = squashOn(w, w.git("rev-parse", "origin/canary~1"))
    expect(await prePushRefusal(w.run, w.stdin(head))).toBeNull()
  })

  test("a squash deleting a file a canary commit added is refused", async () => {
    const w = world()
    w.git("checkout", "--quiet", "canary")
    w.write("new.ts", "export const added = true\n")
    const added = w.commit("canary: a new file")
    w.git("update-ref", "refs/remotes/origin/canary", "canary")
    w.git("checkout", "--quiet", "pr")
    w.git("merge", "--quiet", "--no-edit", "origin/canary")
    w.git("rm", "--quiet", "new.ts")
    const head = w.commit("pr: drop it")
    expect(await prePushRefusal(w.run, w.stdin(head))).toContain(
      `new.ts (undoes ${added.slice(0, 7)})`,
    )
  })

  test("a revert line naming one commit does not cover the file another commit added", async () => {
    const w = world()
    const added = w.git("rev-parse", "origin/canary")
    w.git("checkout", "--quiet", "canary")
    w.write("new.ts", "export const added = true\n")
    const second = w.commit("canary: a new file")
    w.git("update-ref", "refs/remotes/origin/canary", "canary")
    w.git("checkout", "--quiet", "pr")
    w.git("merge", "--quiet", "--no-edit", "origin/canary")
    w.git("revert", "--no-edit", added)
    w.git("rm", "--quiet", "new.ts")
    const head = w.commit("pr: drop it too")
    const refusal = await prePushRefusal(w.run, w.stdin(head))
    expect(refusal).toContain(`new.ts (undoes ${second.slice(0, 7)})`)
    expect(refusal).not.toContain("a.ts (undoes")
  })

  // canary changes a.ts again after the commit the old tree lacks
  const changedTwice = () => {
    const w = world()
    const first = w.git("rev-parse", "origin/canary")
    w.git("checkout", "--quiet", "canary")
    w.write("a.ts", "export const a = 1\nexport const b = 2\nexport const canaryAdded = 4\n")
    const second = w.commit("canary: change it again")
    w.git("update-ref", "refs/remotes/origin/canary", "canary")
    w.git("checkout", "--quiet", "pr")
    return { first, second, w }
  }

  test("a revert line for the oldest of two commits on a file does not cover the newer", async () => {
    const { first, second, w } = changedTwice()
    w.git("reset", "--quiet", "--soft", second)
    const head = w.commit(`pr: squashed\n\nThis reverts commit ${first}.`)
    const refusal = await prePushRefusal(w.run, w.stdin(head))
    expect(refusal).toContain(`a.ts (undoes ${second.slice(0, 7)})`)
    expect(refusal).not.toContain(`undoes ${first.slice(0, 7)}`)
  })

  test("a stale squash is still refused once canary changes the file elsewhere", async () => {
    const w = world()
    const lines = (top: string, bottom: string) =>
      [
        top,
        ...Array.from({ length: 12 }, (_, n) => `export const line${n} = ${n}`),
        bottom,
        "",
      ].join("\n")
    const save = (top: string, bottom: string) => {
      w.write("big.ts", lines(top, bottom))
      return w.commit("canary: big.ts")
    }
    w.git("checkout", "--quiet", "canary")
    save("// top", "// bottom")
    w.git("checkout", "--quiet", "-b", "old")
    w.git("checkout", "--quiet", "canary")
    const first = save("// top, changed", "// bottom")
    save("// top, changed", "// bottom, changed")
    w.git("update-ref", "refs/remotes/origin/canary", "canary")
    w.git("checkout", "--quiet", "old")
    w.write("pr.ts", "export const pr = true\n")
    w.commit("pr: its own file")
    const head = squashOn(w, first)
    expect(await prePushRefusal(w.run, w.stdin(head))).toContain(
      `big.ts (undoes ${first.slice(0, 7)})`,
    )
  })

  test("a move of a file a canary commit added passes", async () => {
    const w = world()
    w.git("checkout", "--quiet", "canary")
    w.write("new.ts", "export const added = true\n")
    w.commit("canary: a new file")
    w.git("update-ref", "refs/remotes/origin/canary", "canary")
    w.git("checkout", "--quiet", "pr")
    w.git("merge", "--quiet", "--no-edit", "origin/canary")
    w.git("mv", "new.ts", "moved.ts")
    const head = w.commit("pr: move it")
    expect(await prePushRefusal(w.run, w.stdin(head))).toBeNull()
  })

  test("a revert that names its commit in git revert's own line passes", async () => {
    const w = world()
    const added = w.git("rev-parse", "origin/canary")
    w.git("merge", "--quiet", "--no-edit", "origin/canary")
    w.git("revert", "--no-edit", added)
    expect(await prePushRefusal(w.run, w.stdin(w.git("rev-parse", "HEAD")))).toBeNull()
  })

  test("a merge the remote already holds is not read again, and the file it wrote back is still refused", async () => {
    const w = world()
    w.git("merge", "--quiet", "--no-commit", "origin/canary")
    w.write("a.ts", "export const a = 1\nexport const b = 2\n")
    const merge = w.commit("Merge canary, dropping its line")
    w.write("pr.ts", "export const pr = 2\n")
    const after = w.commit("pr: a commit after the merge")
    const refusal = await prePushRefusal(w.run, w.stdin(after, merge))
    expect(refusal).toContain("a.ts (undoes ")
    expect(refusal).not.toContain("dropped in")
  })

  test("a head that conflicts with canary passes, since the merge gate reports the conflict", async () => {
    const w = world()
    w.git("merge", "--quiet", "--no-commit", "origin/canary")
    w.write("a.ts", "export const a = 1\nexport const b = 2\n")
    const merge = w.commit("Merge canary, dropping its line")
    w.git("checkout", "--quiet", "canary")
    w.write("pr.ts", "export const pr = false\n")
    w.commit("canary: a pr.ts of its own")
    w.git("update-ref", "refs/remotes/origin/canary", "canary")
    expect(await prePushRefusal(w.run, w.stdin(merge))).toBeNull()
  })

  test("a branch delete and a clone with no origin/canary pass", async () => {
    const w = world()
    expect(await prePushRefusal(w.run, `(delete) ${ZERO} refs/heads/pr ${ZERO}\n`)).toBeNull()
    w.git("update-ref", "-d", "refs/remotes/origin/canary")
    const head = w.git("rev-parse", "HEAD")
    expect(await prePushRefusal(w.run, w.stdin(head))).toBeNull()
  })
})
