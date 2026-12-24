import { afterAll, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const dir = mkdtempSync(join(tmpdir(), "package-scripts-"))
afterAll(() => rmSync(dir, { force: true, recursive: true }))

// test:file here only prints its words, so the row reads whether test:e2e reached it
test("test:e2e passes with no tests/ or no end-to-end test in it, and runs once there is one at any depth", async () => {
  const { scripts } = await Bun.file(join(import.meta.dir, "../package.json")).json()
  writeFileSync(
    join(dir, "package.json"),
    JSON.stringify({ scripts: { "test:e2e": scripts["test:e2e"], "test:file": "echo ran" } }),
  )
  const e2e = () => {
    const run = Bun.spawnSync([process.execPath, "run", "test:e2e"], { cwd: dir, stderr: "pipe" })
    return { code: run.exitCode, out: run.stdout.toString() }
  }
  expect(e2e()).toEqual({ code: 0, out: "" })
  mkdirSync(join(dir, "tests", "web"), { recursive: true })
  writeFileSync(join(dir, "tests", "first.test.ts"), "")
  expect(e2e()).toEqual({ code: 0, out: "" })
  for (const name of ["first.e2e.test.ts", "first.e2e.test.tsx", "e2e.test.ts"]) {
    const file = join(dir, "tests", "web", name)
    writeFileSync(file, "")
    expect(e2e()).toEqual({ code: 0, out: "ran e2e.test\n" })
    rmSync(file)
  }
})
