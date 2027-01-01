import { afterAll, beforeAll, expect, spyOn, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir, userInfo } from "node:os"
import { dirname, join } from "node:path"

import { copyView } from "../../../../../api/hono/src/lib/store/locked-copy"
import { beats } from "../../../../../packages/scripts/src/ops-ext-sync/cli"
import { syncExtensions } from "../../../../../packages/scripts/src/ops-ext-sync/sync"
import type { Context } from "../../../../../packages/scripts/src/ops-tick/tick"
import {
  generateIdentity,
  identityToRecipient,
} from "../../../../../packages/settings/node_modules/age-encryption"
import { extGit, writeFiles } from "../../../../../packages/settings/src/folder"
import {
  copyRepo,
  copySent,
  copyState,
  lockStore,
  readCopy,
  saveCopy,
} from "../../../../../packages/settings/src/locked-copy"
import { scopeDir } from "../../../../../packages/settings/src/rendered"
import { itemFile, saveItem, storeDir } from "../../../../../packages/settings/src/secret-store"
import { setSetting } from "../../../../../packages/settings/src/settings-folder"

const ME = "made-up-me"
const scratch = mkdtempSync(join(tmpdir(), "ext-sync-beats-"))
const login = process.env.PLAYGROUND_LOGIN
const log = spyOn(console, "log").mockImplementation(() => {})
beforeAll(() => {
  process.env.PLAYGROUND_LOGIN = ME
})
afterAll(() => {
  if (login === undefined) delete process.env.PLAYGROUND_LOGIN
  else process.env.PLAYGROUND_LOGIN = login
  log.mockRestore()
  rmSync(scratch, { force: true, recursive: true })
})

type Answer = { code: number; out: string }
const slugOf = (scope: string) => `${ME}/playground-${scope}`
const SYNCED = (scope: string): Answer => ({
  code: 0,
  out: `${scope} synced with ${slugOf(scope)} at 1111111\n`,
})

// A data folder with the login's scope and acme's, each with a scratch bare repository that gh answers as private unless visibility says otherwise, and a checkout whose .env names the peers; ssh answers what peers gives for its machine and scope, in place of any real call.
const setUp = (peers: Record<string, (scope: string) => Answer>) => {
  const root = mkdtempSync(join(scratch, "case-"))
  const data = join(root, "data")
  const note = (scope: string, text: string) =>
    writeFiles(data, scope, new Map([["docs/notes.md", `${text}\n`]]), {
      author: "owner",
      reason: text,
    })
  setSetting(
    data,
    { key: "factory.repo", scope: ME, value: "made-up-me/app" },
    { actor: "cli", author: "owner", inboxRef: null, reason: "my repo" },
  )
  note("acme", "an acme note")
  const named = Object.keys(peers).map((name) => `${name}=me@${name}`)
  writeFileSync(
    join(root, ".env"),
    `PLAYGROUND_PEERS=${named.join(",")}\nPLAYGROUND_PEER_KEY=/k/made-up\n`,
  )
  const visibility: Record<string, string> = {}
  const bare = (slug: string) => join(root, `${slug.replace("/", "-")}.git`)
  for (const scope of ["acme", ME])
    Bun.spawnSync(["git", "init", "-q", "--bare", "-b", "main", bare(slugOf(scope))])
  const calls: string[][] = []
  const sent: string[] = []
  const ctx: Context = {
    now: new Date("2026-11-18T02:30:00Z"),
    ops: join(data, "ops"),
    repo: root,
    run: async (argv) => {
      calls.push(argv)
      if (argv[0] === "ssh")
        return peers[argv.find((word) => word.startsWith("me@"))!.slice(3)]!(argv.at(-1)!)
      if (argv[0] !== "gh") return { code: 0, out: "" }
      const slug = argv[3]!
      return { code: 0, out: `${visibility[slug] ?? "PRIVATE"} ${bare(slug)}\n` }
    },
    send: async (to, text) => {
      sent.push(`${to}: ${text}`)
      return true
    },
  }
  const all = beats()
  // one run of a beat: whether it threw, what it sent, every program it ran, and each peer and scope it reached
  const beat = (name: string) => async () => {
    calls.length = 0
    sent.length = 0
    const threw = await all
      .find((b) => b.name === name)!
      .run(ctx)
      .then(
        () => false,
        () => true,
      )
    const ssh = calls.filter(([program]) => program === "ssh")
    return {
      peers: ssh.map((argv) => `${argv.find((w) => w.startsWith("me@"))!.slice(3)} ${argv.at(-1)}`),
      ran: calls.length,
      sent: [...sent],
      ssh,
      threw,
    }
  }
  const head = (dir: string, ref: string) => extGit(dir, ["rev-parse", ref]).out.trim()
  return {
    all,
    at: (path: string) => join(data, "extensions", path),
    bareOf: (scope: string) => bare(slugOf(scope)),
    ctx,
    data,
    nightly: beat("ext-sync"),
    kept: () => {
      const path = join(data, "ops/log/ops-ext-sync.log")
      return existsSync(path) ? readFileSync(path, "utf8").trimEnd().split("\n") : []
    },
    note,
    pushed: (scope: string) =>
      head(bare(slugOf(scope)), "main") === head(scopeDir(data, scope), "HEAD"),
    soon: beat("ext-sync-soon"),
    visibility,
  }
}

const REFUSED = `acme: refused: ${slugOf("acme")} is public, and a scope syncs only with a private repository`

test("after a good push each peer runs its own ext sync of each scope, and a level peer sends nothing", async () => {
  const { nightly, pushed } = setUp({ "spark-test": SYNCED })
  const { sent, ssh, threw } = await nightly()
  const argvOf = (scope: string) =>
    "ssh -i /k/made-up -o IdentitiesOnly=yes -o BatchMode=yes -o ConnectTimeout=5 me@spark-test env"
      .split(" ")
      .concat('PATH="$HOME/.bun/bin:$PATH"', "playground", "ext", "sync", scope)
  expect(ssh).toEqual([argvOf("acme"), argvOf(ME)])
  expect({ sent, threw }).toEqual({ sent: [], threw: false })
  expect([pushed("acme"), pushed(ME)]).toEqual([true, true])
})

test("a scope that fails here goes to ops once, and each peer syncs the other scopes alone", async () => {
  const { nightly, visibility } = setUp({ "spark-test": SYNCED })
  visibility[slugOf("acme")] = "PUBLIC"
  const { peers, sent, threw } = await nightly()
  expect(peers).toEqual([`spark-test ${ME}`])
  expect(sent).toEqual([expect.stringContaining(REFUSED)])
  expect(threw).toBe(true)
})

test("a look-up that fails here reaches ops with gh's reason, and the other scopes still sync (#4712)", async () => {
  const { ctx, nightly, pushed } = setUp({ "spark-test": SYNCED })
  const { run } = ctx
  ctx.run = async (argv, ...rest) =>
    argv[0] === "gh" && argv[3] === slugOf("acme")
      ? { code: 1, out: "HTTP 401: Bad credentials (https://api.github.com/graphql)\n" }
      : run(argv, ...rest)
  const { peers, sent, threw } = await nightly()
  expect(sent).toEqual([
    expect.stringContaining(
      `acme: gh could not look up ${slugOf("acme")}: HTTP 401: Bad credentials (https://api.github.com/graphql)`,
    ),
  ])
  expect({ peers, pushed: pushed(ME), threw }).toEqual({
    peers: [`spark-test ${ME}`],
    pushed: true,
    threw: true,
  })
})

const pusher = (bare: string) => {
  const other = mkdtempSync(join(scratch, "other-"))
  extGit(other, ["clone", "-q", bare, "."])
  return (word: string) => {
    const who = ["-c", "user.name=x", "-c", "user.email=x@example.test"]
    const message = `${word} ghp_${"a".repeat(36)}`
    extGit(other, [...who, "commit", "-q", "--allow-empty", "-m", message])
    expect(extGit(other, ["push", "-q", "origin", "HEAD:main"]).code).toBe(0)
    const at = extGit(other, ["rev-parse", "--short", "HEAD"]).out
    return `acme: found in what came from ${slugOf("acme")}, on GitHub already: the message of commit ${at} holds a GitHub token`
  }
}

test("a find in what came in goes to ops, is kept, and fails no beat", async () => {
  const { bareOf, kept, nightly, visibility } = setUp({ "spark-test": SYNCED })
  await nightly()
  const push = pusher(bareOf("acme"))
  const first = push("one")
  const { peers, sent, threw } = await nightly()
  expect({ sent, threw }).toEqual({ sent: [`ops: ${first}`], threw: false })
  expect(peers).toEqual(["spark-test acme", `spark-test ${ME}`])
  expect(kept().filter((line) => line.endsWith(first))).toEqual([
    `2026-11-18T02:30:00.000Z ${first}`,
  ])
  const second = push("two")
  visibility[slugOf(ME)] = "PUBLIC"
  const both = await nightly()
  expect(both.sent).toEqual([`ops: ${second}`, expect.stringContaining(`${ME}: refused: `)])
  expect(both.threw).toBe(true)
})

test("a find in what came in is kept and sent before the peers sync", async () => {
  let cut = false
  const { bareOf, kept, nightly } = setUp({
    "spark-test": (scope) => {
      if (cut) throw new Error("cut")
      return SYNCED(scope)
    },
  })
  await nightly()
  const find = pusher(bareOf("acme"))("one")
  cut = true
  const { sent, threw } = await nightly()
  expect({ sent, threw }).toEqual({ sent: [`ops: ${find}`], threw: true })
  expect(kept().at(-1)).toBe(`2026-11-18T02:30:00.000Z ${find}`)
  cut = false
  expect((await nightly()).sent).toEqual([])
})

test("with every scope failed here no peer runs", async () => {
  const { nightly, visibility } = setUp({ "spark-test": SYNCED })
  visibility[slugOf("acme")] = visibility[slugOf(ME)] = "PUBLIC"
  const { peers, sent } = await nightly()
  expect(peers).toEqual([])
  expect(sent).toHaveLength(1)
})

test("a peer ssh cannot reach is one line naming it, and the next peer still syncs", async () => {
  const { nightly } = setUp({
    "spark-down": () => ({ code: 255, out: "ssh: connect to host spark-down: timed out\n" }),
    "spark-test": SYNCED,
  })
  const { peers, sent, threw } = await nightly()
  expect(peers.toSorted()).toEqual(["spark-down acme", "spark-test acme", `spark-test ${ME}`])
  expect(sent).toEqual([
    "ops: ext sync: peer spark-down not reached: ssh: connect to host spark-down: timed out",
  ])
  expect(threw).toBe(true)
})

test("a peer whose sync exits 0 with a scope left on its machine, or fails one, is one line with each reason", async () => {
  const LOCK = `extensions' lock: lifted and relocked /made-up/extensions/${ME} in 2 ms\n`
  const stays = `stays on this machine: there is no ${slugOf("acme")}`
  const { nightly } = setUp({
    "spark-test": (scope) =>
      scope === "acme"
        ? { code: 0, out: `acme ${stays}\ninstalled under ops: watch/run.sh\n` }
        : {
            code: 1,
            out: `${LOCK}playground ext: ext sync: ${scope}: its commits do not rebase\n`,
          },
  })
  expect((await nightly()).sent).toEqual([
    `ops: ext sync: peer spark-test did not sync: acme ${stays}; playground ext: ext sync: ${ME}: its commits do not rebase`,
  ])
})

test("a peer's refused push reaches ops with its reason", async () => {
  const why =
    "acme: refused, nothing pushed: docs/key.md holds a GitHub token, in commit 0a1b2c3, not pushed yet"
  const { nightly } = setUp({
    "spark-test": (scope) =>
      scope === "acme"
        ? { code: 1, out: `a note first\nplayground ext: ext sync: ${why}\na note last\n` }
        : SYNCED(scope),
  })
  expect((await nightly()).sent).toEqual([
    `ops: ext sync: peer spark-test did not sync: playground ext: ext sync: ${why}`,
  ])
})

test("each run keeps its result with its time: every scope and peer that synced, and every problem", async () => {
  const { kept, nightly, soon, visibility } = setUp({
    "spark-down": () => ({ code: 255, out: "timed out\n" }),
    "spark-test": SYNCED,
  })
  const synced = (scope: string) =>
    expect.stringMatching(
      new RegExp(`^2026-11-18T02:30:00.000Z ${scope} synced with ${slugOf(scope)} at \\w+$`),
    )
  await nightly()
  expect(kept()).toEqual([
    synced("acme"),
    synced(ME),
    `2026-11-18T02:30:00.000Z peer spark-test synced acme, ${ME}`,
    "2026-11-18T02:30:00.000Z ext sync: peer spark-down not reached: timed out",
  ])
  await soon()
  expect(kept()).toHaveLength(4)
  visibility[slugOf("acme")] = visibility[slugOf(ME)] = "PUBLIC"
  await nightly()
  expect(kept()).toHaveLength(5)
  expect(kept()[4]).toContain(REFUSED)
})

test("a result that cannot be kept fails no sync, and its alerts still go out", async () => {
  const { ctx, nightly, pushed, visibility } = setUp({ "spark-test": SYNCED })
  await Bun.write(join(ctx.ops, "log"), "a file where the folder goes\n")
  const error = spyOn(console, "error").mockImplementation(() => {})
  try {
    expect(await nightly()).toMatchObject({ sent: [], threw: false })
    expect(pushed("acme")).toBe(true)
    expect(error).toHaveBeenCalledTimes(1)
    visibility[slugOf("acme")] = "PUBLIC"
    expect((await nightly()).sent).toEqual([expect.stringContaining(REFUSED)])
  } finally {
    error.mockRestore()
  }
})

test("a result is kept when its alert fails", async () => {
  const { ctx, kept, nightly, visibility } = setUp({ "spark-test": SYNCED })
  visibility[slugOf("acme")] = "PUBLIC"
  ctx.send = async () => {
    throw new Error("no alert went out")
  }
  expect((await nightly()).threw).toBe(true)
  expect(kept()).toEqual([
    expect.stringContaining(`${ME} synced with ${slugOf(ME)}`),
    expect.stringContaining(`peer spark-test synced ${ME}`),
    expect.stringContaining(REFUSED),
  ])
})

test("a peer list that does not read is one line, and no peer runs", async () => {
  const { ctx, nightly } = setUp({ "spark-test": SYNCED })
  writeFileSync(join(ctx.repo, ".env"), "PLAYGROUND_PEERS=no-target\n")
  const { peers, sent } = await nightly()
  expect(peers).toEqual([])
  expect(sent).toEqual([expect.stringContaining("no peer synced: PLAYGROUND_PEERS")])
})

test("the 5-minute beat does nothing while no scope is ahead, and syncs here and on the peer once one is", async () => {
  const { all, nightly, note, pushed, soon } = setUp({ "spark-test": SYNCED })
  expect(all.map(({ cron, name }) => [name, cron])).toEqual([
    ["ext-sync", "30 2 * * *"],
    ["ext-sync-soon", "*/5 * * * *"],
  ])
  await nightly()
  log.mockClear()
  expect(await soon()).toMatchObject({ ran: 0, sent: [], threw: false })
  expect(log).not.toHaveBeenCalled()
  note("acme", "a second acme note")
  expect(await soon()).toMatchObject({ peers: ["spark-test acme", `spark-test ${ME}`], sent: [] })
  expect(pushed("acme")).toBe(true)
  expect(await soon()).toMatchObject({ ran: 0 })
})

test("after a failure the 5-minute beat waits for a new commit, and the nightly beat tries again", async () => {
  const { nightly, note, soon, visibility } = setUp({ "spark-test": SYNCED })
  await nightly()
  visibility[slugOf("acme")] = "PUBLIC"
  note("acme", "a note that stays")
  expect((await soon()).sent).toHaveLength(1)
  expect(await soon()).toMatchObject({ ran: 0, sent: [] })
  expect((await nightly()).sent).toHaveLength(1)
  expect(await soon()).toMatchObject({ ran: 0, sent: [] })
  note(ME, "a new note")
  expect(await soon()).toMatchObject({ peers: [`spark-test ${ME}`] })
})

test("a commit the pull rebased before a refused push is not a new commit", async () => {
  const { bareOf, kept, nightly, note, soon } = setUp({ "spark-test": SYNCED })
  await nightly()
  const other = `${bareOf("acme")}-other`
  Bun.spawnSync(["git", "clone", "-q", bareOf("acme"), other])
  await Bun.write(join(other, "docs/other.md"), "from the other machine\n")
  extGit(other, ["add", "-A"])
  const who = ["-c", "user.name=x", "-c", "user.email=x@example.test"]
  extGit(other, [...who, "commit", "-qm", "other"])
  extGit(other, ["push", "-q", "origin", "HEAD:main"])
  writeFileSync(join(bareOf("acme"), "hooks/pre-receive"), "#!/bin/sh\nexit 1\n", { mode: 0o755 })
  note("acme", "a second acme note")
  expect((await soon()).sent).toEqual([expect.stringMatching(/acme: git push failed[^]*\n/)])
  // git's answer has several lines, and the kept result one
  expect(kept().filter((line) => !line.startsWith("2026-11-18T02:30:00.000Z "))).toEqual([])
  expect(await soon()).toMatchObject({ ran: 0, sent: [] })
})

test("a peer that failed is tried again by the nightly beat, not by the 5-minute one", async () => {
  const { nightly, soon } = setUp({ "spark-test": () => ({ code: 255, out: "timed out\n" }) })
  expect((await nightly()).sent).toHaveLength(1)
  expect(await soon()).toMatchObject({ ran: 0, sent: [] })
  expect((await nightly()).sent).toHaveLength(1)
})

test("a nightly beat due while the 5-minute one syncs waits for its end", async () => {
  const { all, ctx, nightly, note } = setUp({ "spark-test": SYNCED })
  await nightly()
  note("acme", "a second acme note")
  let [open, most, reached] = [0, 0, 0]
  const { run } = ctx
  ctx.run = async (argv, ...rest) => {
    if (argv[0] !== "ssh") return run(argv, ...rest)
    reached++
    most = Math.max(most, ++open)
    await Bun.sleep(5)
    open--
    return run(argv, ...rest)
  }
  await Promise.all(all.toReversed().map((b) => b.run(ctx)))
  expect({ most, reached }).toEqual({ most: 1, reached: 4 })
})

test("a changed secret store gives a new locked copy that the same 5-minute beat sends, and one that cannot be made is one line to ops with no name in it", async () => {
  const { data, nightly, soon } = setUp({})
  const account = userInfo().username
  const put = (service: string, value: string | Uint8Array) =>
    typeof value === "string"
      ? saveItem(itemFile(storeDir(data), { account, service }), value)
      : Bun.write(itemFile(storeDir(data), { account, service }), value)
  put("playground-made-up", "made-up-value")
  await nightly()
  expect(readCopy(data)).toBeNull()
  const recipient = await identityToRecipient(await generateIdentity())
  saveCopy(data, await lockStore(data, recipient), {
    provedAt: "2026-12-31T00:00:00.000Z",
    recipient,
    repo: copyRepo(data),
  })
  expect(await soon()).toMatchObject({ sent: [], threw: false })
  expect(copySent(data, copyState(data)!.copy)).toBe(true)
  const first = readCopy(data)
  expect(await soon()).toMatchObject({ ran: 0 })
  // the beat tells commits apart by their second and message, and every copy's message is the same
  await Bun.sleep(1010 - (Date.now() % 1000))
  put("playground-made-up-two", "made-up-value-two")
  expect(await soon()).toMatchObject({ sent: [], threw: false })
  expect(readCopy(data)).not.toBe(first)
  expect(copySent(data, copyState(data)!.copy)).toBe(true)
  await put("playground-made-up-raw", new Uint8Array([0xff, 0xfe]))
  const { sent } = await soon()
  expect(sent).toEqual([expect.stringContaining("locked copy")])
  expect(sent[0]).not.toContain("made-up-raw")
  expect((await soon()).sent).toEqual([])
})

test("a second key whose commit fails, then whose push fails, never reads as in the repo until it is there", async () => {
  const { bareOf, data, nightly, pushed } = setUp({})
  const user = userInfo().username
  const store = storeDir(data)
  saveItem(itemFile(store, { account: user, service: "playground-made-up" }), "made-up-value")
  const keep = async () => {
    const recipient = await identityToRecipient(await generateIdentity())
    const kept = { provedAt: "2026-12-31T00:00:00.000Z", recipient, repo: copyRepo(data) }
    return { recipient, save: async () => saveCopy(data, await lockStore(data, recipient), kept) }
  }
  const section = async () => (await copyView(data, { store, user }, "linux")).copy
  const [first, second] = [await keep(), await keep()]
  await first.save()
  expect((await nightly()).threw).toBe(false)
  expect(await section()).toMatchObject({ recipient: first.recipient, sent: true })
  const lock = join(scopeDir(data, ME), ".git", "index.lock")
  writeFileSync(lock, "")
  await second.save()
  expect(await section()).toMatchObject({ recipient: second.recipient, sent: false })
  rmSync(lock)
  // the fetch works and the push is refused
  const size = ["config", "receive.maxInputSize"]
  extGit(bareOf(ME), [...size, "1"])
  expect((await nightly()).threw).toBe(true)
  expect(pushed(ME)).toBe(false)
  expect(extGit(scopeDir(data, ME), ["status", "--porcelain"]).out).toBe("")
  expect(await section()).toMatchObject({ recipient: second.recipient, sent: false })
  extGit(bareOf(ME), [...size, "0"])
  expect((await nightly()).threw).toBe(false)
  expect(pushed(ME)).toBe(true)
  expect(await section()).toMatchObject({ recipient: second.recipient, sent: true })
})

test("a copy that waits for a settings file is a line of the run and no failure of it, with one line to ops, it goes at the next beat once the file reads, and once there it holds nothing back", async () => {
  const { ctx, data, kept, nightly, note, pushed, soon } = setUp({})
  await nightly()
  const account = userInfo().username
  saveItem(itemFile(storeDir(data), { account, service: "playground-made-up" }), "made-up-value")
  const recipient = await identityToRecipient(await generateIdentity())
  saveCopy(data, await lockStore(data, recipient), {
    provedAt: "2026-12-31T00:00:00.000Z",
    recipient,
    repo: copyRepo(data),
  })
  const file = join(scopeDir(data, "acme"), "settings.json")
  note("acme", "an acme note while the copy waits")
  writeFileSync(file, "{ not json")
  const bad = `acme's settings.json does not read, so no setting changes until it is mended: ${file}`
  const { sent, threw } = await nightly()
  // it holds back the login's scope alone
  expect(pushed("acme")).toBe(true)
  // ops hears of the file once, and the run's own lines say that the copy waits
  expect(sent).toEqual([`ops: tell the dispatcher; nobody else edits it: ${bad}`])
  const lines = kept().map((line) => line.slice(line.indexOf(" ") + 1))
  expect(lines).toContain(`the locked copy waits, and no new one was made: ${bad}`)
  expect(lines).toContain(`${ME}: nothing pushed: the locked copy waits: ${bad}`)
  expect({ copy: copySent(data, copyState(data)!.copy), threw }).toEqual({
    copy: false,
    threw: false,
  })
  // a file that keeps failing to read gives no new copy and no new line at the next beats
  const before = { copy: readCopy(data), lines: kept() }
  for (let beat = 0; beat < 2; beat++) expect(await soon()).toMatchObject({ ran: 0, sent: [] })
  expect({ copy: readCopy(data), lines: kept() }).toEqual(before)
  // a sync asked for by name never reads as done while nothing was pushed
  await expect(syncExtensions({ data, only: ME, run: ctx.run })).rejects.toThrow(
    `${ME}: nothing pushed: the locked copy waits: ${bad}`,
  )
  rmSync(file)
  expect(await soon()).toMatchObject({
    sent: ["ops: every settings file and list reads again"],
    threw: false,
  })
  expect(copySent(data, copyState(data)!.copy)).toBe(true)
  note(ME, "a note after the copy went")
  writeFileSync(file, "{ not json")
  await nightly()
  expect(pushed(ME)).toBe(true)
})

test("a file that newly stops reading tries no failed push again, and one that reads again does", async () => {
  const { at, nightly, note, soon, visibility } = setUp({})
  await nightly()
  note("acme", "one more acme note")
  visibility[slugOf("acme")] = "PUBLIC"
  expect((await soon()).sent).toContainEqual(expect.stringContaining(REFUSED))
  const settings = at(`${ME}/settings.json`)
  const good = readFileSync(settings, "utf8")
  writeFileSync(settings, "{")
  expect((await soon()).sent).toEqual([expect.stringContaining("does not read")])
  writeFileSync(settings, good)
  expect((await soon()).sent).toContainEqual(expect.stringContaining(REFUSED))
})

test("ops hears once of a file that does not read, with its name, and once more when all read again", async () => {
  const { at, ctx, nightly, soon } = setUp({})
  await soon()
  const settings = at(`${ME}/settings.json`)
  const list = at("acme/lists/playground-terms.json")
  const good = readFileSync(settings, "utf8")
  const told = "ops: tell the dispatcher; nobody else edits it: "
  const bad = `${ME}'s settings.json does not read, so no setting changes until it is mended: ${settings}`
  writeFileSync(settings, "{")
  const { send } = ctx
  // said to find the line again by itself, so a failed one is not kept to go out after the file is mended
  const again: unknown[] = []
  ctx.send = async (...[, , own]) => {
    again.push(own)
    return false
  }
  expect((await soon()).sent).toEqual([])
  expect(again).toEqual([true])
  ctx.send = send
  expect((await soon()).sent).toEqual([`${told}${bad}`])
  expect((await soon()).sent).toEqual([])
  expect((await nightly()).sent.filter((line) => line.includes("does not read"))).toEqual([])
  mkdirSync(dirname(list), { recursive: true })
  writeFileSync(list, "[")
  expect((await soon()).sent).toEqual([
    `${told}acme's lists/playground-terms.json does not read, so the last good list stays in use until it is mended: ${list}; ${bad}`,
  ])
  writeFileSync(settings, good)
  writeFileSync(list, "[]")
  expect((await soon()).sent).toEqual(["ops: every settings file and list reads again"])
  expect((await soon()).sent).toEqual([])
})
