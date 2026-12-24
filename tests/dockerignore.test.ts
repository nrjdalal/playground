import { expect, test } from "bun:test"
import { join } from "node:path"

test("the Docker build context leaves the git history out", async () => {
  const lines = (await Bun.file(join(import.meta.dir, "../.dockerignore")).text()).split("\n")
  expect(lines).toContain(".git")
  expect(lines.filter((line) => line.startsWith("!.git"))).toEqual([])
})
