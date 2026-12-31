import { expect, test } from "bun:test"
import { mkdtempSync, rmSync, symlinkSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { isMainCheckout } from "../../../../../../api/hono/src/lib/dev/main-checkout"

const ROOT = join(import.meta.dir, "../../../../../..")

test("isMainCheckout is the factory's main checkout alone, by real path, so a person's own clone still builds", () => {
  const dir = mkdtempSync(join(tmpdir(), "main-checkout-"))
  try {
    symlinkSync(ROOT, join(dir, "link"))
    expect(isMainCheckout(ROOT, join(dir, "link"))).toBe(true)
    expect(isMainCheckout(ROOT, undefined)).toBe(false)
    expect(isMainCheckout(ROOT, dir)).toBe(false)
    expect(isMainCheckout(ROOT, join(dir, "missing"))).toBe(false)
  } finally {
    rmSync(dir, { force: true, recursive: true })
  }
})
