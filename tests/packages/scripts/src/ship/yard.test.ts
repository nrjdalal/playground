import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import {
  BOT_ROUTE,
  decisionArg,
  decisionSource,
  namesDecision,
  type Launch,
  launchAbove,
  opsLaunch,
  type Project,
  prSource,
  schemaChanges,
  type SchemaSource,
  shipYard,
  subjectPr,
  type YardArgs,
  type YardIo,
} from "../../../../../packages/scripts/src/ship/yard"
import type { Proc } from "../../../../../scripts/hooks/session-state"

const HOSTS = { api: "https://api.yard.example.com", web: "https://yard.example.com" }

type Fake = {
  bodies?: Record<number, string>
  changed?: string[]
  deploys?: Partial<Record<Project, boolean>>
  files?: Record<string, string[] | null>
  inRange?: (sha: string) => boolean
  launch?: Launch
  record?: string
  schemaCleared?: (value: string) => Promise<SchemaSource | null>
  statuses?: Record<string, number>
  touching?: Record<string, string[]>
}

// Every vercel call, network read and git read stubbed: the io logs each call in order, and answers as the case sets it.
const fake = (set: Fake = {}) => {
  const calls: string[] = []
  const lines: string[] = []
  let record = set.record
  const io: YardIo = {
    changed: async (from, to) => {
      calls.push(`changed ${from}..${to}`)
      return set.changed ?? ["api/hono/src/index.ts"]
    },
    deploy: async (project, dir) => {
      calls.push(`deploy ${project} ${dir}`)
      return set.deploys?.[project] ?? true
    },
    drop: async (dir) => {
      calls.push(`drop ${dir}`)
    },
    err: (line) => lines.push(line),
    fetch: async (tags) => {
      calls.push(`fetch ${tags.join(" ")}`)
    },
    files: async (sha) => set.files?.[sha] ?? null,
    inRange: async (sha) => set.inRange?.(sha) ?? true,
    launch: async () =>
      set.launch ?? { found: "the Ops lead's claude process", kind: "ops", role: "lead" },
    out: (line) => lines.push(line),
    prBody: async (pr) => set.bodies?.[pr] ?? null,
    readRecord: async () => record,
    schemaCleared: async (value) => set.schemaCleared?.(value) ?? Promise.resolve(null),
    status: async (url) => {
      calls.push(`status ${url}`)
      return (
        set.statuses?.[url] ??
        (url.endsWith("/api/health") ? 200 : url.endsWith(BOT_ROUTE) ? 401 : 0)
      )
    },
    touching: async (file) => set.touching?.[file] ?? [],
    worktree: async (tag) => {
      calls.push(`worktree ${tag}`)
      return `/wt/${tag}`
    },
    writeRecord: async (tag) => {
      calls.push(`record ${tag}`)
      record = tag
    },
  }
  return { calls, io, lines, out: () => lines.join("\n") }
}

const run = (args: Partial<YardArgs>, set: Fake = { record: "v0.0.110" }) => {
  const f = fake(set)
  return shipYard({ tag: "v0.0.111", ...args }, HOSTS, f.io).then((code) => ({ ...f, code }))
}

describe("ship:yard's order", () => {
  test("it fetches both tags, deploys the API, checks it, deploys the web, checks it, records the tag, then removes the worktree", async () => {
    const { calls, code } = await run({})
    expect(code).toBe(0)
    expect(calls).toEqual([
      "fetch v0.0.110 v0.0.111",
      "changed v0.0.110..v0.0.111",
      "worktree v0.0.111",
      "deploy api /wt/v0.0.111",
      `status ${HOSTS.api}/api/health`,
      `status ${HOSTS.api}${BOT_ROUTE}`,
      "deploy web /wt/v0.0.111",
      `status ${HOSTS.web}/api/health`,
      `status ${HOSTS.web}${BOT_ROUTE}`,
      "record v0.0.111",
      "drop /wt/v0.0.111",
    ])
  })

  test("a failed API deploy stops the step before the web deploy, and records nothing", async () => {
    const { calls, code, out } = await run({}, { deploys: { api: false }, record: "v0.0.110" })
    expect(code).not.toBe(0)
    expect(calls.some((c) => c.startsWith("deploy web"))).toBe(false)
    expect(calls.some((c) => c.startsWith("record"))).toBe(false)
    expect(out()).toContain("the api deploy failed")
    expect(calls.at(-1)).toBe("drop /wt/v0.0.111")
  })

  test("a failed web deploy stops the step and records nothing", async () => {
    const { calls, code } = await run({}, { deploys: { web: false }, record: "v0.0.110" })
    expect(code).not.toBe(0)
    expect(calls.some((c) => c.startsWith("record"))).toBe(false)
    expect(calls.at(-1)).toBe("drop /wt/v0.0.111")
  })
})

describe("ship:yard's live-host checks", () => {
  test("the API's health answering other than 200 stops before the web deploy, naming the URL and status", async () => {
    const url = `${HOSTS.api}/api/health`
    const { calls, code, out } = await run({}, { record: "v0.0.110", statuses: { [url]: 503 } })
    expect(code).not.toBe(0)
    expect(out()).toContain(`${url} answered 503, not 200`)
    expect(calls.some((c) => c.startsWith("deploy web"))).toBe(false)
  })

  test("the bot route answering without a token stops the step, naming the URL and status", async () => {
    const url = `${HOSTS.web}${BOT_ROUTE}`
    const { calls, code, out } = await run({}, { record: "v0.0.110", statuses: { [url]: 200 } })
    expect(code).not.toBe(0)
    expect(out()).toContain(`${url} answered 200, not 401`)
    expect(calls.some((c) => c.startsWith("record"))).toBe(false)
  })

  test("the bot route is one Yard's router serves", async () => {
    const router = await Bun.file(
      `${import.meta.dir}/../../../../../api/hono/src/routers/yard.ts`,
    ).text()
    expect(BOT_ROUTE.startsWith("/api/v1/yard/")).toBe(true)
    expect(router).toContain(`"${BOT_ROUTE.slice("/api/v1/yard".length)}"`)
  })
})

describe("ship:yard's schema stop", () => {
  const SCHEMA = ["packages/db/src/schema/yard.ts", "packages/db/drizzle/0017_yard_more.sql"]

  test("a tag that changes the schema or a migration stops before any deploy, naming each file", async () => {
    const { calls, code, out } = await run(
      {},
      { changed: ["api/hono/src/index.ts", ...SCHEMA], record: "v0.0.110" },
    )
    expect(code).not.toBe(0)
    for (const file of SCHEMA) expect(out()).toContain(file)
    expect(out()).toContain("--schema-cleared")
    expect(calls.some((c) => c.startsWith("deploy"))).toBe(false)
  })

  test("--schema-cleared #iN, the owner's approved decision, clears the schema", async () => {
    const { calls, code } = await run(
      { schemaCleared: ["#i123"] },
      {
        changed: SCHEMA,
        record: "v0.0.110",
        schemaCleared: async (value) =>
          value === "#i123"
            ? { approved: true, kind: "decision", schema: true }
            : Promise.resolve(null),
        bodies: { 41: "the owner's go: #i123" },
        touching: { "packages/db/drizzle/0017_yard_more.sql": ["feat: yard more (#41)"] },
      },
    )
    expect(code).toBe(0)
    expect(calls).toContain("record v0.0.111")
  })

  test("--schema-cleared #iN, an open or denied decision, refuses", async () => {
    const { calls, code, out } = await run(
      { schemaCleared: ["#i123"] },
      {
        changed: SCHEMA,
        record: "v0.0.110",
        schemaCleared: async (value) =>
          value === "#i123"
            ? { approved: false, kind: "decision", schema: true }
            : Promise.resolve(null),
      },
    )
    expect(code).not.toBe(0)
    expect(out()).toContain("#i123 is not an approved Inbox decision")
    expect(calls.some((c) => c.startsWith("deploy"))).toBe(false)
  })

  test("--schema-cleared a merged PR with a shape review and a dump path clears the schema", async () => {
    const { calls, code } = await run(
      { schemaCleared: ["PR#456"] },
      {
        changed: SCHEMA,
        record: "v0.0.110",
        schemaCleared: async (value) =>
          value === "PR#456"
            ? {
                dumpPath: "db.dump",
                kind: "pr",
                merged: true,
                mergeSha: "aaa111",
                shapeReview: true,
              }
            : Promise.resolve(null),
        files: { aaa111: SCHEMA },
      },
    )
    expect(code).toBe(0)
    expect(calls).toContain("record v0.0.111")
  })

  test("--schema-cleared a PR missing the merge, the review, or the dump refuses", async () => {
    for (const source of [
      { dumpPath: "db.dump", kind: "pr", merged: false, shapeReview: true },
      { dumpPath: "db.dump", kind: "pr", merged: true, shapeReview: false },
      { dumpPath: undefined, kind: "pr", merged: true, shapeReview: true },
    ] as SchemaSource[]) {
      const { calls, code, out } = await run(
        { schemaCleared: ["PR#456"] },
        {
          changed: SCHEMA,
          record: "v0.0.110",
          schemaCleared: () => Promise.resolve(source),
        },
      )
      expect(code).not.toBe(0)
      expect(out()).toContain("PR#456 does not clear the schema")
      expect(calls.some((c) => c.startsWith("deploy"))).toBe(false)
    }
  })

  test("--schema-cleared a free string refuses, naming both valid forms", async () => {
    const { calls, code, out } = await run(
      { schemaCleared: ["i123"] },
      { changed: SCHEMA, record: "v0.0.110", schemaCleared: () => Promise.resolve(null) },
    )
    expect(code).not.toBe(0)
    expect(out()).toContain("one of two forms: '#iN'")
    expect(out()).toContain("PR#N")
    expect(calls.some((c) => c.startsWith("deploy"))).toBe(false)
  })

  test("--schema-cleared a valid form the source cannot read refuses, so the step fails closed", async () => {
    const { calls, code, out } = await run(
      { schemaCleared: ["#i123"] },
      { changed: SCHEMA, record: "v0.0.110", schemaCleared: () => Promise.resolve(null) },
    )
    expect(code).not.toBe(0)
    expect(out()).toContain("#i123 is not readable")
    expect(calls.some((c) => c.startsWith("deploy"))).toBe(false)
  })

  describe("its source covers the migrations the ship carries", () => {
    const MIGRATIONS = ["packages/db/drizzle/0020_alpha.sql", "packages/db/drizzle/0021_beta.sql"]
    const CHANGED = [
      "packages/db/src/schema/yard.ts",
      ...MIGRATIONS,
      "packages/db/drizzle/meta/_journal.json",
    ]
    const merged = (mergeSha: string): SchemaSource => ({
      dumpPath: "~/d.dump",
      kind: "pr",
      merged: true,
      mergeSha,
      shapeReview: true,
    })
    const refused = (calls: string[], code: number) => {
      expect(code).not.toBe(0)
      expect(calls.some((c) => c.startsWith("deploy"))).toBe(false)
    }

    test("a PR#N merged in the tag's range whose diff holds every migration clears it", async () => {
      const { calls, code } = await run(
        { schemaCleared: ["PR#7"] },
        {
          changed: CHANGED,
          files: { aaa111: [...MIGRATIONS, "packages/db/drizzle/meta/_journal.json"] },
          record: "v0.0.110",
          schemaCleared: async () => merged("aaa111"),
        },
      )
      expect(code).toBe(0)
      expect(calls).toContain("record v0.0.111")
    })

    test("a PR#N merged outside the tag's range refuses, though its diff holds every migration", async () => {
      const { calls, code, out } = await run(
        { schemaCleared: ["PR#7"] },
        {
          changed: CHANGED,
          files: { aaa111: MIGRATIONS },
          inRange: () => false,
          record: "v0.0.110",
          schemaCleared: async () => merged("aaa111"),
        },
      )
      refused(calls, code)
      expect(out()).toContain("PR#7 merged outside v0.0.110..v0.0.111")
    })

    test("a PR#N whose diff misses one migration refuses, naming that one alone", async () => {
      const { calls, code, out } = await run(
        { schemaCleared: ["PR#7"] },
        {
          changed: CHANGED,
          files: { aaa111: [MIGRATIONS[0]!] },
          record: "v0.0.110",
          schemaCleared: async () => merged("aaa111"),
        },
      )
      refused(calls, code)
      const line = out()
        .split("\n")
        .find((l) => l.includes("does not cover"))
      expect(line).toContain(MIGRATIONS[1])
      expect(line).not.toContain(MIGRATIONS[0])
    })

    test("a PR#N whose merge commit is no one-parent squash, as a ship PR's merge holds the whole ship, refuses", async () => {
      const { calls, code, out } = await run(
        { schemaCleared: ["PR#7"] },
        {
          changed: CHANGED,
          files: { aaa111: null },
          record: "v0.0.110",
          schemaCleared: async () => merged("aaa111"),
        },
      )
      refused(calls, code)
      expect(out()).toContain("PR#7's merge commit is not a squash with one parent")
    })

    test("two PR#N sources that each cover one of two migrations clear it together", async () => {
      const { calls, code } = await run(
        { schemaCleared: ["PR#7", "PR#8"] },
        {
          changed: CHANGED,
          files: { aaa111: [MIGRATIONS[0]!], bbb222: [MIGRATIONS[1]!] },
          record: "v0.0.110",
          schemaCleared: async (value) => merged(value === "PR#7" ? "aaa111" : "bbb222"),
        },
      )
      expect(code).toBe(0)
      expect(calls).toContain("record v0.0.111")
    })

    const schemaDecision: SchemaSource = { approved: true, kind: "decision", schema: true }
    const carried = {
      [MIGRATIONS[0]!]: ["feat: alpha (#41)"],
      [MIGRATIONS[1]!]: ["feat: beta (#42)"],
    }

    test("an '#iN' named in the body of each PR that carries a migration clears it", async () => {
      const { calls, code } = await run(
        { schemaCleared: ["#i9"] },
        {
          bodies: { 41: "step 0: the owner's go, #i9", 42: "cleared by #i9." },
          changed: CHANGED,
          record: "v0.0.110",
          schemaCleared: async () => schemaDecision,
          touching: carried,
        },
      )
      expect(code).toBe(0)
      expect(calls).toContain("record v0.0.111")
    })

    test("an '#iN' that a migration's PR does not name refuses, naming that file alone", async () => {
      const { calls, code, out } = await run(
        { schemaCleared: ["#i9"] },
        {
          bodies: { 41: "the owner's go, #i9", 42: "names #i90 alone" },
          changed: CHANGED,
          record: "v0.0.110",
          schemaCleared: async () => schemaDecision,
          touching: carried,
        },
      )
      refused(calls, code)
      const line = out()
        .split("\n")
        .find((l) => l.includes("does not cover"))
      expect(line).toContain(MIGRATIONS[1])
      expect(line).not.toContain(MIGRATIONS[0])
    })

    test("an '#iN' covers no migration whose PR's body cannot be read", async () => {
      const { calls, code, out } = await run(
        { schemaCleared: ["#i9"] },
        {
          bodies: { 41: "#i9" },
          changed: CHANGED,
          record: "v0.0.110",
          schemaCleared: async () => schemaDecision,
          touching: carried,
        },
      )
      refused(calls, code)
      expect(out()).toContain(`still uncovered: ${MIGRATIONS[1]}`)
    })

    test("an '#iN' covers no migration a commit outside any PR added", async () => {
      const { calls, code, out } = await run(
        { schemaCleared: ["#i9"] },
        {
          bodies: { 41: "#i9" },
          changed: CHANGED,
          record: "v0.0.110",
          schemaCleared: async () => schemaDecision,
          touching: {
            [MIGRATIONS[0]!]: ["feat: alpha (#41)"],
            [MIGRATIONS[1]!]: ["a direct commit"],
          },
        },
      )
      refused(calls, code)
      expect(out()).toContain(`still uncovered: ${MIGRATIONS[1]}`)
    })

    test("an approved '#iN' that is not a schema decision refuses", async () => {
      const { calls, code, out } = await run(
        { schemaCleared: ["#i9"] },
        {
          bodies: { 41: "#i9", 42: "#i9" },
          changed: CHANGED,
          record: "v0.0.110",
          schemaCleared: async () => ({ ...schemaDecision, schema: false }),
          touching: carried,
        },
      )
      refused(calls, code)
      expect(out()).toContain("#i9 is not a schema decision")
    })

    test("a ship whose schema diff holds no migration needs each schema file covered", async () => {
      const { calls, code, out } = await run(
        { schemaCleared: ["#i9"] },
        {
          bodies: { 43: "a nullable column" },
          changed: ["packages/db/src/schema/yard.ts"],
          record: "v0.0.110",
          schemaCleared: async () => schemaDecision,
          touching: { "packages/db/src/schema/yard.ts": ["feat: yard (#43)"] },
        },
      )
      refused(calls, code)
      expect(out()).toContain("still uncovered: packages/db/src/schema/yard.ts")
    })
  })

  test("only the schema and the migrations count", () => {
    expect(
      schemaChanges([
        "packages/db/src/index.ts",
        "packages/db/drizzle.config.ts",
        "api/hono/src/index.ts",
        ...SCHEMA,
      ]),
    ).toEqual(SCHEMA)
  })
})

describe("ship:yard's schema source parsers", () => {
  const DUMP = "~/.playground/scratchpad/ops/db-dump-2026-11-18/dashboard-db.dump"
  // A made-up `gh pr view --json author,state,comments,body` read: a merged PR by "owner" whose body names DUMP, with the comments given.
  const pr = (comments: { author: { login?: string }; body: string }[], over: object = {}) =>
    JSON.stringify({
      author: { login: "owner" },
      body: `additive\n\npackages/db/drizzle/0017_x.sql, dump at ${DUMP}`,
      comments,
      state: "MERGED",
      ...over,
    })
  const by = (login: string, body: string) => ({ author: { login }, body })
  const cleared = { dumpPath: DUMP, kind: "pr" as const, merged: true, shapeReview: true }

  test.each([
    [
      "a ReviewBot banner",
      "## ReviewBot · shape review at 80cc2c2 · settle 2 findings, then generate",
    ],
    [
      "a bold round 0 line",
      "**Round 0: shape review of `a_table`** (db-migration step 0, at `a8b59ac`). Not a score.",
    ],
    [
      "a plain step 0 line",
      "Shape review (db-migration step 0) at e645f81a8: the shape is settled as additive.",
    ],
  ])(
    "prSource, a merged PR whose author's shape review opens with %s, clears on the dump's path",
    (_, first) => {
      expect(prSource(pr([by("owner", `${first}\n\nadditive, shape settled`)]))).toEqual(cleared)
    },
  )

  test("prSource counts a shape review from a reviewer login of the PR's repo", () => {
    const read = pr([by("Acme-Checker", "## ReviewBot · shape review at 80cc2c2")], {
      url: "https://github.com/quillco/acme/pull/3",
    })
    const logins = (repo: string) => (repo === "quillco/acme" ? ["acme-checker"] : [])
    expect(prSource(read, logins)).toEqual(cleared)
    expect(prSource(read)).toEqual({ ...cleared, shapeReview: false })
  })

  test("prSource, a merged PR naming only a packages/db migration, names no dump", () => {
    const read = pr([by("owner", "## ReviewBot · shape review at 80cc2c2")], {
      body: "additive\n\npackages/db/drizzle/0017_x.sql",
    })
    expect(prSource(read)).toEqual({ ...cleared, dumpPath: undefined })
  })

  test("prSource, a dump path written `~db.dump` with no slash, names no dump", () => {
    const read = pr([by("owner", "## ReviewBot · shape review at 80cc2c2")], {
      body: "additive, dump at ~db.dump",
    })
    expect(prSource(read)).toEqual({ ...cleared, dumpPath: undefined })
  })

  test("prSource, a merged PR with its author's shape review and no dump path from ~/, names no dump", () => {
    const read = pr([by("owner", "## ReviewBot · shape review at 80cc2c2")], {
      body: "additive, the dump taken",
    })
    expect(prSource(read)).toEqual({ ...cleared, dumpPath: undefined })
  })

  test("prSource, a merged PR whose shape review another login posted, holds no shape review", () => {
    expect(prSource(pr([by("outsider", "## ReviewBot · shape review at 80cc2c2")]))).toEqual({
      ...cleared,
      shapeReview: false,
    })
  })

  test("prSource, a merged PR whose author's only comment is a round verdict, holds no shape review", () => {
    const read = pr([
      by(
        "owner",
        "## ReviewBot · round 1: 5/5 at 80cc2c2 · 0 blocking\n\nthe shape review is settled",
      ),
    ])
    expect(prSource(read)).toEqual({ ...cleared, shapeReview: false })
  })

  test("prSource, an open PR with its author's shape review and a dump, is not merged", () => {
    const read = pr([by("owner", "## ReviewBot · shape review at 80cc2c2")], { state: "OPEN" })
    expect(prSource(read)).toEqual({ ...cleared, merged: false })
  })

  test("prSource, a read with no author's login, no state or no comments, returns null", () => {
    const review = [by("owner", "## ReviewBot · shape review at 80cc2c2")]
    expect(prSource(pr(review, { author: {} }))).toBeNull()
    expect(prSource(pr(review, { state: undefined }))).toBeNull()
    expect(prSource(pr(review, { comments: undefined }))).toBeNull()
    expect(prSource("not json")).toBeNull()
  })

  test("--schema-cleared a readable PR missing a part refuses, naming that part", async () => {
    for (const [over, part] of [
      [{ state: "OPEN" }, "it is not merged"],
      [{ comments: [] }, "no comment of its author's or a reviewer login's names a shape review"],
      [{ body: "additive" }, "its body names no dump path from `~/`"],
    ] as const) {
      const read = pr([by("owner", "## ReviewBot · shape review at 80cc2c2")], over)
      const { calls, code, out } = await run(
        { schemaCleared: ["PR#456"] },
        {
          changed: ["packages/db/drizzle/0017_x.sql"],
          record: "v0.0.110",
          schemaCleared: async () => prSource(read),
        },
      )
      expect(code).not.toBe(0)
      expect(out()).toContain("PR#456 does not clear the schema")
      expect(out()).toContain(part)
      expect(out()).not.toContain("not readable")
      expect(calls.some((c) => c.startsWith("deploy"))).toBe(false)
    }
  })

  test("decisionSource, an approved Inbox decision, is approved", () => {
    expect(decisionSource(JSON.stringify({ kind: "decision", status: "approved" }))).toEqual({
      approved: true,
      kind: "decision",
      schema: false,
    })
  })

  test.each(["open", "denied"])(
    "decisionSource, an Inbox decision whose status reads %s, is not approved",
    (status) => {
      expect(decisionSource(JSON.stringify({ kind: "decision", status }))).toEqual({
        approved: false,
        kind: "decision",
        schema: false,
      })
    },
  )

  test("decisionSource reads a schema preview, the one step 0 posts, as a schema decision", () => {
    const read = {
      kind: "decision",
      preview: { shape: "drop yard_bot.token", type: "schema" },
      status: "approved",
    }
    expect(decisionSource(JSON.stringify(read))).toEqual({
      approved: true,
      kind: "decision",
      schema: true,
    })
  })

  test("decisionSource reads an ask preview as no schema decision", () => {
    const read = {
      kind: "decision",
      preview: { text: "a rename", type: "ask" },
      status: "approved",
    }
    expect(decisionSource(JSON.stringify(read))).toEqual({
      approved: true,
      kind: "decision",
      schema: false,
    })
  })

  test("subjectPr reads the PR a squash's subject ends with, and none from a direct commit", () => {
    expect(subjectPr("feat(PG-1): a column (#2819)")).toBe(2819)
    expect(subjectPr("feat(PG-1): see #2819 for the column")).toBeUndefined()
  })

  test("namesDecision matches an Inbox id whole, so #i12 never reads as #i123 nor #i9 as x#i9", () => {
    expect(namesDecision("the owner's go, #i123.", "#i123")).toBe(true)
    expect(namesDecision("(#i123)", "#i123")).toBe(true)
    expect(namesDecision("the owner's go, #i1234", "#i123")).toBe(false)
    expect(namesDecision("see foo#i123", "#i123")).toBe(false)
    expect(namesDecision("see ##i123", "#i123")).toBe(false)
  })

  test("prSource carries the merge commit's sha", () => {
    const read = pr([by("owner", "## ReviewBot · shape review at 80cc2c2")], {
      mergeCommit: { oid: "aaa111" },
    })
    expect(prSource(read)).toEqual({ ...cleared, mergeSha: "aaa111" })
  })

  test("decisionSource, an approved item of another kind, returns null", () => {
    expect(decisionSource(JSON.stringify({ kind: "ticket", status: "approved" }))).toBeNull()
  })

  test("decisionArg, for a #iN value, is the bare id `i123`", () => {
    expect(decisionArg("#i123")).toBe("i123")
  })
})

describe("ship:yard's launch", () => {
  test.each([
    ["a worker's", { found: "a worker's claude process", kind: "worker", role: "worker" }],
    ["the Builder's", { found: "the Builder's claude process", kind: "builder", role: "lead" }],
    ["an unset role's", { found: "a claude process with no role", kind: "ops" }],
    [
      "a lead role with no session name",
      { found: "a claude process with no session", role: "lead" },
    ],
  ] as [string, Launch][])(
    "%s launch is refused before any git or vercel call, naming the role",
    async (_, launch) => {
      const { calls, code, out } = await run({}, { launch, record: "v0.0.110" })
      expect(code).not.toBe(0)
      expect(calls).toEqual([])
      expect(out()).toContain(`${launch.found}, whose PLAYGROUND_ROLE is ${launch.role ?? "unset"}`)
    },
  )

  test("the Ops lead's launch goes on", async () => {
    const launch = { found: "the Ops lead's claude process", kind: "ops", role: "lead" }
    const { code } = await run({}, { launch, record: "v0.0.110" })
    expect(code).toBe(0)
  })
})

// Made-up sessions under a scratch folder: the claude process (pid 300) above a shell (200) above the step (100), each read through a stubbed process reader, so no real process, registry or roster is read.
describe("ship:yard's launch, read from the claude process above", () => {
  let scratch = ""
  const ROSTER = [
    { kind: "builder", name: "builder" },
    { kind: "ops", name: "ops" },
    { kind: "worker", name: "abc-worker" },
  ]
  const session = async (folder: string, entry: Record<string, unknown>) =>
    Bun.write(join(scratch, folder, "sessions", "300.json"), JSON.stringify({ pid: 300, ...entry }))

  beforeAll(async () => {
    scratch = await mkdtemp(join(tmpdir(), "ship-yard-launch-"))
    await Bun.write(join(scratch, "data", "roster.json"), JSON.stringify({ agents: ROSTER }))
    await session("ops", { name: "ops", sessionId: "s-ops" })
    await session("builder", { name: "builder", sessionId: "s-builder" })
    await session("worker", { name: "abc-worker", sessionId: "s-worker" })
    await session("nameless", { sessionId: "s-nameless" })
    // a registry and a roster that name the worker's session as the Ops lead's, for the step's own environment to point at
    await Bun.write(
      join(scratch, "fake-config", "sessions", "1.json"),
      JSON.stringify({ name: "ops", sessionId: "s-worker" }),
    )
    await Bun.write(
      join(scratch, "fake-data", "roster.json"),
      JSON.stringify({ agents: [{ kind: "ops", name: "abc-worker" }] }),
    )
  })

  afterAll(async () => {
    await rm(scratch, { force: true, recursive: true })
  })

  const procs =
    (claude: Record<string, string> | undefined, data = "data") =>
    (pid: number): Proc | undefined =>
      pid === 100
        ? { comm: "bun", env: {}, ppid: 200 }
        : pid === 200
          ? { comm: "/bin/zsh", env: {}, ppid: claude ? 300 : 1 }
          : pid === 300 && claude
            ? {
                comm: "/opt/claude/bin/claude",
                env: { PLAYGROUND_DATA_DIR: join(scratch, data), ...claude },
                ppid: 1,
              }
            : undefined
  const under = (folder: string, role: string) => ({
    CLAUDE_CONFIG_DIR: join(scratch, folder),
    PLAYGROUND_ROLE: role,
  })

  test("the Ops lead's claude process passes", async () => {
    const launch = await launchAbove(100, procs(under("ops", "lead")))
    expect(launch).toEqual({
      found: "the claude process 300, session ops",
      kind: "ops",
      role: "lead",
    })
    expect(opsLaunch(launch)).toBe(true)
  })

  test("a worker's claude process is refused, whatever the step's own environment names", async () => {
    const forged = {
      CLAUDE_CODE_SESSION_ID: "s-ops",
      CLAUDE_CONFIG_DIR: join(scratch, "fake-config"),
      PLAYGROUND_DATA_DIR: join(scratch, "fake-data"),
      PLAYGROUND_ROLE: "lead",
    }
    const kept = Object.fromEntries(Object.keys(forged).map((key) => [key, process.env[key]]))
    Object.assign(process.env, forged)
    try {
      const launch = await launchAbove(100, procs(under("worker", "worker")))
      expect(launch).toMatchObject({ kind: "worker", role: "worker" })
      const f = fake({ record: "v0.0.110" })
      const code = await shipYard({ tag: "v0.0.111" }, HOSTS, {
        ...f.io,
        launch: async () => launch,
      })
      expect(code).not.toBe(0)
      expect(f.calls).toEqual([])
      expect(f.out()).toContain("whose PLAYGROUND_ROLE is worker")
    } finally {
      for (const [key, value] of Object.entries(kept))
        if (value === undefined) delete process.env[key]
        else process.env[key] = value
    }
  })

  test("the Builder's claude process, a lead of another kind, is refused", async () => {
    const launch = await launchAbove(100, procs(under("builder", "lead")))
    expect(launch.kind).toBe("builder")
    expect(opsLaunch(launch)).toBe(false)
  })

  test("a call with no claude process above it (a detached, nohup, launchd or osascript run) is refused, naming that", async () => {
    const launch = await launchAbove(100, procs(undefined))
    expect(launch).toEqual({ found: "no Claude Code process above this call" })
    expect(opsLaunch(launch)).toBe(false)
  })

  test("a claude process whose registry names no session is refused", async () => {
    const launch = await launchAbove(100, procs(under("nowhere", "lead")))
    expect(launch.found).toContain("whose session its registry does not name")
    expect(opsLaunch(launch)).toBe(false)
  })

  test("a claude process whose registry entry holds no name is refused", async () => {
    const launch = await launchAbove(100, procs(under("nameless", "lead")))
    expect(launch.found).toContain("whose registry it cannot read")
    expect(opsLaunch(launch)).toBe(false)
  })

  test("a claude process whose roster cannot be read names no kind and is refused", async () => {
    const launch = await launchAbove(100, procs(under("ops", "lead"), "no-data"))
    expect(launch.kind).toBeUndefined()
    expect(opsLaunch(launch)).toBe(false)
  })
})

describe("ship:yard's record", () => {
  test("with no record and no --since, it stops before any read or deploy, asking for the tag live now", async () => {
    const { calls, code, out } = await run({}, {})
    expect(code).not.toBe(0)
    expect(out()).toContain("--since <the tag live now>")
    expect(calls).toEqual([])
  })

  test("--since stands in for the record on a first run", async () => {
    const { calls, code } = await run({ since: "v0.0.109" }, {})
    expect(code).toBe(0)
    expect(calls.slice(0, 2)).toEqual(["fetch v0.0.109 v0.0.111", "changed v0.0.109..v0.0.111"])
    expect(calls.at(-2)).toBe("record v0.0.111")
  })

  test("the tag already recorded deploys nothing", async () => {
    const { calls, code, out } = await run({}, { record: "v0.0.111" })
    expect(code).toBe(0)
    expect(out()).toContain("already deployed")
    expect(calls).toEqual([])
  })
})
