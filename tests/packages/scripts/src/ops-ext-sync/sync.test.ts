import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test"
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { copyView } from "../../../../../api/hono/src/lib/store/locked-copy"
import { syncExtensions } from "../../../../../packages/scripts/src/ops-ext-sync/sync"
import type { Run } from "../../../../../packages/scripts/src/ops-tick/tick"
import {
  generateIdentity,
  identityToRecipient,
} from "../../../../../packages/settings/node_modules/age-encryption"
import {
  extGit,
  rootLocked,
  setRootLock,
  unreadFiles,
  writeFiles,
} from "../../../../../packages/settings/src/folder"
import {
  copyRepo,
  lockStore,
  readCopy,
  refreshCopy,
  saveCopy,
} from "../../../../../packages/settings/src/locked-copy"
import { extensionsDir, scopeDir } from "../../../../../packages/settings/src/rendered"
import { itemFile, saveItem, storeDir } from "../../../../../packages/settings/src/secret-store"
import { setSetting } from "../../../../../packages/settings/src/settings-folder"

process.env.PLAYGROUND_LOGIN = "made-up-me"
const ME = "made-up-me"

const scratch = mkdtempSync(join(tmpdir(), "ext-sync-"))
afterAll(() => rmSync(scratch, { force: true, recursive: true }))
let n = 0

const who = (reason: string) => ({ actor: "cli", author: "owner", inboxRef: null, reason })
const note = (data: string, scope: string, text: string) =>
  writeFiles(data, scope, new Map([["docs/notes.md", text]]), {
    author: "owner",
    reason: text.trim(),
  })

// A data folder with the login's scope and an org's, each with a scratch bare repository standing in for its private GitHub one; gh answers each repo's visibility and URL, gitleaks finds nothing, unless a rule says otherwise.
const fixture = (visibility: Record<string, string> = {}) => {
  const data = join(scratch, `data-${n++}`)
  setSetting(data, { key: "factory.repo", scope: ME, value: "made-up-me/app" }, who("my repo"))
  note(data, "acme", "an acme note\n")
  const bares: Record<string, string> = {}
  for (const slug of [`${ME}/playground-${ME}`, `${ME}/playground-acme`, "acme/shared"]) {
    bares[slug] = join(scratch, `${n}-${slug.replace("/", "-")}.git`)
    Bun.spawnSync(["git", "init", "-q", "--bare", "-b", "main", bares[slug]!])
  }
  const calls: string[] = []
  const run: Run = async (argv) => {
    calls.push(argv.join(" "))
    if (argv[0] === "gh" && argv[1] === "repo" && argv[2] === "view") {
      const slug = argv[3]!
      if (!bares[slug]) return notFound(slug)
      return { code: 0, out: `${visibility[slug] ?? "PRIVATE"} ${bares[slug]}\n` }
    }
    return { code: 0, out: "" }
  }
  return { bares, calls, data, run }
}

// gh's own answer for a repository it does not find
const notFound = (slug: string) => ({
  code: 1,
  out: `GraphQL: Could not resolve to a Repository with the name '${slug}'. (repository)\n`,
})

const head = (dir: string) => extGit(dir, ["rev-parse", "HEAD"]).out.trim()

// The root's file lock: every git write a sync makes, its fetch and push included, runs under withLock, which lifts that scope's folder of a locked root for it.
test.skipIf(!Bun.which("chflags"))("a locked root syncs every scope and stays locked", async () => {
  const { bares, data, run } = fixture()
  setRootLock(data, true)
  try {
    const lines = await syncExtensions({ data, run })
    expect(lines).toHaveLength(2)
    expect(extGit(bares[`${ME}/playground-acme`]!, ["rev-parse", "main"]).out.trim()).toBe(
      head(scopeDir(data, "acme")),
    )
    expect(rootLocked(extensionsDir(data))).toBe(true)
  } finally {
    setRootLock(data, false)
  }
})

test("every scope's clone is pushed to <login>/playground-<scope>, set as its origin", async () => {
  const { bares, data, run } = fixture()
  const lines = await syncExtensions({ data, run })
  expect(lines).toEqual([
    `acme synced with ${ME}/playground-acme at ${head(scopeDir(data, "acme")).slice(0, 7)}`,
    `${ME} synced with ${ME}/playground-${ME} at ${head(scopeDir(data, ME)).slice(0, 7)}`,
  ])
  expect(extGit(bares[`${ME}/playground-acme`]!, ["rev-parse", "main"]).out.trim()).toBe(
    head(scopeDir(data, "acme")),
  )
  expect(extGit(scopeDir(data, ME), ["remote", "get-url", "origin"]).out.trim()).toBe(
    bares[`${ME}/playground-${ME}`]!,
  )
})

test("ext.repos names another repository for a scope, and a sync names one scope alone", async () => {
  const { bares, data, run } = fixture()
  setSetting(data, { key: "ext.repos", scope: ME, value: { acme: "acme/shared" } }, who("shared"))
  expect(await syncExtensions({ data, only: "acme", run })).toEqual([
    `acme synced with acme/shared at ${head(scopeDir(data, "acme")).slice(0, 7)}`,
  ])
  expect(extGit(bares["acme/shared"]!, ["rev-parse", "main"]).out.trim()).toBe(
    head(scopeDir(data, "acme")),
  )
  expect(
    extGit(bares[`${ME}/playground-${ME}`]!, ["rev-parse", "-q", "--verify", "main"]).code,
  ).not.toBe(0)
})

const ROOMS = { "example-bot": "example/room#1" }

test("a settings.json that does not read stops no scope's sync, keeps policy.json, and a pull that mends it rebuilds it", async () => {
  const { bares, data, run } = fixture()
  setSetting(data, { key: "bot.rooms", scope: ME, value: ROOMS }, who("rooms"))
  await syncExtensions({ data, run })
  const settings = join(scopeDir(data, ME), "settings.json")
  const policy = join(extensionsDir(data), "policy.json")
  const [good, kept] = [settings, policy].map((path) => readFileSync(path, "utf8"))
  const other = join(scratch, `mend-${n}`)
  Bun.spawnSync(["git", "clone", "-q", bares[`${ME}/playground-${ME}`]!, other])
  const push = async (text: string) => {
    await Bun.write(join(other, "settings.json"), text)
    for (const args of [
      ["add", "-A"],
      ["commit", "-q", "-m", "x"],
      ["push", "-q"],
    ])
      extGit(other, args, {
        GIT_AUTHOR_EMAIL: "o@example.com",
        GIT_AUTHOR_NAME: "o",
        GIT_COMMITTER_EMAIL: "o@example.com",
        GIT_COMMITTER_NAME: "o",
      })
  }
  await push(good!.slice(0, -3))
  const why = `${ME}'s settings.json does not read, so no setting changes until it is mended: ${settings}`
  for (let i = 0; i < 2; i++) {
    const failed = await syncExtensions({ data, run }).catch((error: Error) => error.message)
    expect(failed).toContain(why)
    expect(failed).toContain("acme synced with")
    expect(failed).toContain(`${ME} synced with`)
    expect(readFileSync(policy, "utf8")).toBe(kept!)
  }
  const told: string[] = []
  expect(await syncExtensions({ data, run, tell: (line) => void told.push(line) })).toContain(why)
  expect(told).toEqual([])
  await push(good!.replace("made-up-me/app", "made-up-me/other"))
  expect(await syncExtensions({ data, run })).toHaveLength(2)
  expect(JSON.parse(readFileSync(policy, "utf8")).values).toMatchObject({
    "bot.rooms": ROOMS,
    "factory.repo": "made-up-me/other",
  })
})

test.each(["{", null])(
  "a settings.json damaged or gone on the disk alone (%p) stops its own scope's sync, stays as it was, and another scope synced by name reports good",
  async (body) => {
    const { data, run } = fixture()
    setSetting(data, { key: "bot.rooms", scope: ME, value: ROOMS }, who("rooms"))
    await syncExtensions({ data, run })
    const settings = join(scopeDir(data, ME), "settings.json")
    const policy = join(extensionsDir(data), "policy.json")
    const [good, kept] = [settings, policy].map((path) => readFileSync(path, "utf8"))
    if (body) writeFileSync(settings, body)
    else rmSync(settings)
    const why = unreadFiles(data)[0]!
    expect(why).toContain(settings)
    const failed = await syncExtensions({ data, run }).catch((error: Error) => error.message)
    expect(failed).toContain(`${ME}: `)
    expect(failed).toContain(why)
    expect(failed).toContain("acme synced with")
    expect(failed).not.toContain(`${ME} synced with`)
    expect(await syncExtensions({ data, only: "acme", run })).toEqual([
      expect.stringMatching(/^acme synced with /),
      why,
    ])
    expect(existsSync(settings) ? readFileSync(settings, "utf8") : null).toBe(body)
    expect(readFileSync(policy, "utf8")).toBe(kept!)
    writeFileSync(settings, good!)
    expect(await syncExtensions({ data, run })).toHaveLength(2)
  },
)

test("a policy.json that cannot be written fails the sync with its own reason", async () => {
  const { data, run } = fixture()
  const policy = join(extensionsDir(data), "policy.json")
  rmSync(policy)
  mkdirSync(join(policy, "made-up"), { recursive: true })
  await expect(syncExtensions({ data, run })).rejects.toThrow("policy.json")
})

// The fixture synced once, then a commit pushed from another machine and a new note here, with the clone's git told never to guess an identity (a fresh runner's has none to guess from) and given the identity named, if any.
const behind = async (identity: string[] = []) => {
  const { bares, data, run } = fixture()
  await syncExtensions({ data, run })
  const clone = scopeDir(data, "acme")
  extGit(clone, ["config", "user.useConfigOnly", "true"])
  for (const [key, value] of [
    ["user.name", identity[0]],
    ["user.email", identity[1]],
  ])
    if (value) extGit(clone, ["config", key!, value])
  const other = join(scratch, `other-${n}`)
  Bun.spawnSync(["git", "clone", "-q", bares[`${ME}/playground-acme`]!, other])
  await Bun.write(join(other, "docs/other.md"), "from the other machine\n")
  for (const args of [
    ["add", "-A"],
    ["-c", "user.name=x", "-c", "user.email=x@example.test", "commit", "-qm", "other"],
    ["push", "-q", "origin", "HEAD:main"],
  ])
    Bun.spawnSync(["git", "-C", other, ...args])
  note(data, "acme", "a second acme note\n")
  return { bares, clone, data, run }
}

const committer = (clone: string) => extGit(clone, ["log", "-1", "--format=%cn <%ce>"]).out.trim()

test("a commit pushed from another machine is pulled in with a rebase before the push, on a machine with no git identity", async () => {
  const { bares, clone, data, run } = await behind()
  await syncExtensions({ data, only: "acme", run })
  expect(extGit(clone, ["log", "--format=%s"]).out.trim().split("\n")).toEqual([
    "a second acme note",
    "other",
    "an acme note",
  ])
  expect(extGit(bares[`${ME}/playground-acme`]!, ["rev-parse", "main"]).out.trim()).toBe(
    head(clone),
  )
  expect(committer(clone)).toBe("Playground <playground>")
})

test("the rebase keeps the machine's own git identity as its committer", async () => {
  const { clone, data, run } = await behind(["Made Up", "made-up@example.test"])
  await syncExtensions({ data, only: "acme", run })
  expect(committer(clone)).toBe("Made Up <made-up@example.test>")
})

test("a pull that changes an org's script folder installs it under ops at the new revision, so its job restarts on it (PG-3469)", async () => {
  const { bares, data, run } = fixture()
  writeFiles(data, "acme", new Map([["scripts/watch/run.sh", "echo one\n"]]), {
    author: "owner",
    reason: "watch one",
  })
  await syncExtensions({ data, run })
  const other = join(scratch, `other-scripts-${n++}`)
  Bun.spawnSync(["git", "clone", "-q", bares[`${ME}/playground-acme`]!, other])
  await Bun.write(join(other, "scripts/watch/run.sh"), "echo two\n")
  for (const args of [
    ["add", "-A"],
    ["-c", "user.name=x", "-c", "user.email=x@example.test", "commit", "-qm", "watch two"],
    ["push", "-q", "origin", "HEAD:main"],
  ])
    Bun.spawnSync(["git", "-C", other, ...args])
  const lines = await syncExtensions({ data, only: "acme", run })
  const ops = join(data, "ops", "watch")
  const revision = extGit(scopeDir(data, "acme"), [
    "log",
    "-1",
    "--format=%h",
    "--",
    "scripts/watch",
  ])
  expect(existsSync(join(ops, ".revision")) && readFileSync(join(ops, ".revision"), "utf8")).toBe(
    `${revision.out.trim()}\n`,
  )
  expect(readFileSync(join(ops, "run.sh"), "utf8")).toBe("echo two\n")
  expect(lines.at(-1)).toBe("installed under ops: watch/run.sh, watch/.revision")
})

test("a public repository is refused and nothing is pushed there, while the other scopes still sync", async () => {
  const { bares, data, run } = fixture({ [`${ME}/playground-acme`]: "PUBLIC" })
  await expect(syncExtensions({ data, run })).rejects.toThrow(
    `acme: refused: ${ME}/playground-acme is public, and a scope syncs only with a private repository`,
  )
  expect(
    extGit(bares[`${ME}/playground-acme`]!, ["rev-parse", "-q", "--verify", "main"]).code,
  ).not.toBe(0)
  expect(extGit(bares[`${ME}/playground-${ME}`]!, ["rev-parse", "main"]).out.trim()).toBe(
    head(scopeDir(data, ME)),
  )
})

test("a secret-shaped file stops that scope's push, naming the file and its kind alone", async () => {
  const { calls, data, run } = fixture()
  note(data, "acme", `token ghp_${"a".repeat(36)}\n`)
  await expect(syncExtensions({ data, only: "acme", run })).rejects.toThrow(
    "acme: refused, nothing pushed: docs/notes.md holds a GitHub token",
  )
  expect(calls.some((call) => call.includes("push"))).toBe(false)
})

test("gitleaks finding a leak in a scope's history stops its push", async () => {
  if (!Bun.which("gitleaks")) return
  const { data } = fixture()
  const run: Run = async (argv) =>
    argv[0] === "gitleaks" ? { code: 1, out: "leaks found" } : notFound(argv[3]!)
  await expect(syncExtensions({ data, only: "acme", run })).rejects.toThrow("gitleaks found a leak")
})

describe("the check of a scope's commits", () => {
  // a made-up value of the CLI's own token shape, put together here so no file holds it whole
  const MADE_UP = ["pgcli", "0".repeat(64)].join("_")
  const KIND = "a Playground CLI token"
  const PATH = process.env.PATH
  const WHO = ["-c", "user.name=x", "-c", "user.email=x@example.test"]
  // git alone, the same on every machine
  const bin = join(scratch, "bin")
  mkdirSync(bin)
  symlinkSync(Bun.which("git")!, join(bin, "git"))
  beforeEach(() => {
    process.env.PATH = bin
  })
  afterEach(() => {
    process.env.PATH = PATH
  })

  // One commit in a scope's clone by plain git, a null file deleted; its short sha.
  const commit = async (
    clone: string,
    files: Record<string, string | null>,
    message = "a change",
    env: Record<string, string> = {},
  ) => {
    for (const [path, text] of Object.entries(files))
      if (text === null) rmSync(join(clone, path))
      else await Bun.write(join(clone, path), text)
    extGit(clone, ["add", "-A"])
    const args = [...WHO, "commit", "-q", "--allow-empty", "-m", message]
    expect(extGit(clone, args, env).code).toBe(0)
    return extGit(clone, ["rev-parse", "--short", "HEAD"]).out
  }
  const mainOf = (bare: string) => extGit(bare, ["rev-parse", "-q", "--verify", "main"]).out
  const refusal = async (data: string, run: Run) => {
    const error = await syncExtensions({ data, only: "acme", run }).then(
      () => null,
      (thrown: Error) => thrown.message,
    )
    expect(error).not.toBeNull()
    expect(error).not.toContain(MADE_UP)
    return error
  }

  for (const first of [true, false])
    test(`a file in one commit and gone in the next stops ${first ? "a first" : "a later"} push, naming the file, the kind and the commit`, async () => {
      const { bares, data, run } = fixture()
      const bare = bares[`${ME}/playground-acme`]!
      const clone = scopeDir(data, "acme")
      if (!first) await syncExtensions({ data, only: "acme", run })
      const before = mainOf(bare)
      const at = await commit(clone, { "docs/key.md": `${MADE_UP}\n` })
      await commit(clone, { "docs/key.md": null })
      expect(await refusal(data, run)).toBe(
        `ext sync: acme: refused, nothing pushed: docs/key.md holds ${KIND}, in commit ${at}, not pushed yet`,
      )
      expect(mainOf(bare)).toBe(before)
    })

  test("a file edited on disk and not committed is read as the push sends it", async () => {
    const { bares, data, run } = fixture()
    const clone = scopeDir(data, "acme")
    const at = await commit(clone, { "docs/key.md": `${MADE_UP}\n` })
    await Bun.write(join(clone, "docs/key.md"), "nothing here\n")
    expect(await refusal(data, run)).toContain(`docs/key.md holds ${KIND}, in commit ${at}`)
    expect(mainOf(bares[`${ME}/playground-acme`]!)).toBe("")
  })

  test("a commit's message and a file's name are read too, and the line hides the value a name holds", async () => {
    const said = fixture()
    const first = await commit(scopeDir(said.data, "acme"), {}, `note ${MADE_UP}`)
    const second = await commit(scopeDir(said.data, "acme"), {}, `more ${MADE_UP}`)
    expect(await refusal(said.data, said.run)).toContain(
      `the message of commit ${first} holds ${KIND}; the message of commit ${second} holds ${KIND}`,
    )
    const named = fixture()
    const clone = scopeDir(named.data, "acme")
    const path = `docs/${MADE_UP}/key.md`
    const added = await commit(clone, { [path]: `${MADE_UP}\n` })
    await commit(clone, { [path]: null })
    const line = await refusal(named.data, named.run)
    expect(line).toContain(`a file name in docs holds ${KIND}, in commit ${added}`)
    expect(line).toContain(`docs/[hidden]/key.md holds ${KIND}, in commit ${added}`)
  })

  for (const [what, before] of [
    ["a tab", "a\t"],
    ["a line end", "a\n"],
    ["an accented letter", "\u00e9"],
  ])
    test(`a file's name is read after ${what}`, async () => {
      const { data, run } = fixture()
      const at = await commit(scopeDir(data, "acme"), { [`${before}${MADE_UP}`]: "a note\n" })
      expect(await refusal(data, run)).toBe(
        `ext sync: acme: refused, nothing pushed: a file name in its top folder holds ${KIND}, in commit ${at}, not pushed yet`,
      )
    })

  test("a place that several commits hold is named once, with the first of them", async () => {
    const { data, run } = fixture()
    const clone = scopeDir(data, "acme")
    const at = await commit(clone, { [`docs/${MADE_UP}.md`]: "a note\n" })
    await commit(clone, { "docs/one.md": "one\n" })
    await commit(clone, { "docs/two.md": "two\n" })
    expect(await refusal(data, run)).toBe(
      `ext sync: acme: refused, nothing pushed: a file name in docs holds ${KIND}, in commit ${at}, not pushed yet`,
    )
  })

  test("a place is named with its first commit when a merge joins two lines of commits", async () => {
    const { data, run } = fixture()
    const clone = scopeDir(data, "acme")
    const dated = (day: number) => ({
      GIT_AUTHOR_DATE: `2030-01-0${day}T00:00:00Z`,
      GIT_COMMITTER_DATE: `2030-01-0${day}T00:00:00Z`,
    })
    const at = await commit(clone, { "docs/key.md": `${MADE_UP}\n` }, "first", dated(3))
    extGit(clone, ["branch", "side"])
    await commit(clone, { "docs/one.md": "one\n" }, "one", dated(4))
    extGit(clone, ["checkout", "-q", "side"])
    // older by its clock than the commit it follows
    await commit(clone, { "docs/two.md": "two\n" }, "two", dated(1))
    extGit(clone, ["checkout", "-q", "main"])
    expect(extGit(clone, [...WHO, "merge", "-q", "-m", "both", "side"], dated(5)).code).toBe(0)
    await commit(clone, { "docs/key.md": null }, "last", dated(6))
    expect(await refusal(data, run)).toBe(
      `ext sync: acme: refused, nothing pushed: docs/key.md holds ${KIND}, in commit ${at}, not pushed yet`,
    )
  })

  test("a file on disk that cannot be read stops the push on one line that hides the value its path holds", async () => {
    const { bares, data, run } = fixture()
    const clone = scopeDir(data, "acme")
    await commit(clone, { [`docs/${MADE_UP}/note.md`]: "a note\n" })
    rmSync(join(clone, "docs", MADE_UP, "note.md"))
    expect(await refusal(data, run)).toBe(
      "ext sync: acme: refused, nothing pushed: docs/[hidden]/note.md could not be read (ENOENT)",
    )
    expect(mainOf(bares[`${ME}/playground-acme`]!)).toBe("")
  })

  test("a line about a file on disk hides the value its path holds", async () => {
    const { data, run } = fixture()
    await commit(scopeDir(data, "acme"), { [`docs/${MADE_UP}/key.md`]: `${MADE_UP}\n` })
    expect(await refusal(data, run)).toBe(
      `ext sync: acme: refused, nothing pushed: docs/[hidden]/key.md holds ${KIND}`,
    )
  })

  for (const what of ["an object", "a commit's parent"])
    test(`${what} with a stand-in in the clone is read as the push sends it`, async () => {
      const { bares, data, run } = fixture()
      const clone = scopeDir(data, "acme")
      const at = await commit(clone, { "docs/key.md": `${MADE_UP}\n` })
      const [held, clean] = ["HEAD:docs/key.md", "HEAD:docs/notes.md"].map(
        (name) => extGit(clone, ["rev-parse", name]).out,
      )
      await commit(clone, { "docs/key.md": null })
      const args = what === "an object" ? [held!, clean!] : ["--graft", "HEAD"]
      expect(extGit(clone, ["replace", ...args]).code).toBe(0)
      expect(await refusal(data, run)).toContain(`docs/key.md holds ${KIND}, in commit ${at}`)
      expect(mainOf(bares[`${ME}/playground-acme`]!)).toBe("")
    })

  test("a tag stays in the clone", async () => {
    const { bares, data, run } = fixture()
    const clone = scopeDir(data, "acme")
    extGit(clone, ["config", "push.followTags", "true"])
    expect(extGit(clone, [...WHO, "tag", "-a", "one", "-m", "a tag"]).code).toBe(0)
    expect(await syncExtensions({ data, only: "acme", run })).toHaveLength(1)
    const bare = bares[`${ME}/playground-acme`]!
    expect(mainOf(bare)).toBe(head(clone))
    expect(extGit(bare, ["tag"]).out).toBe("")
  })

  test("a file that comes back is named with the commit the push sends", async () => {
    const { bares, data, run } = fixture()
    const clone = scopeDir(data, "acme")
    await commit(clone, { "docs/key.md": `${MADE_UP}\n` })
    await commit(clone, { "docs/key.md": null })
    extGit(clone, ["remote", "add", "origin", bares[`${ME}/playground-acme`]!])
    expect(extGit(clone, ["push", "-q", "origin", "HEAD:main"]).code).toBe(0)
    const at = await commit(clone, { "docs/key.md": `${MADE_UP}\n` })
    await commit(clone, { "docs/key.md": null })
    expect(await refusal(data, run)).toContain(`docs/key.md holds ${KIND}, in commit ${at}`)
  })

  for (const kind of ["a file", "a file list"])
    test(`${kind} git cannot read stops the push on one line that says so`, async () => {
      const { bares, data, run } = fixture()
      const bare = bares[`${ME}/playground-acme`]!
      const clone = scopeDir(data, "acme")
      await syncExtensions({ data, only: "acme", run })
      const before = mainOf(bare)
      await commit(clone, { "docs/gone.md": "a note\n" })
      const lost = extGit(clone, [
        "rev-parse",
        kind === "a file" ? "HEAD:docs/gone.md" : "HEAD:docs",
      ])
      await commit(clone, { "docs/gone.md": null })
      const object = join(clone, ".git/objects", lost.out.slice(0, 2), lost.out.slice(2))
      rmSync(object)
      // git answers a damaged file with several lines, and a missing one with one
      if (kind === "a file") await Bun.write(object, "damaged")
      const line = await refusal(data, run)
      expect(line).toStartWith(
        "ext sync: acme: refused, nothing pushed: its history could not be checked: ",
      )
      expect(line).toContain(lost.out.slice(2))
      expect(line).not.toContain("\n")
      expect(mainOf(bare)).toBe(before)
    })

  test("a scope moved to a new, empty repository has its whole history read", async () => {
    const { bares, data, run } = fixture()
    const clone = scopeDir(data, "acme")
    const at = await commit(clone, { "docs/key.md": `${MADE_UP}\n` })
    await commit(clone, { "docs/key.md": null })
    extGit(clone, ["remote", "add", "origin", bares[`${ME}/playground-acme`]!])
    expect(extGit(clone, ["push", "-q", "origin", "HEAD:main"]).code).toBe(0)
    setSetting(data, { key: "ext.repos", scope: ME, value: { acme: "acme/shared" } }, who("shared"))
    expect(await refusal(data, run)).toContain(`docs/key.md holds ${KIND}, in commit ${at}`)
    expect(mainOf(bares["acme/shared"]!)).toBe("")
  })

  test("only what the push sends is read", async () => {
    const { bares, data, run } = fixture()
    const bare = bares[`${ME}/playground-acme`]!
    const clone = scopeDir(data, "acme")
    await commit(clone, { "docs/key.md": `${MADE_UP}\n` })
    await commit(clone, { "docs/key.md": null })
    extGit(clone, ["remote", "add", "origin", bare])
    expect(extGit(clone, ["push", "-q", "origin", "HEAD:main"]).code).toBe(0)
    await commit(clone, { "docs/new.md": "a new note\n" })
    expect(await syncExtensions({ data, only: "acme", run })).toHaveLength(1)
    expect(mainOf(bare)).toBe(head(clone))
  })

  test("a scope whose commits are clean syncs, a file removed among them", async () => {
    const { bares, calls, data, run } = fixture()
    const clone = scopeDir(data, "acme")
    await commit(clone, { "docs/old.md": "an old note\n" })
    await commit(clone, { "docs/old.md": null })
    expect(await syncExtensions({ data, only: "acme", run })).toEqual([
      `acme synced with ${ME}/playground-acme at ${head(clone).slice(0, 7)}`,
    ])
    expect(mainOf(bares[`${ME}/playground-acme`]!)).toBe(head(clone))
    expect(calls.some((call) => call.startsWith("gitleaks"))).toBe(false)
  })

  // acme synced once, and another clone of its repository whose commits push() puts on main there
  const elsewhere = async () => {
    const { bares, data, run } = fixture()
    await syncExtensions({ data, only: "acme", run })
    const bare = bares[`${ME}/playground-acme`]!
    const other = join(scratch, `elsewhere-${n++}`)
    expect(extGit(scratch, ["clone", "-q", bare, other]).code).toBe(0)
    const push = () => expect(extGit(other, ["push", "-q", "origin", "HEAD:main"]).code).toBe(0)
    const told: string[] = []
    const sync = () =>
      syncExtensions({ data, only: "acme", run, tell: (line) => void told.push(line) })
    return { bare, clone: scopeDir(data, "acme"), data, other, push, run, sync, told }
  }
  const CAME = `acme: found in what came from ${ME}/playground-acme, on GitHub already: `

  test("a commit's message, a file's name and a file that came in are named once with their commit", async () => {
    const { bare, clone, data, other, push, sync, told } = await elsewhere()
    const said = await commit(other, {}, `note ${MADE_UP}`)
    const named = await commit(other, { [`docs/${MADE_UP}.md`]: "a note\n" })
    const held = await commit(other, { "docs/key.md": `${MADE_UP}\n` })
    await commit(other, { [`docs/${MADE_UP}.md`]: null, "docs/key.md": null })
    push()
    note(data, "acme", "a second acme note\n")
    expect(await sync()).toEqual([
      `acme synced with ${ME}/playground-acme at ${head(clone).slice(0, 7)}`,
    ])
    expect(told).toEqual([
      `${CAME}the message of commit ${said} holds ${KIND}; a file name in docs holds ${KIND}, in commit ${named}; docs/key.md holds ${KIND}, in commit ${held}`,
    ])
    expect(mainOf(bare)).toBe(head(clone))
    await sync()
    expect(told).toHaveLength(1)
  })

  test("a file that came in with a find is named, and the next run's disk check stops the push", async () => {
    const { bare, clone, data, other, push, sync, told } = await elsewhere()
    const at = await commit(other, { "docs/key.md": `${MADE_UP}\n` })
    push()
    await sync()
    expect(told).toEqual([`${CAME}docs/key.md holds ${KIND}, in commit ${at}`])
    expect(mainOf(bare)).toBe(head(clone))
    note(data, "acme", "a second acme note\n")
    await expect(sync()).rejects.toThrow(`acme: refused, nothing pushed: docs/key.md holds ${KIND}`)
    expect(told).toHaveLength(1)
    expect(mainOf(bare)).not.toBe(head(clone))
  })

  test("a file that came in and git cannot read is one line, and the sync goes on", async () => {
    const { bare, clone, other, push, sync, told } = await elsewhere()
    await commit(other, { "docs/gone.md": "a note\n" })
    const lost = extGit(other, ["rev-parse", "HEAD:docs/gone.md"]).out
    await commit(other, { "docs/gone.md": null })
    push()
    expect(extGit(clone, ["fetch", "-q", "origin"]).code).toBe(0)
    rmSync(join(clone, ".git/objects", lost.slice(0, 2), lost.slice(2)))
    expect(await sync()).toHaveLength(1)
    expect(told).toEqual([expect.stringContaining(`${CAME}its history could not be checked: `)])
    expect(told[0]).toContain(lost)
    expect(head(clone)).toBe(mainOf(bare))
  })

  test("what came in is named again while the rebase onto it fails", async () => {
    const { data, other, push, sync, told } = await elsewhere()
    const at = await commit(other, { "docs/notes.md": "theirs\n" }, `note ${MADE_UP}`)
    push()
    note(data, "acme", "ours\n")
    const line = `${CAME}the message of commit ${at} holds ${KIND}`
    for (const lines of [[line], [line, line]]) {
      await expect(sync()).rejects.toThrow("acme: its commits do not rebase onto")
      expect(told).toEqual(lines)
    }
  })

  test("a commit another machine brought in first is a line of its sync there, and is named here at the next run", async () => {
    const { data, other, push, run, sync, told } = await elsewhere()
    const peer = join(scratch, `peer-${n++}`)
    cpSync(data, peer, { recursive: true })
    const at = await commit(other, {}, `note ${MADE_UP}`)
    push()
    const line = `${CAME}the message of commit ${at} holds ${KIND}`
    expect(await syncExtensions({ data: peer, only: "acme", run })).toEqual([
      line,
      `acme synced with ${ME}/playground-acme at ${at}`,
    ])
    await sync()
    expect(told).toEqual([line])
  })
})

describe("the address of the push", () => {
  const MORE = "git gave more than one push address for"
  const OTHER = "git gave a different push address than GitHub's for"
  const FETCH = "git gave a different fetch address than GitHub's for"
  const cases: [string, string, (here: string, there: string) => string[][]][] = [
    ["a push address of its own", OTHER, (_, there) => [["remote.origin.pushurl", there]]],
    [
      "two push addresses",
      MORE,
      (here, there) => [
        ["remote.origin.pushurl", here],
        ["remote.origin.pushurl", there],
      ],
    ],
    ["a second address", MORE, (_, there) => [["remote.origin.url", there]]],
    ["a rewrite of the push address", OTHER, (h, t) => [[`url.${t}.pushInsteadOf`, h]]],
    ["a rewrite of every address", FETCH, (h, t) => [[`url.${t}.insteadOf`, h]]],
  ]
  for (const [what, why, settings] of cases)
    test(`${what} stops the push, on a line that names no address`, async () => {
      const { bares, data, run } = fixture()
      await syncExtensions({ data, only: "acme", run })
      const here = bares[`${ME}/playground-acme`]!
      const there = bares["acme/shared"]!
      const clone = scopeDir(data, "acme")
      const before = extGit(here, ["rev-parse", "main"]).out
      for (const [key, value] of settings(here, there))
        expect(extGit(clone, ["config", "--add", key!, value!]).code).toBe(0)
      note(data, "acme", "a second acme note\n")
      const message = await syncExtensions({ data, only: "acme", run }).then(
        (lines) => lines.join("; "),
        (error: Error) => error.message,
      )
      expect(message).toBe(`ext sync: acme: refused, nothing pushed: ${why} ${ME}/playground-acme`)
      expect(extGit(here, ["rev-parse", "main"]).out).toBe(before)
      expect(extGit(there, ["rev-parse", "-q", "--verify", "main"]).code).not.toBe(0)
    })

  test("a fetch address of its own stops the sync before the fetch", async () => {
    const { bares, data, run } = fixture()
    await syncExtensions({ data, only: "acme", run })
    const here = bares[`${ME}/playground-acme`]!
    const there = bares["acme/shared"]!
    const clone = scopeDir(data, "acme")
    const before = extGit(here, ["rev-parse", "main"]).out
    const other = mkdtempSync(join(scratch, "other-"))
    extGit(other, ["clone", "-q", here, "."])
    const who = ["-c", "user.name=x", "-c", "user.email=x@example.test"]
    extGit(other, [...who, "commit", "-q", "--allow-empty", "-m", "held there alone"])
    expect(extGit(other, ["push", "-q", there, "HEAD:main"]).code).toBe(0)
    extGit(clone, ["config", `url.${there}.insteadOf`, here])
    extGit(clone, ["config", `url.${here}.pushInsteadOf`, here])
    expect(extGit(clone, ["remote", "get-url", "--push", "origin"]).out.trim()).toBe(here)
    await expect(syncExtensions({ data, only: "acme", run })).rejects.toThrow(
      new Error(`ext sync: acme: refused, nothing pushed: ${FETCH} ${ME}/playground-acme`),
    )
    expect(extGit(clone, ["rev-parse", "origin/main"]).out).toBe(before)
    expect(extGit(here, ["rev-parse", "main"]).out).toBe(before)
  })
})

test("a secret-shaped file on disk is named while the look-up fails", async () => {
  const { data } = fixture()
  note(data, "acme", `token ghp_${"a".repeat(36)}\n`)
  const run: Run = async () => ({ code: 1, out: "error connecting to api.github.com\n" })
  await expect(syncExtensions({ data, only: "acme", run })).rejects.toThrow(
    "acme: refused, nothing pushed: docs/notes.md holds a GitHub token",
  )
})

test("a scope with no commit yet is skipped, and the others still sync", async () => {
  const { bares, data, run } = fixture()
  Bun.spawnSync(["git", "init", "-q", "-b", "main", scopeDir(data, "corp")])
  Bun.spawnSync([
    "git",
    "init",
    "-q",
    "--bare",
    "-b",
    "main",
    (bares[`${ME}/playground-corp`] = join(scratch, `${n++}-corp.git`)),
  ])
  const lines = await syncExtensions({ data, run })
  expect(lines).toContain("corp has no commit yet, so nothing is pushed")
  expect(lines.filter((line) => line.includes(" synced with "))).toHaveLength(2)
})

test("a repository gh no longer finds is a problem for a scope that had one, its main still known here or not (#4712)", async () => {
  const { bares, data, run } = fixture()
  await syncExtensions({ data, run })
  delete bares[`${ME}/playground-acme`]
  // the problem comes first, since an alert is cut at its end
  const lost = `ext sync: acme: gh finds no ${ME}/playground-acme, and this extension had a repository before: its login may have lost access; ${ME} synced with ${ME}/playground-${ME} at ${head(scopeDir(data, ME)).slice(0, 7)}`
  await expect(syncExtensions({ data, run })).rejects.toThrow(lost)
  extGit(scopeDir(data, "acme"), ["update-ref", "-d", "refs/remotes/origin/main"])
  await expect(syncExtensions({ data, run })).rejects.toThrow(lost)
})

test("a look-up that fails is a problem with gh's reason, and never reads as a missing repository (#4712)", async () => {
  const cases: [string, { code: number; out: string }, string][] = [
    [
      "login",
      {
        code: 1,
        out: "\nHTTP 401: Bad credentials (https://api.github.com/graphql)\nTry authenticating with: gh auth login\n",
      },
      "HTTP 401: Bad credentials (https://api.github.com/graphql)",
    ],
    [
      "network",
      {
        code: 1,
        out: 'Post "https://api.github.com/graphql": proxyconnect tcp: dial tcp 127.0.0.1:9: connect: connection refused\n',
      },
      'Post "https://api.github.com/graphql": proxyconnect tcp: dial tcp 127.0.0.1:9: connect: connection refused',
    ],
    ["timeout", { code: 143, out: "" }, "gh exited 143"],
  ]
  for (const [label, answer, why] of cases)
    for (const synced of [false, true]) {
      const { data, run } = fixture()
      if (synced) await syncExtensions({ data, run })
      const failing: Run = async (argv) => (argv[0] === "gh" ? answer : run(argv))
      const message = await syncExtensions({ data, only: "acme", run: failing }).then(
        (lines) => lines.join("; "),
        (error: Error) => error.message,
      )
      expect([label, message]).toEqual([
        label,
        `ext sync: acme: gh could not look up ${ME}/playground-acme: ${why}`,
      ])
    }
})

test("with no repository the scope stays local, and with no scope there is nothing to sync", async () => {
  const { data } = fixture()
  const none: Run = async (argv) => (argv[0] === "gh" ? notFound(argv[3]!) : { code: 0, out: "" })
  expect(await syncExtensions({ data, only: "acme", run: none })).toEqual([
    `acme stays on this machine: there is no ${ME}/playground-acme; playground ext init creates it`,
  ])
  expect(await syncExtensions({ data: join(scratch, "empty"), run: none })).toEqual([
    "no scope to sync yet",
  ])
})

describe("a locked copy from each of two computers", () => {
  const user = "someone"
  const recipient = generateIdentity().then(identityToRecipient)
  const put = (data: string, service: string) =>
    saveItem(itemFile(storeDir(data), { account: user, service }), `made-up value of ${service}`)
  const prove = async (data: string) =>
    saveCopy(data, await lockStore(data, await recipient, { user }), {
      provedAt: "2026-12-31T00:00:00.000Z",
      recipient: await recipient,
      repo: copyRepo(data),
    })
  // two computers whose login's scope syncs with one repository, each with a store of its own
  const two = async (before?: (one: string) => Promise<unknown>) => {
    const { bares, data: one, run } = fixture()
    const bare = bares[`${ME}/playground-${ME}`]!
    const sync = (data: string) => syncExtensions({ data, only: ME, run })
    put(one, "playground-one")
    await before?.(one)
    await sync(one)
    const other = join(scratch, `data-${n++}`)
    mkdirSync(extensionsDir(other), { recursive: true })
    Bun.spawnSync(["git", "clone", "-q", bare, scopeDir(other, ME)])
    put(other, "playground-other")
    const onGitHub = (path: string) => extGit(bare, ["show", `main:${path}`]).out
    return { one, onGitHub, other, sync }
  }
  const alone = async (data: string) => {
    const { copy, stays, travels } = await copyView(data, { store: storeDir(data), user })
    return { mine: copy?.mine, names: [...travels, ...stays] }
  }

  test("a proof on each: the first one sent stays, the other's settings still go, and it names what it holds in no copy", async () => {
    const { one, onGitHub, other, sync } = await two()
    await prove(one)
    await prove(other)
    setSetting(other, { key: "ext.order", scope: ME, value: ["acme"] }, who("a setting after it"))
    await sync(one)
    await sync(other)
    expect(onGitHub("docs/locked-copy.md")).toBe(readCopy(one)!.trim())
    expect(readCopy(other)).toBe(readCopy(one))
    expect(onGitHub("settings.json")).toContain("ext.order")
    expect(await alone(one)).toEqual({ mine: true, names: ["playground-one (someone)"] })
    expect(await alone(other)).toEqual({ mine: false, names: ["playground-other (someone)"] })
  })

  test("a computer that comes later reads the copy there as another's, and a key made on it takes the copy over", async () => {
    const { one, onGitHub, other, sync } = await two(prove)
    expect(readCopy(other)).toBe(readCopy(one))
    expect(await alone(other)).toEqual({ mine: false, names: ["playground-other (someone)"] })
    await prove(other)
    await sync(other)
    await sync(one)
    expect(onGitHub("docs/locked-copy.md")).toBe(readCopy(other)!.trim())
    expect((await alone(other)).mine).toBe(true)
    expect((await alone(one)).mine).toBe(false)
  })

  test("a renewal on one after a proof on the other", async () => {
    const { one, onGitHub, other, sync } = await two()
    await prove(one)
    await sync(one)
    await sync(other)
    await prove(other)
    put(one, "playground-one-more")
    expect(await refreshCopy(one, async () => true, { user })).toBe(true)
    await sync(other)
    await sync(one)
    expect(readCopy(one)).toBe(readCopy(other))
    expect(onGitHub("docs/locked-copy.md")).toBe(readCopy(other)!.trim())
    expect((await alone(one)).mine).toBe(false)
    expect(await refreshCopy(one, async () => true, { user })).toBe(false)
  })
})
