import { afterAll, describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { shipNowSweep } from "../../../../../packages/scripts/src/ops-sweep/ship-now"
import type { Context, Run } from "../../../../../packages/scripts/src/ops-sweep/sweep"
import {
  markShipNowSeen,
  readShipNowSeen,
  thisMachine,
} from "../../../../../packages/scripts/src/pr-merge/ship-marker"
import { storeWith } from "../../../../scripts/hooks/render-set"

const dirs: string[] = []
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { force: true, recursive: true })
})

const NOW = Date.parse("2026-11-23T12:00:00Z")
const MAIN_TIP = "2026-11-23T08:00:00Z"
const FIX = {
  body: "",
  mergeCommit: { oid: "abc1234def" },
  mergedAt: "2026-11-23T10:00:00Z",
  number: 41,
  title: "fix(PG-41): x",
}

type Pr = {
  body: string
  mergeCommit: { oid: string }
  mergedAt: string
  number: number
  title: string
}

// A scratch data folder whose store names `shipper`, and a fake run: gh's one GraphQL read answers `prs` past main's tip (or `failed`), and every other call, notify.sh's included, exits 0.
const setup = ({
  failed,
  prs = [FIX],
  shipper = thisMachine(),
}: { failed?: string; prs?: Pr[]; shipper?: string } = {}) => {
  const cfg = realpathSync(mkdtempSync(join(tmpdir(), "ship-now-")))
  dirs.push(cfg)
  const data = join(cfg, "playground")
  const ops = join(data, "ops")
  mkdirSync(join(ops, "sweep"), { recursive: true })
  storeWith(data, {}, { "factory.shipper": shipper })
  const calls: string[][] = []
  const run: Run = async (argv) => {
    calls.push(argv)
    if (argv[0] === "gh" && failed) return { code: 1, err: failed, out: "" }
    if (argv[0] === "gh")
      return {
        code: 0,
        err: "",
        out: JSON.stringify({
          data: {
            repository: {
              main: { target: { committedDate: MAIN_TIP } },
              pullRequests: { nodes: prs },
            },
          },
        }),
      }
    return { code: 0, err: "", out: "" }
  }
  const ctx: Context = {
    cfg,
    data,
    dashboard: "/dashboard",
    factory: async () => "acme/factory",
    load: () => 1,
    main: "/main",
    now: () => NOW,
    ops,
    platform: "darwin",
    repo: "/repo",
    run,
  }
  const sent = () =>
    calls.filter((argv) => argv[1]?.endsWith("notify.sh")).map((argv) => [argv[2], argv[3]])
  return { calls, ctx, sent, seen: join(ops, "report", "ship-now-seen.json") }
}

describe("shipNowSweep: the shipping install's read of ship-now PRs any install merged (#2765)", () => {
  test("a ship-now fix the other install merged since main's tip sends its ship line to Ops once, as ops-ship", async () => {
    const w = setup()
    expect(await shipNowSweep(w.ctx)).toEqual([])
    expect(w.sent()).toEqual([
      [
        "ship",
        "#41 carries ship-now and merged at abc1234def: ship canary now by the release skill, unless a ship you are already running pinned a canary that holds abc1234def.",
      ],
    ])
    expect(await readShipNowSeen(w.seen)).toEqual([41])
    expect(w.calls.filter((argv) => argv[0] === "gh")).toHaveLength(1)
  })

  test("the same PR on a second pass sends nothing", async () => {
    const w = setup()
    await shipNowSweep(w.ctx)
    await shipNowSweep(w.ctx)
    expect(w.sent()).toHaveLength(1)
  })

  test("a PR pr:merge already sent, or one merged before main's tip, sends nothing", async () => {
    const w = setup({ prs: [FIX, { ...FIX, mergedAt: "2026-11-23T07:00:00Z", number: 39 }] })
    await markShipNowSeen(w.seen, [41])
    expect(await shipNowSweep(w.ctx)).toEqual([])
    expect(w.sent()).toEqual([])
  })

  test("a ship-now PR that shipNowLine does not ship sends the rule's line", async () => {
    const w = setup({ prs: [{ ...FIX, title: "feat(PG-41): x" }] })
    await shipNowSweep(w.ctx)
    expect(w.sent()).toEqual([
      ["ship", expect.stringContaining("#41 carries ship-now but starts no ship")],
    ])
  })

  test("a pass that cannot read GitHub sends nothing, marks nothing and names why", async () => {
    const w = setup({ failed: "gh: Bad credentials (HTTP 401)" })
    expect(await shipNowSweep(w.ctx)).toEqual(["ship-now-unreadable"])
    expect(w.sent()).toEqual([])
    expect(await readShipNowSeen(w.seen)).toEqual([])
    expect(readFileSync(join(w.ctx.ops, "sweep", "sweep.log"), "utf8")).toContain("HTTP 401")
  })

  test("a policy.json that does not read sends nothing and names why, with no gh call, so the pass keeps its other findings", async () => {
    const w = setup()
    writeFileSync(join(w.ctx.data, "extensions", "policy.json"), "{ not json")
    expect(await shipNowSweep(w.ctx)).toEqual(["ship-now-unreadable"])
    expect(w.calls).toEqual([])
    expect(readFileSync(join(w.ctx.ops, "sweep", "sweep.log"), "utf8")).toContain(
      "ship-now-unreadable",
    )
  })

  test("a seen file that cannot be written names why", async () => {
    const w = setup()
    mkdirSync(w.seen, { recursive: true })
    expect(await shipNowSweep(w.ctx)).toEqual(["ship-now-unreadable"])
    expect(readFileSync(join(w.ctx.ops, "sweep", "sweep.log"), "utf8")).toContain(
      "ship-now-unreadable",
    )
  })

  test("an install factory.shipper does not name, or an empty setting, reads nothing", async () => {
    for (const shipper of ["that-box", ""]) {
      const w = setup({ shipper })
      expect(await shipNowSweep(w.ctx)).toEqual([])
      expect(w.calls).toEqual([])
    }
  })
})
