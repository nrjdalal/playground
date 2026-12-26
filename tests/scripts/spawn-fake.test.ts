import { describe, expect, test } from "bun:test"
import { mkdtempSync } from "node:fs"
import { join } from "node:path"

import { storeWith } from "./hooks/render-set"
import { bin, keptAnswers, root, scratch } from "./spawn-fake"

const READER = join(root, "packages", "scripts", "src", "playground", "setting.ts")
const world = () => {
  const home = mkdtempSync(join(scratch, "answers-"))
  const data = join(home, ".playground")
  const say = (branch: string) => storeWith(data, {}, { "live.branch": branch })
  const start = () => keptAnswers(data)
  const ask = (kept: Partial<ReturnType<typeof start>>) => {
    const p = Bun.spawnSync([join(bin, "bun"), "--no-env-file", READER, "--text", "live.branch"], {
      env: { HOME: home, PATH: process.env.PATH, ...kept },
    })
    return p.stdout.toString().trim() || p.stderr.toString()
  }
  return { ask, say, start }
}

describe("the settings answers the fake bun keeps between starts", () => {
  test("a start on a store written since the last start reads it, and one on the store as it was gets the first answer again", () => {
    const { ask, say, start } = world()
    say("first")
    expect(ask(start())).toBe("first")
    say("second")
    expect(ask(start())).toBe("second")
    say("first")
    expect(ask(start())).toBe("first")
  })

  test("a store written while a start runs is read at that start's next ask, and leaves the kept answer as it was", () => {
    const { ask, say, start } = world()
    say("first")
    const running = start()
    expect(ask(running)).toBe("first")
    say("second")
    expect(ask(running)).toBe("second")
    say("first")
    expect(ask(start())).toBe("first")
  })

  test("a caller outside a start keeps nothing", () => {
    const { ask, say } = world()
    say("first")
    expect(ask({})).toBe("first")
    say("second")
    expect(ask({})).toBe("second")
  })
})
