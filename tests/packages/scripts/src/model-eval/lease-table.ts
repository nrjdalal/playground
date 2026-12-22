import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import {
  type Lease,
  list,
  release,
  RESOURCE,
  take,
} from "../../../../../packages/scripts/src/leases/table"
import type { Ran } from "../../../../../packages/scripts/src/model-eval/gate"
import type { LeaseDeps } from "../../../../../packages/scripts/src/model-eval/lease"

// The one clock the fake table and the code under test read, so a real clock's day changes no test.
export const NOW = new Date("2026-12-22T08:00:00Z")

// A fake over the real table at a temp leases.json of <rows>, so a clash, a renewal and an end time are the real take's own. <over> names the caller's holder, kept rows, window and reason.
export const tableLeases = async (
  rows: Lease[],
  over: Omit<Partial<LeaseDeps>, "run"> = {},
): Promise<{ calls: string[][]; deps: LeaseDeps; path: string }> => {
  const dir = mkdtempSync(join(tmpdir(), "model-eval-lease-"))
  const path = join(dir, "leases.json")
  await Bun.write(path, JSON.stringify(rows, null, 2))
  const calls: string[][] = []
  const holder = over.holder ?? "model-eval:trial"
  const minutes = over.minutes ?? 720
  const reason = over.reason ?? "a model-eval run"
  const deps: LeaseDeps = {
    holder,
    kept: over.kept ?? [],
    minutes,
    now: () => NOW.getTime(),
    reason,
    run: async (argv): Promise<Ran> => {
      calls.push(argv)
      const command = argv.find((each) => ["list", "release", "take"].includes(each)) ?? ""
      if (command === "list") {
        const listed = await list(path, NOW)
        return {
          code: 0,
          out: listed
            .map(
              (each) =>
                `${each.resource} ${each.holder} ${each.mode} until ${each.until} ${each.reason}`,
            )
            .join("\n"),
        }
      }
      const owner = argv[argv.indexOf("--holder") + 1]!
      if (command === "release") {
        const [resource] = argv.slice(argv.indexOf("--holder") + 2)
        return {
          code: 0,
          out: `${await release(path, owner, resource && RESOURCE.test(resource) ? resource : undefined, NOW)} released`,
        }
      }
      const resource = argv[argv.indexOf(command) + 1]!
      const forMinutes = Number(argv[argv.indexOf("--for") + 1]!.replace("m", ""))
      const asked = argv[argv.indexOf("--reason") + 1] ?? reason
      const got = await take(
        path,
        { holder: owner, minutes: forMinutes, mode: "exclusive", reason: asked, resource },
        NOW,
      )
      if (!got.ok)
        return {
          code: 1,
          out: got.held
            .map(
              (each) =>
                `${resource} is held: ${each.holder} (${each.mode}, until ${each.until}, ${each.reason})`,
            )
            .join("; "),
        }
      return { code: 0, out: `${got.lease.resource} ${got.lease.holder} ${got.lease.until}` }
    },
  }
  return { calls, deps, path }
}
