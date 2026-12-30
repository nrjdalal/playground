import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"

// #1297: each session start runs spawn.sh with the API's spawn env; without it Bun's spawn hands the child the startup environment alone
const ROOT = join(import.meta.dir, "../../../../../..")

describe("the API's session starts hand their spawn env to spawn.sh", () => {
  for (const file of [
    "api/hono/src/lib/dashboard/dispatcher-start.ts",
    "api/hono/src/lib/dashboard/restart.ts",
    "api/hono/src/lib/dashboard/templates.ts",
  ]) {
    const text = readFileSync(join(ROOT, file), "utf8")
    test(`${file} spawns with spawnEnv()`, () => {
      expect(text).toContain("env: spawnEnv()")
    })
    // spawn.sh refuses a start from the live Dashboard's own worktree while its copy differs, which would leave a restarted session closed
    test(`${file} runs the main checkout's copy`, () => {
      expect(text).toContain("root = mainCheckout(),")
      expect(text).not.toContain("checkoutRoot")
    })
  }
})
