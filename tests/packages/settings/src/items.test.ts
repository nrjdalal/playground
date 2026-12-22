import { afterAll, describe, expect, test } from "bun:test"
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import {
  extensionsDir,
  mustGit,
  rootLocked,
  scopeDir,
  setRootLock,
  setSetting,
  type Who,
} from "../../../../packages/settings/src"
import {
  type Content,
  exportTo,
  importFrom,
  itemHistory,
  judgeItem,
  listItems,
  putItem,
  type Ref,
  searchItems,
  showItem,
} from "../../../../packages/settings/src/items"

process.env.PLAYGROUND_LOGIN = "made-up-me"
const ME = "made-up-me"

const scratch = mkdtempSync(join(tmpdir(), "items-"))
afterAll(() => rmSync(scratch, { force: true, recursive: true }))

const OWNER: Who = { actor: "cli", author: "owner", inboxRef: null, reason: "seeded" }
const WORKER: Who = { ...OWNER, author: "made-up-worker", reason: "a new version" }
const REVIEWER: Who = { ...OWNER, author: "made-up-reviewer", reason: "judged" }
const ref = { key: "relay", kind: "script" as const, scope: ME }
const files = (version: string) => ({
  attachments: [],
  body: null,
  files: { "cli.ts": `console.log("${version}")` },
  value: null,
})

const revOf = (outcome: ReturnType<typeof putItem>) => {
  if (!outcome.ok) throw new Error(outcome.message)
  return outcome.rev
}
const shown = (rev: string) => {
  const item = showItem(scratch, ref, rev)
  return item && { files: item.content.files, state: item.state }
}

const doc = (body: string) => ({ attachments: [], body, files: null, value: null })

test("search finds a proposed doc by a word in its body and by a word in its key alone, each marked proposed", () => {
  const body = { key: "audit-quokka", kind: "doc" as const, scope: ME }
  const named = { key: "plan-zeppelin-route", kind: "doc" as const, scope: ME }
  revOf(putItem(scratch, body, doc("a wombat sat here"), WORKER, false))
  revOf(putItem(scratch, named, doc("nothing to see"), WORKER, false))
  expect(searchItems(scratch, "wombat")).toEqual([
    {
      key: "audit-quokka",
      kind: "doc",
      line: "proposed/docs/audit-quokka.md:1: a wombat sat here",
      scope: ME,
      state: "proposed",
    },
  ])
  expect(searchItems(scratch, "ZEPPELIN")).toEqual([
    {
      key: "plan-zeppelin-route",
      kind: "doc",
      line: "proposed/docs/plan-zeppelin-route.md",
      scope: ME,
      state: "proposed",
    },
  ])
})

test("search gives an item with an accepted copy and a proposal each copy's own lines, accepted first", () => {
  const both = { key: "audit-narwhal", kind: "doc" as const, scope: ME }
  revOf(putItem(scratch, both, doc("a pangolin walked"), OWNER, true))
  revOf(putItem(scratch, both, doc("a pangolin ran"), WORKER, false))
  expect(searchItems(scratch, "pangolin").map((row) => [row.state, row.line])).toEqual([
    ["accepted", "docs/audit-narwhal.md:1: a pangolin walked"],
    ["proposed", "proposed/docs/audit-narwhal.md:1: a pangolin ran"],
  ])
})

test("search gives an item with the word in its key and its text the text row alone", () => {
  const both = { key: "audit-capybara", kind: "doc" as const, scope: ME }
  revOf(putItem(scratch, both, doc("a capybara swam"), WORKER, false))
  expect(searchItems(scratch, "capybara").map((row) => row.line)).toEqual([
    "proposed/docs/audit-capybara.md:1: a capybara swam",
  ])
})

test("search stops at 50 rows", () => {
  const many = { key: "audit-lemming", kind: "doc" as const, scope: ME }
  revOf(putItem(scratch, many, doc("lemming\n".repeat(60)), WORKER, false))
  expect(searchItems(scratch, "lemming")).toHaveLength(50)
})

test("search --kind keeps a proposal of that kind and drops the rest", () => {
  const word = "marmoset"
  revOf(putItem(scratch, { key: "audit-kind", kind: "doc", scope: ME }, doc(word), WORKER, false))
  const script = { attachments: [], body: null, files: { "cli.ts": `// ${word}` }, value: null }
  revOf(putItem(scratch, { key: "kind-script", kind: "script", scope: ME }, script, WORKER, false))
  expect(searchItems(scratch, word, "script").map((row) => [row.kind, row.state])).toEqual([
    ["script", "proposed"],
  ])
  expect(searchItems(scratch, word, "doc").map((row) => [row.kind, row.state])).toEqual([
    ["doc", "proposed"],
  ])
})

test("show --rev prints the revision's own files and state, a proposal beside an accepted copy included", () => {
  setSetting(scratch, { key: "clock.ownerZone", scope: ME, value: "Europe/Lisbon" }, OWNER)
  const v1 = revOf(putItem(scratch, ref, files("v1"), OWNER, true))
  const v2 = revOf(putItem(scratch, ref, files("v2"), WORKER, false))
  expect(shown(v1)).toEqual({ files: files("v1").files, state: "accepted" })
  expect(shown(v2)).toEqual({ files: files("v2").files, state: "proposed" })

  const scored = revOf(judgeItem(scratch, ref, v2, { kind: "score", score: 3 }, REVIEWER))
  expect(shown(scored)).toEqual({ files: files("v2").files, state: "proposed" })
  const rejected = revOf(judgeItem(scratch, ref, v2, { kind: "reject" }, REVIEWER))
  expect(shown(rejected)).toEqual({ files: files("v2").files, state: "rejected" })

  const v3 = revOf(putItem(scratch, ref, files("v3"), WORKER, false))
  expect(shown(v3)).toEqual({ files: files("v3").files, state: "proposed" })
  const accepted = revOf(judgeItem(scratch, ref, v3, { kind: "accept" }, OWNER))
  expect(shown(accepted)).toEqual({ files: files("v3").files, state: "accepted" })

  expect(shown(v2.slice(0, 12))).toEqual({ files: files("v2").files, state: "proposed" })
  expect(showItem(scratch, { ...ref, key: "other" }, v2)).toBeNull()
})

// PG-1892: show reads the stored bytes whole, so a body's final newline survives --rev and plain alike
test("show keeps a body's final newline by --rev and plain alike", () => {
  const doc = { ...ref, key: "newline", kind: "doc" as const }
  const body = { attachments: [], body: "made-up line\n", files: null, value: null }
  setSetting(scratch, { key: "clock.ownerZone", scope: ME, value: "Europe/Lisbon" }, OWNER)
  const rev = revOf(putItem(scratch, doc, body, OWNER, true))
  expect(showItem(scratch, doc, rev)?.content.body).toBe("made-up line\n")
  expect(showItem(scratch, doc)?.content.body).toBe("made-up line\n")
})

// guards that a revision written for another item reads this item from that tree as it stood, its accepted copy first, never from the other item's trailers
test("show --rev of a revision that wrote another item prints this item as that revision's tree held it", () => {
  const mine = { ...ref, key: "mine" }
  const theirs = { ...ref, key: "theirs" }
  setSetting(scratch, { key: "clock.ownerZone", scope: ME, value: "Europe/Lisbon" }, OWNER)
  revOf(putItem(scratch, mine, files("mine accepted"), OWNER, true))
  revOf(putItem(scratch, mine, files("mine proposed"), WORKER, false))
  const other = revOf(putItem(scratch, theirs, files("theirs proposed"), WORKER, false))
  const item = showItem(scratch, mine, other)
  expect(item && { files: item.content.files, state: item.state }).toEqual({
    files: files("mine accepted").files,
    state: "accepted",
  })
})

// PG-1907: a proposal that has since landed reads accepted under --rev, the same state bare show reads, while a live proposal still reads proposed
test("show --rev reads a proposal that has since landed as accepted, a live proposal still as proposed", () => {
  const gate = { ...ref, key: "gate", kind: "rule" as const }
  const text = (body: string) => ({ attachments: [], body, files: null, value: null })
  setSetting(scratch, { key: "clock.ownerZone", scope: ME, value: "Europe/Lisbon" }, OWNER)
  const proposal = revOf(putItem(scratch, gate, text("Gate one.\n"), WORKER, false))
  expect(showItem(scratch, gate, proposal)?.state).toBe("proposed")
  const accepted = revOf(judgeItem(scratch, gate, proposal, { kind: "score", score: 5 }, REVIEWER))
  expect(showItem(scratch, gate, accepted)?.state).toBe("accepted")
  expect(showItem(scratch, gate, proposal)?.state).toBe("accepted")
  expect(showItem(scratch, gate)?.state).toBe("accepted")
  const newer = revOf(putItem(scratch, gate, text("Gate two.\n"), WORKER, false))
  expect(showItem(scratch, gate, newer)?.state).toBe("proposed")
  expect(showItem(scratch, gate, proposal)?.state).toBe("accepted")
})

// PG-1907: a proposal's state follows the commit that next changed proposed/, so an accept a later accept replaced still reads accepted, and a pending or rejected proposal keeps its state however its text compares
test("show --rev reads a proposal by the commit that next changed its proposed copy", () => {
  const walk = { ...ref, key: "walk", kind: "rule" as const }
  const text = (body: string) => ({ attachments: [], body, files: null, value: null })
  setSetting(scratch, { key: "clock.ownerZone", scope: ME, value: "Europe/Lisbon" }, OWNER)
  const p1 = revOf(putItem(scratch, walk, text("Walk one.\n"), WORKER, false))
  revOf(judgeItem(scratch, walk, p1, { kind: "score", score: 5 }, REVIEWER))
  const p2 = revOf(putItem(scratch, walk, text("Walk two.\n"), WORKER, false))
  revOf(judgeItem(scratch, walk, p2, { kind: "score", score: 5 }, REVIEWER))
  expect(showItem(scratch, walk, p1)?.state).toBe("accepted")
  expect(showItem(scratch, walk, p2)?.state).toBe("accepted")
  const pending = revOf(putItem(scratch, walk, text("Walk two.\n"), WORKER, false))
  expect(showItem(scratch, walk, pending)?.state).toBe("proposed")
  const doomed = { ...ref, key: "doomed", kind: "rule" as const }
  const rejected = revOf(putItem(scratch, doomed, text("Doomed.\n"), WORKER, false))
  revOf(judgeItem(scratch, doomed, rejected, { kind: "reject" }, REVIEWER))
  const landed = revOf(putItem(scratch, doomed, text("Doomed.\n"), WORKER, false))
  revOf(judgeItem(scratch, doomed, landed, { kind: "score", score: 5 }, REVIEWER))
  expect(showItem(scratch, doomed, rejected)?.state).toBe("proposed")
})

// PG-1377: put chmods each executable name, so a name the item does not hold, such as ../x, is refused before it reaches chmodSync
test("put refuses an executable name the item does not hold", () => {
  const refusal = {
    message: "executable names a file the item does not hold",
    ok: false,
    status: 400,
  } as const
  expect(
    putItem(
      scratch,
      { ...ref, key: "escape" },
      { ...files("v1"), executable: ["../x"] },
      OWNER,
      true,
    ),
  ).toEqual(refusal)
  expect(
    putItem(
      scratch,
      { ...ref, key: "one" },
      { attachments: [], body: "#!/bin/sh\n", executable: ["run.sh"], files: null, value: null },
      OWNER,
      true,
    ),
  ).toEqual(refusal)
})

// PG-1924: an import carries a source script's executable bit, and never strips a stored script's own
test("import stores a source folder's 755 script as 100755 and keeps the stored bit on a re-import", () => {
  const from = join(scratch, "import-src", "made-up-new")
  mkdirSync(join(from, "scripts"), { recursive: true })
  const source = join(from, "scripts", "run.sh")
  writeFileSync(source, "#!/bin/sh\necho made-up\n")
  writeFileSync(join(from, "readme.md"), "made-up note\n")
  chmodSync(source, 0o755)
  expect(importFrom(scratch, join(scratch, "import-src"), false, OWNER).ok).toBe(true)
  const dir = scopeDir(scratch, "made-up-new")
  const at = join(dir, "scripts", "run.sh")
  expect(mustGit(dir, ["ls-files", "-s", "scripts/run.sh"])).toContain("100755")
  expect(statSync(at).mode & 0o777).toBe(0o755)
  expect(mustGit(dir, ["ls-files", "-s", "readme.md"])).toContain("100644")
  chmodSync(source, 0o644)
  expect(importFrom(scratch, join(scratch, "import-src"), false, OWNER).ok).toBe(true)
  expect(mustGit(dir, ["ls-files", "-s", "scripts/run.sh"])).toContain("100755")
  expect(statSync(at).mode & 0o777).toBe(0o755)
})

// The root's file lock: an import's fetch runs under withLock, which lifts that scope's folder of a locked root for it, so an export that carries the scope's history on still fast-forwards.
test.skipIf(!Bun.which("chflags"))(
  "an import into a locked root fast-forwards a scope and leaves the root locked",
  () => {
    const data = join(scratch, "locked-import")
    revOf(putItem(data, ref, files("v1"), OWNER, true))
    const out = join(scratch, "locked-export")
    exportTo(data, out)
    writeFileSync(join(out, ME, "later.md"), "made-up later note\n")
    mustGit(join(out, ME), ["add", "-A"])
    mustGit(join(out, ME), [
      "-c",
      "user.name=t",
      "-c",
      "user.email=t@t",
      "commit",
      "-q",
      "-m",
      "later",
    ])
    setRootLock(data, true)
    try {
      const done = importFrom(data, out, false, OWNER)
      expect(done.ok && done.lines[0]).toBe(`~ ${ME}: fast-forward`)
      expect(mustGit(scopeDir(data, ME), ["rev-parse", "HEAD"])).toBe(
        mustGit(join(out, ME), ["rev-parse", "HEAD"]),
      )
      expect(rootLocked(extensionsDir(data))).toBe(true)
    } finally {
      setRootLock(data, false)
    }
  },
)

// What a guard or an ops job runs on is the owner's to accept, so a session's 5 on it is a recorded score alone.
describe("a 5 on an item the owner accepts", () => {
  const data = join(scratch, "owner-accepts")
  const five = (item: Ref, content: Content) => {
    const rev = revOf(putItem(data, item, content, WORKER, false))
    return { rev, scored: judgeItem(data, item, rev, { kind: "score", score: 5 }, REVIEWER) }
  }
  const stands = (item: Ref) =>
    listItems(data, item).find((row) => row.key === item.key && row.kind === item.kind)
  const skill = (text: string): Content => ({
    attachments: [],
    body: null,
    files: { "SKILL.md": text },
    value: null,
  })

  test("a script stays proposed with its score kept, and the owner's accept of that revision lands", () => {
    const item = { key: "job", kind: "script" as const, scope: ME }
    const { rev, scored } = five(item, files("v1"))
    expect(scored).toMatchObject({ ok: true, state: "proposed" })
    expect(stands(item)).toMatchObject({ accepted: false, proposed: true })
    expect(Object.fromEntries(itemHistory(data, item)[0]!.trailers)).toMatchObject({
      Reviewer: REVIEWER.author,
      Score: "5",
      State: "proposed",
    })
    expect(judgeItem(data, item, rev, { kind: "accept" }, OWNER)).toMatchObject({
      ok: true,
      state: "accepted",
    })
    expect(stands(item)).toMatchObject({ accepted: true, proposed: false })
  })

  test.each<[string, Ref["kind"], Content]>([
    ["doc that names a guard", "doc", doc("no-stash refuses a stash")],
    ["learning", "learning", doc("a learning")],
    ["template", "template", doc("a template")],
    ["plain rule", "rule", doc("The guards and rules of plain words: keep it short.")],
    ["plain skill", "skill", skill("---\nname: plain\ndescription: a plain skill\n---\n")],
  ])("a %s is accepted by it", (key, kind, content) => {
    const item = { key: key.replaceAll(" ", "-"), kind, scope: ME }
    expect(five(item, content).scored).toMatchObject({ ok: true, state: "accepted" })
    expect(stands(item)).toMatchObject({ accepted: true, proposed: false })
  })

  test.each<[string, Ref["kind"], Content]>([
    ["rule that names a guard", "rule", doc("Call `no-stash` off for a merge.")],
    ["rule that names a guard's setting", "rule", doc("Set live.branch before a roll.")],
    ["rule that names the guards hook's file", "rule", doc("Edit scripts/hooks/guards.ts.")],
    ["rule that names the rules hook's file", "rule", doc("Edit scripts/hooks/rules.ts.")],
    ["rule that names the guards hook in backticks", "rule", doc("The `guards` hook runs it.")],
    ["rule that names the rules hook in backticks", "rule", doc("The `rules` hook shows it.")],
    ["rule on a bot's reads", "rule", doc("Add the log route to BOT_GETS for a new bot.")],
    ["rule on the relay's reads", "rule", doc("Add the page's route to RELAY_GETS.")],
    [
      "rule on a log bot",
      "rule",
      doc("Let it read the log: `playground yard\n  bot add x --log`."),
    ],
    ["skill that names a guard", "skill", skill("Writing-First runs before a brief.")],
    [
      "skill whose second file names a guard",
      "skill",
      { ...skill("plain"), files: { "SKILL.md": "plain", "refs/a.md": "see no-raw-delete" } },
    ],
  ])("a %s stays proposed", (key, kind, content) => {
    const item = { key: key.replace(/\W+/g, "-"), kind, scope: ME }
    expect(five(item, content).scored).toMatchObject({ ok: true, state: "proposed" })
    expect(stands(item)).toMatchObject({ accepted: false, proposed: true })
  })

  test.each<[string, Partial<Content>, Partial<Content>]>([
    ["with a new script", {}, { files: { "SKILL.md": "a", "run.sh": "echo a" } }],
    [
      "with a changed script",
      { files: { "SKILL.md": "a", "run.ts": "1" } },
      { files: { "SKILL.md": "a", "run.ts": "2" } },
    ],
    [
      "that drops a script",
      { files: { "SKILL.md": "a", "run.py": "1" } },
      { files: { "SKILL.md": "a" } },
    ],
    [
      "whose text file turns executable",
      { files: { "SKILL.md": "a", "b.md": "1" } },
      { executable: ["b.md"], files: { "SKILL.md": "a", "b.md": "1" } },
    ],
    [
      "with a changed data file",
      { files: { "SKILL.md": "a", "b.json": "1" } },
      { files: { "SKILL.md": "a", "b.json": "2" } },
    ],
    ["with a new file of no ending", {}, { files: { "SKILL.md": "a", run: "#!/bin/sh\n" } }],
  ])("a skill %s stays proposed", (name, before, after) => {
    const item = { key: `code-${name.replace(/\W+/g, "-")}`, kind: "skill" as const, scope: ME }
    revOf(putItem(data, item, { ...skill("a"), ...before }, OWNER, true))
    expect(five(item, { ...skill("a"), ...after }).scored).toMatchObject({ state: "proposed" })
  })

  test("a skill whose script a job runs keeps its accepted copy on a 5, until the owner accepts", () => {
    const item = { key: "code-of-a-job", kind: "skill" as const, scope: ME }
    const copy = (run: string) => ({
      ...skill("a"),
      files: { "SKILL.md": "a", "scripts/run.ts": run },
    })
    revOf(putItem(data, item, copy("one"), OWNER, true))
    const { rev, scored } = five(item, copy("two"))
    expect(scored).toMatchObject({ state: "proposed" })
    expect(showItem(data, item)).toMatchObject({ content: { files: copy("one").files } })
    expect(judgeItem(data, item, rev, { kind: "accept" }, OWNER)).toMatchObject({
      state: "accepted",
    })
    expect(showItem(data, item)).toMatchObject({ content: { files: copy("two").files } })
  })

  test("a new skill that brings code stays proposed, and one of text alone is accepted", () => {
    const item = (key: string) => ({ key, kind: "skill" as const, scope: ME })
    const files = { "SKILL.md": "a", "run.sh": "echo a" }
    expect(five(item("code-new"), { ...skill("a"), files }).scored).toMatchObject({
      state: "proposed",
    })
    expect(five(item("text-new"), skill("a")).scored).toMatchObject({ state: "accepted" })
  })

  // A proposal as a merge brings it, by git, whose bytes and links no put writes.
  const merged = (item: Ref, at: string, write: (dir: string) => void) => {
    const dir = scopeDir(data, ME)
    mkdirSync(join(dir, at), { recursive: true })
    write(join(dir, at))
    mustGit(dir, ["add", "-A"])
    const as = ["-c", "user.name=made-up-merger", "-c", "user.email=merger@example.com"]
    mustGit(dir, [...as, "commit", "-qm", `made up ${item.key}`])
    return mustGit(dir, ["rev-parse", "HEAD"])
  }
  const scoredAsMerged = (item: Ref, write: (dir: string) => void) => {
    const rev = merged(item, `proposed/skills/${item.key}`, (dir) => {
      writeFileSync(join(dir, "SKILL.md"), "a")
      write(dir)
    })
    return judgeItem(data, item, rev, { kind: "score", score: 5 }, REVIEWER)
  }

  test.each([
    ["tool", 0o755],
    ["table.json", 0o644],
  ])(
    "a skill whose %s changes in bytes that read as the same text stays proposed",
    (name, mode) => {
      const item = { key: `code-bytes-${mode}`, kind: "skill" as const, scope: ME }
      const write = (byte: number) => (dir: string) => {
        writeFileSync(join(dir, name), new Uint8Array([0x7f, byte, 0x00, 0xc3]))
        chmodSync(join(dir, name), mode)
      }
      revOf(putItem(data, item, skill("a"), OWNER, true))
      merged(item, `skills/${item.key}`, write(0x90))
      expect(scoredAsMerged(item, write(0xe8))).toMatchObject({ ok: true, state: "proposed" })
    },
  )

  test("a skill with a new link stays proposed, whatever the link's name", () => {
    const item = { key: "code-link", kind: "skill" as const, scope: ME }
    revOf(putItem(data, item, skill("a"), OWNER, true))
    writeFileSync(join(scratch, "linked.txt"), "plain")
    const link = (dir: string) => symlinkSync(join(scratch, "linked.txt"), join(dir, "notes.md"))
    expect(scoredAsMerged(item, link)).toMatchObject({ ok: true, state: "proposed" })
  })

  test("a rule that can run, or is a link, stays proposed, and a plain one merged in is accepted by it", () => {
    writeFileSync(join(scratch, "linked.txt"), "Keep it short.")
    const scored = (key: string, write: (file: string) => void) => {
      const item = { key, kind: "rule" as const, scope: ME }
      const rev = merged(item, "proposed/rules", (dir) => write(join(dir, `${key}.md`)))
      return judgeItem(data, item, rev, { kind: "score", score: 5 }, REVIEWER)
    }
    const plain = (file: string) => writeFileSync(file, "Keep it short.")
    const runs = (file: string) => {
      plain(file)
      chmodSync(file, 0o755)
    }
    const link = (file: string) => symlinkSync(join(scratch, "linked.txt"), file)
    expect(scored("rule-runs", runs)).toMatchObject({ ok: true, state: "proposed" })
    expect(scored("rule-link", link)).toMatchObject({ ok: true, state: "proposed" })
    expect(scored("rule-plain", plain)).toMatchObject({ ok: true, state: "accepted" })
  })

  test("a skill merged in with its text alone changed is accepted by it", () => {
    const item = { key: "text-merged", kind: "skill" as const, scope: ME }
    revOf(putItem(data, item, skill("b"), OWNER, true))
    expect(scoredAsMerged(item, () => {})).toMatchObject({ ok: true, state: "accepted" })
  })

  test("a skill whose text alone changes is accepted by it, its script in place", () => {
    const item = { key: "code-text-alone", kind: "skill" as const, scope: ME }
    const copy = (text: string) => ({
      ...skill(text),
      files: { "SKILL.md": text, "run.sh": "#!/bin/sh\n" },
    })
    revOf(putItem(data, item, copy("a"), OWNER, true))
    expect(five(item, copy("b")).scored).toMatchObject({ state: "accepted" })
    expect(showItem(data, item)).toMatchObject({ content: { files: copy("b").files } })
  })

  test("a rule whose key names a guard stays proposed", () => {
    const item = { key: "no-stash", kind: "rule" as const, scope: ME }
    expect(five(item, doc("Set work aside with a commit.")).scored).toMatchObject({
      state: "proposed",
    })
  })

  test("a rule that drops the guard its accepted copy names stays proposed", () => {
    const item = { key: "drops-it", kind: "rule" as const, scope: ME }
    revOf(putItem(data, item, doc("no-stash refuses a stash."), OWNER, true))
    expect(five(item, doc("Stash as you like.")).scored).toMatchObject({ state: "proposed" })
    expect(showItem(data, item)).toMatchObject({ content: { body: "no-stash refuses a stash." } })
  })
})
