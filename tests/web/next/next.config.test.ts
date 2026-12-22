import { expect, test } from "bun:test"
import { join } from "node:path"

const ROOT = join(import.meta.dir, "../../..")

// A ZeroStarter sync or a Next upgrade can rewrite next.config.ts, and a lost key shows only when the next advisory stops every session's build; the audit gates catch that advisory instead (docs/dependencies.md, `next`)
test("Next's agent-only upgrade stop is off in the web app's config", async () => {
  const { default: config } = await import("../../../web/next/next.config")
  expect(config.experimental?.agentUpgrade).toBe(false)
})

// Next reads __NEXT_AGENT_UPGRADE ahead of the config, so no env schema or turbo passthrough may carry it into a build
test("no env schema or turbo.json passes Next's upgrade policy variable to a build", async () => {
  const files = [
    "turbo.json",
    ...[...new Bun.Glob("packages/env/src/**/*.ts").scanSync({ cwd: ROOT })].sort(),
  ]
  expect(files).toContain("packages/env/src/web-next.ts")
  const carrying: string[] = []
  for (const file of files)
    if ((await Bun.file(join(ROOT, file)).text()).includes("__NEXT_AGENT_UPGRADE"))
      carrying.push(file)
  expect(carrying).toEqual([])
})

// The dashboard reads every session's transcript, so its web server takes no connection from another machine, a tunnel's name set or not.
test("each script that starts the web app's server binds it to 127.0.0.1", async () => {
  const { scripts } = await Bun.file(join(ROOT, "web/next/package.json")).json()
  const starts = Object.entries<string>(scripts).filter(([, line]) =>
    /\bnext (dev|start)\b|server\.js/.test(line),
  )
  expect(starts.map(([name]) => name)).toEqual(["dev:app", "serve:app", "start"])
  for (const [, line] of starts)
    expect(/(?:--hostname |\bHOSTNAME=)(\S+)/.exec(line)?.[1]).toBe("127.0.0.1")
})
