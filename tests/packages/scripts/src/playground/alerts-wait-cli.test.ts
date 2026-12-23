import { afterAll, afterEach, describe, expect, test } from "bun:test"
import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const root = mkdtempSync(join(tmpdir(), "alerts-wait-cli-"))
afterAll(() => rmSync(root, { force: true, recursive: true }))
import { scratchEnv } from "../../../../scratch-env"

const cli = join(import.meta.dir, "../../../../../packages/scripts/src/playground/cli.ts")

const children: ReturnType<typeof Bun.spawn>[] = []
afterEach(() => {
  for (const child of children.splice(0)) child.kill()
})

const run = (data: string, ...words: string[]) => {
  const child = Bun.spawn([process.execPath, "--no-env-file", cli, "alerts-wait", ...words], {
    env: scratchEnv(root, { PLAYGROUND_DATA_DIR: data }),
    stderr: "pipe",
    stdout: "pipe",
  })
  children.push(child)
  return child
}

const line = (to: string, text: string) =>
  `${JSON.stringify({ at: new Date().toISOString().replace(/\.\d+Z$/, "Z"), job: "tick", text, to })}\n`

describe("the playground alerts-wait command with --quiet (PG-4173)", () => {
  test("a pattern that matches a due-ship line is refused, naming the line, and nothing waits", async () => {
    const child = run(join(root, "a"), "probe-ops", "--quiet", "is due to ship")
    expect(await child.exited).toBe(2)
    const err = await new Response(child.stderr).text()
    expect(err).toContain("would silence a line a manager must act on")
    expect(err).toContain("is due to ship")
  })

  test("a quiet line goes to the batch log and the command waits on, then a must-wake line prints", async () => {
    const data = join(root, "b")
    const outbox = join(data, "ops", "outbox")
    mkdirSync(outbox, { recursive: true })
    appendFileSync(join(outbox, "ops-tick.jsonl"), "")
    mkdirSync(join(outbox, "alerts-wait"), { recursive: true })
    writeFileSync(join(outbox, "alerts-wait", "probe-ops"), "{}")
    const child = run(data, "probe-ops", "--quiet", "carried")
    appendFileSync(join(outbox, "ops-tick.jsonl"), line("probe-ops", "a cleanup carried"))
    appendFileSync(
      join(outbox, "ops-tick.jsonl"),
      line("probe-ops", "#7 is due to ship: 3 merges; ship it by the release skill"),
    )
    expect(await child.exited).toBe(0)
    const out = await new Response(child.stdout).text()
    expect(out).toContain("#7 is due to ship")
    expect(out).not.toContain("carried")
    expect(readFileSync(join(data, "ops", "log", "alerts-quiet.log"), "utf8")).toContain(
      "a cleanup carried",
    )
  }, 15_000)
})
