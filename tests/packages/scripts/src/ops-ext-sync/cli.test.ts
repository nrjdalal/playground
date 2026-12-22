import { afterAll, beforeAll, expect, spyOn, test } from "bun:test"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { beats } from "../../../../../packages/scripts/src/ops-ext-sync/cli"
import type { Context } from "../../../../../packages/scripts/src/ops-tick/tick"
import { extGit, writeFiles } from "../../../../../packages/settings/src/folder"
import { scopeDir } from "../../../../../packages/settings/src/rendered"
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
const lineOf = (scope: string) => `${scope} synced with ${ME}/playground-${scope} at 1111111\n`
const SYNCED: Answer = { code: 0, out: lineOf("acme") + lineOf(ME) }

// A data folder with the login's scope and acme's, each with a scratch bare repository that gh answers as private unless visibility says otherwise, and a checkout whose .env names the peers; ssh answers what peers holds for its machine, in place of any real call.
const setUp = (peers: Record<string, Answer>) => {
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
    Bun.spawnSync(["git", "init", "-q", "--bare", "-b", "main", bare(`${ME}/playground-${scope}`)])
  const calls: string[][] = []
  const sent: string[] = []
  const ctx: Context = {
    now: new Date("2026-11-18T02:30:00Z"),
    ops: join(data, "ops"),
    repo: root,
    run: async (argv) => {
      calls.push(argv)
      if (argv[0] === "ssh") return peers[argv.find((word) => word.startsWith("me@"))!.slice(3)]!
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
  // one run of a beat, as what it threw, what it sent, and the peers it reached
  const beat = (name: string) => async () => {
    calls.length = 0
    sent.length = 0
    const error = await all
      .find((b) => b.name === name)!
      .run(ctx)
      .then(
        () => null,
        (thrown: Error) => thrown.message,
      )
    return { error, sent: [...sent], ssh: calls.filter(([program]) => program === "ssh") }
  }
  const pushed = (scope: string) =>
    extGit(bare(`${ME}/playground-${scope}`), ["rev-parse", "main"]).out.trim() ===
    extGit(scopeDir(data, scope), ["rev-parse", "HEAD"]).out.trim()
  return { calls, nightly: beat("ext-sync"), note, pushed, soon: beat("ext-sync-soon"), visibility }
}

const sshTo = (name: string) => [
  ...["ssh", "-i", "/k/made-up", "-o", "IdentitiesOnly=yes", "-o", "BatchMode=yes"],
  ...["-o", "ConnectTimeout=5", `me@${name}`],
  ...["env", 'PATH="$HOME/.bun/bin:$PATH"', "playground", "ext", "sync"],
]

test("after a good push each peer runs its own ext sync once, and a level peer sends nothing", async () => {
  const { nightly, pushed } = setUp({ "spark-test": SYNCED })
  expect(await nightly()).toEqual({ error: null, sent: [], ssh: [sshTo("spark-test")] })
  expect([pushed("acme"), pushed(ME)]).toEqual([true, true])
})
