import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { check, fullCheck, unrefusable } from "../../../scripts/hooks/no-playground-leak"
import { OLD } from "../../session-names"
import { type Paths, REFUSED_FORMS } from "./fixtures/refused-forms"
import { OWN_NAMES, programWord, REWRITE_NAMES, spell, spellOwn } from "./refused-spellings"
import { storeWith } from "./render-set"

// no-playground-leak's pre-gate against its full check, every row fed to both as check() input alone, so this file imports the refused-forms fixture and starts no process
const root = join(import.meta.dir, "..", "..", "..")
let scratch = ""
let config = ""
let lists = ""

beforeAll(async () => {
  scratch = await mkdtemp(join(tmpdir(), "no-playground-leak-pregate-"))
  config = join(scratch, "config")
  lists = join(scratch, "lists")
  await Bun.write(
    join(config, "playground", "roster.json"),
    JSON.stringify({ agents: [{ name: "falcon-scout", role: "worker" }] }),
  )
  const terms = await Bun.file(
    join(root, "extensions", "core", "lists", "playground-terms.json"),
  ).json()
  const files = {
    "playground-terms.json": JSON.stringify({
      ...terms,
      aliases: [...terms.aliases, OLD.builder, OLD.ops, OLD.planner],
      everyday: [...terms.everyday, "acme", "acme-blue"],
      names: [...terms.names, OLD.dispatcher],
    }),
    "slack-cleared.json": JSON.stringify({ C0EXAMPLE01: { name: "#playground" } }),
  }
  for (const [file, text] of Object.entries(files)) await Bun.write(join(lists, file), text)
  // ext.links links an extension to Acme's GitHub org, so a write to its repositories is guarded
  storeWith(join(config, "playground"), files, { "ext.links": { "made-up-org": ["acme-blue"] } })
})

afterAll(async () => {
  await rm(scratch, { force: true, recursive: true })
})

const environment = () => ({
  CLAUDE_CONFIG_DIR: config,
  PLAYGROUND_DATA_DIR: join(config, "playground"),
})
const input = (command: string) =>
  JSON.stringify({
    cwd: scratch,
    hook_event_name: "PreToolUse",
    tool_input: { command },
    tool_name: "Bash",
  })
// each row is data, so every path it names is a folder that is never made
const PATHS = new Proxy({}, { get: (_, key) => join(tmpdir(), "never-made", String(key)) }) as Paths
const rows = (leak: boolean) =>
  REFUSED_FORMS.filter((g) => g.guards.includes("no-playground-leak") === leak)
    .flatMap((g) => g.rows(PATHS).map(([, call]) => call))
    .filter((call): call is string => typeof call === "string")
const spellings = (call: string) => [
  call,
  ...(programWord(call) ? REWRITE_NAMES.map((s) => spell(call, s)) : []),
  ...OWN_NAMES.flatMap((s) => spellOwn(call, s) ?? []),
]
// the gated calls among those given, and those of them the full check refuses, which must be none
const differential = async (calls: string[]) => {
  const gated = calls.filter((call) => unrefusable(input(call)))
  const refused: string[] = []
  for (const call of gated)
    if (await fullCheck(input(call), environment(), undefined, lists)) refused.push(call)
  console.log(
    `pre-gate differential: ${calls.length} calls, ${gated.length} gated, ${refused.length} of those refused by the full check`,
  )
  return { gated, refused }
}

describe("the pre-gate passes no call the full check refuses (PG-3260)", () => {
  test("of every no-playground-leak refused form, plain and in each spelling, the full check refuses none the pre-gate passes", async () => {
    const calls = [...new Set(rows(true).flatMap(spellings))]
    expect(calls.length).toBeGreaterThan(36)
    expect((await differential(calls)).refused).toEqual([])
  })

  test("of every other guard's refused forms, the full check refuses none the pre-gate passes", async () => {
    const { gated, refused } = await differential([...new Set(rows(false))])
    expect(gated.length).toBeGreaterThan(0)
    expect(refused).toEqual([])
  }, 300_000)

  // writes whose program word is built at run time, so no word the pre-gate reads stands in their text
  const gh = String.raw`$(printf '\147\150')`
  const write = `issue comment 1 -R acme-blue/app --body "from ${OLD.dispatcher}"`
  // the script file the call names holds a write of its own, built at run time too; it is data the checks never read, and no row runs it
  beforeAll(async () => {
    await Bun.write(join(scratch, "post.sh"), `${gh} ${write}\n`)
  })

  test("the script file holds its write", async () => {
    expect(await Bun.file(join(scratch, "post.sh")).text()).toContain(write)
  })

  test.each([
    ["a program from a variable", `p=${gh}; $p ${write}`],
    ["a program joined from variables", `p=g; q=h; "$p$q" ${write}`],
    ["a program from $(…)", `${gh} ${write}`],
    ["a write inside a script file the call runs", "bash ./post.sh"],
    ["an alias set in the call, a control the gate passes on", `alias p="${gh}"; p ${write}`],
    ["an alias set before the call", `p ${write}`],
    ["eval of a joined string", `a=g; b=h; eval "$a$b ${write}"`],
    ["eval of a quoted join, a control the gate passes on", `eval "g""h ${write}"`],
    ["eval of a decoded word", `eval "$(echo Z2g= | base64 -d) ${write}"`],
  ])("%s gets the full check's verdict", async (_, call) => {
    expect(await check(input(call), environment(), undefined, lists)).toEqual(
      await fullCheck(input(call), environment(), undefined, lists),
    )
    expect((await differential([call])).refused).toEqual([])
  })
})
