import { expect, test } from "bun:test"
import { join } from "node:path"

const ROOT = join(import.meta.dir, "../../..")

test("CI reads the docs with --strict before its type check, which rewrites a drifted page", async () => {
  const { jobs } = Bun.YAML.parse(
    await Bun.file(join(ROOT, ".github/workflows/auto-check-build.yml")).text(),
  ) as { jobs: Record<string, { steps: { run?: string }[] }> }
  const lines = jobs["auto-check-build"]!.steps.flatMap((step) => (step.run ?? "").split("\n"))
  const strict = lines.indexOf("bun packages/scripts/src/docs.ts --strict")
  const types = lines.findIndex((line) => line.includes("turbo run check-types"))
  expect(strict).toBeGreaterThan(-1)
  expect(types).toBeGreaterThan(strict)
})

test("the runner host's suite reads the docs with --strict before its type check too", async () => {
  const lines = (await Bun.file(join(ROOT, "scripts/ops/runner-host/suite.sh")).text()).split("\n")
  const strict = lines.indexOf("step docs 300 bun packages/scripts/src/docs.ts --strict")
  const types = lines.findIndex((line) => line.startsWith("step check-types "))
  expect(strict).toBeGreaterThan(-1)
  expect(types).toBeGreaterThan(strict)
})
