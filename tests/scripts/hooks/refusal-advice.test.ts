import { expect, test } from "bun:test"
import { join } from "node:path"

import { Glob } from "bun"

const root = join(import.meta.dir, "..", "..", "..")
// A script put in a file and run from there is outside the call a guard reads, so no guard names that as the way out; text a guard then reads, such as a comment's body, is not a script
const MOVES_A_SCRIPT =
  /\b(?:write|put|save|move)\b[^.\n]{0,40}\b(?:script|program|code|commands?)\b[^.\n]{0,20}\b(?:in|into|to) a (?:script )?file\b|\brun\b[^.\n]{0,20}\bscript\b[^.\n]{0,10}\bfrom a file\b/i

test("no guard's refusal, nor the hooks' README, tells a session to move a refused script into a file and run it", async () => {
  const files = [
    ...(await Array.fromAsync(new Glob("scripts/hooks/*.ts").scan(root))),
    "scripts/hooks/README.md",
  ].sort()
  const found: string[] = []
  for (const path of files)
    for (const [k, line] of (await Bun.file(join(root, path)).text()).split("\n").entries())
      if (MOVES_A_SCRIPT.test(line)) found.push(`${path}:${k + 1}`)
  expect(found).toEqual([])
})
