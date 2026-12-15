import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { moveCycle } from "../../../../../packages/scripts/src/ops-session-resume/move"
import { storeWith } from "../../../../scripts/hooks/render-set"

// PG-3652: a data folder after one live ops-session-resume pass, with no live session, under a start policy for `policy` that ends in an hour, over a sides.json a minute old whose workers' side is `prior`; its ops folder's sides.json is what auto_end's resume line and spawn.sh's bare pick read
export const policyPass = async (accounts: string[], policy: string, prior: string) => {
  const dir = mkdtempSync(join(tmpdir(), "ops-move-policy-"))
  const now = new Date()
  storeWith(
    dir,
    {},
    {
      "usage.accounts": accounts.map((email) => ({ email })),
      "usage.startPolicy": {
        account: policy,
        until: new Date(now.getTime() + 3_600_000).toISOString(),
      },
    },
  )
  mkdirSync(join(dir, "ops", "session-resume"), { recursive: true })
  writeFileSync(
    join(dir, "ops", "session-resume", "sides.json"),
    `${JSON.stringify({ at: new Date(now.getTime() - 60_000).toISOString(), workers: prior })}\n`,
  )
  const before = process.env.PLAYGROUND_DATA_DIR
  process.env.PLAYGROUND_DATA_DIR = dir
  try {
    await moveCycle({
      live: async () => new Map(),
      now,
      repo: "/repo",
      run: async () => {
        throw new Error("a pass with no live session runs nothing")
      },
    })
  } finally {
    if (before === undefined) delete process.env.PLAYGROUND_DATA_DIR
    else process.env.PLAYGROUND_DATA_DIR = before
  }
  return { dir, now }
}
