import { afterAll, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const dir = mkdtempSync(join(tmpdir(), "package-scripts-"))
afterAll(() => rmSync(dir, { force: true, recursive: true }))

// test:file here only prints its words, so the row reads whether test:e2e reached it
test("test:e2e passes with no end-to-end test in tests/, and runs once there is one", async () => {
  const { scripts } = await Bun.file(join(import.meta.dir, "../package.json")).json()
  writeFileSync(
    join(dir, "package.json"),
    JSON.stringify({ scripts: { "test:e2e": scripts["test:e2e"], "test:file": "echo ran" } }),
  )
  const e2e = () => {
    const run = Bun.spawnSync([process.execPath, "run", "test:e2e"], { cwd: dir, stderr: "pipe" })
    return { code: run.exitCode, out: run.stdout.toString() }
  }
  mkdirSync(join(dir, "tests"))
  writeFileSync(join(dir, "tests", "first.test.ts"), "")
  expect(e2e()).toEqual({ code: 0, out: "" })
  writeFileSync(join(dir, "tests", "first.e2e.test.ts"), "")
  expect(e2e()).toEqual({ code: 0, out: "ran e2e.test\n" })
})
