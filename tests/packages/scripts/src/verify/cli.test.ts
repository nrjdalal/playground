import { expect, test } from "bun:test"
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { readCheck, strayRoutes } from "../../../../../packages/scripts/src/verify/checks"
import { scratchEnv } from "../../../../scratch-env"
import { scratchWorktree } from "../../../../scratch-worktree"

const CLI = join(import.meta.dir, "../../../../../packages/scripts/src/verify/cli.ts")

// dispatcher's decision: "a missing check means `all`", so a bare `bun run verify`, as the docs and briefs write it, checks everything.
test("no check reads as all, and an unknown word as no check", () => {
  expect(readCheck([])).toEqual({ check: "all", routes: [] })
  expect(readCheck(["pages", "/dashboard/apps"])).toEqual({
    check: "pages",
    routes: ["/dashboard/apps"],
  })
  expect(readCheck(["nope"])).toBeNull()
})

test("verify with no check gets past the usage exit", () => {
  // --web alone: a run that read a check stops at the --web and --api pairing before it reads anything
  const run = Bun.spawnSync(["bun", CLI, "--web", "http://127.0.0.1:9"], { stdin: "ignore" })
  const out = run.stdout.toString() + run.stderr.toString()
  expect(out).toContain("Pass --web and --api together")
  expect(out).not.toContain("Usage:")
})

test("verify --help names all as the default check", () => {
  const run = Bun.spawnSync(["bun", CLI, "--help"], { stdin: "ignore" })
  expect(run.exitCode).toBe(0)
  expect(run.stdout.toString()).toContain("Usage: bun run verify [check] [route...] [options]")
  expect(run.stdout.toString()).toMatch(/default: all/)
})

// A word after a check is a route only for the checks that open pages; any other check refuses it, so a second check name never reads as run.
test("a check that takes no route refuses one, naming the check and the word", () => {
  expect(strayRoutes("health", ["cursor"])).toBe(
    "health takes no route; did you mean `verify health` then `verify cursor`?",
  )
  expect(strayRoutes("system", ["/dashboard", "x"])).toBe("system takes no route: /dashboard x")
  expect(strayRoutes("health", ["foo"])).toBe("health takes no route: foo")
  expect(strayRoutes("health", [])).toBeNull()
  expect(strayRoutes("ended", ["probe-x"])).toBeNull()
  expect(strayRoutes("ended", [])).toBe("ended takes one session name")
  expect(strayRoutes("ended", ["a", "b"])).toBe("ended takes one session name")
  for (const check of ["all", "cls", "pages", "screenshots"] as const) {
    expect(strayRoutes(check, ["/dashboard/apps"])).toBeNull()
  }
})

test("verify health cursor stops before it reads anything, and exits non-zero", () => {
  // a closed port: a run that got past the refusal would try it and fail with a different line
  const run = Bun.spawnSync(
    ["bun", CLI, "health", "cursor", "--web", "http://127.0.0.1:9", "--api", "http://127.0.0.1:9"],
    { stdin: "ignore" },
  )
  const out = run.stdout.toString() + run.stderr.toString()
  expect(run.exitCode).not.toBe(0)
  expect(out).toContain("health takes no route; did you mean `verify health` then `verify cursor`?")
  expect(out).not.toContain("✓")
})

// verify all runs its checks one after another: a check on the run's own session raced the one before it still closing ("Failed to connect: No such file or directory"), so each check names its own.
test("no two checks in a run share a browser session", async () => {
  const source = await Bun.file(CLI).text()
  const browsed = [...source.matchAll(/\bbrowse\(\s*at,\s*"([a-z-]+)"/g)].map((m) => m[1]!)
  const shifted = [...source.matchAll(/\bshiftsIn\(\s*at,\s*\[[^\]]*\],\s*"([a-z-]+)"/g)].map(
    (m) => m[1]!,
  )
  const names = [...browsed, ...shifted]
  expect(names.length).toBeGreaterThanOrEqual(7)
  expect(new Set(names).size).toBe(names.length)
  expect(source).not.toMatch(/browse\(\s*at,\s*async/)
})

// A fake agent-browser first on PATH, logging each call: its sign-in wait hangs, writing its own pid to hung, until verify, its parent, has gone (30 s at most), or fails with "fail", and every other call answers success.
const fakeBrowser = (wait: "hang" | "fail") => {
  const dir = mkdtempSync(join(tmpdir(), "verify-close-"))
  const log = join(dir, "calls.log")
  const hung = join(dir, "hung.pid")
  const smooth = join(dir, "smooth.log")
  const answer =
    wait === "hang"
      ? `echo $$ > "${hung}"; i=0; while [ $i -lt 300 ] && kill -0 $PPID 2>/dev/null; do sleep 0.1; i=$((i+1)); done; echo '{"success":true,"data":{}}'`
      : `echo '{"success":false,"error":"boom"}'`
  writeFileSync(
    join(dir, "agent-browser"),
    `#!/bin/sh\necho "$*" >> "${log}"\necho "$AGENT_BROWSER_SMOOTH_SCROLLING" >> "${smooth}"\ncase "$*" in *"wait --url"*) ${answer};; *) echo '{"success":true,"data":{"result":true}}';; esac\n`,
  )
  chmodSync(join(dir, "agent-browser"), 0o755)
  return { dir, env: { ...process.env, PATH: `${dir}:${process.env.PATH}` }, hung, log, smooth }
}

// Whether the process with this pid still runs: signal 0 sends nothing and only asks.
const running = (pid: number) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}
// A stand-in stack whose /api/health reads the fixture at the version a run expects, so a check gets past its stack's identity to its browser, logging each path it is asked for.
const stack = (version = "0.0.0-test", dashboard = "fixture") => {
  const paths: string[] = []
  const server = Bun.serve({
    fetch: (request) => {
      paths.push(new URL(request.url).pathname)
      return Response.json({ data: { dashboard, environment: "local", message: "ok", version } })
    },
    hostname: "127.0.0.1",
    port: 0,
  })
  return { paths, server, url: `http://127.0.0.1:${server.port}` }
}
const ROWS = (url: string) => [
  "bun",
  CLI,
  "rows",
  "--web",
  url,
  "--api",
  url,
  "--expect",
  "0.0.0-test",
]
const closesItsOwn = (calls: string) => {
  const session = calls.match(/--session (verify-\d+-rows)/)?.[1]
  expect(session).toBeDefined()
  expect(calls).toMatch(new RegExp(`--session ${session} --json close`))
}

// An interrupt runs every open cleanup before it exits, so no browser session outlives the run, and the hung browser call ends with it (#1742), read by its own pid.
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  test(`verify closes its browser session on ${signal}`, async () => {
    const { dir, env, hung, log } = fakeBrowser("hang")
    const served = stack()
    let pid = 0
    try {
      const run = Bun.spawn(ROWS(served.url), {
        env,
        stderr: "ignore",
        stdin: "ignore",
        stdout: "ignore",
      })
      for (let i = 0; i < 200 && !(existsSync(hung) && readFileSync(hung, "utf8").trim()); i++)
        await Bun.sleep(50)
      pid = Number(readFileSync(hung, "utf8").trim())
      expect(running(pid)).toBe(true)
      run.kill(signal)
      expect(await run.exited).toBe(130)
      closesItsOwn(readFileSync(log, "utf8"))
      for (let i = 0; i < 40 && running(pid); i++) await Bun.sleep(50)
      expect(running(pid)).toBe(false)
    } finally {
      if (pid && running(pid)) process.kill(pid, "SIGTERM")
      await served.server.stop(true)
      rmSync(dir, { force: true, recursive: true })
    }
  }, 20_000)
}

test("verify closes its browser session when a browser call fails, each call keeping the page's own smooth scrolling", async () => {
  const { dir, env, log, smooth } = fakeBrowser("fail")
  const served = stack()
  try {
    const run = Bun.spawn(ROWS(served.url), { env, stdin: "ignore", stdout: "pipe" })
    expect(await run.exited).toBe(1)
    expect(await new Response(run.stdout).text()).toContain("boom")
    closesItsOwn(readFileSync(log, "utf8"))
    expect(new Set(readFileSync(smooth, "utf8").trim().split("\n"))).toEqual(new Set(["1"]))
  } finally {
    await served.server.stop(true)
    rmSync(dir, { force: true, recursive: true })
  }
})

// On Linux the stack's API runs the 1355 proxy in ~/.portless/fallback with TLS on, so portless get names its https URL only when asked in that folder (#2418).
test("verify asks portless get in the folder portlessDir() names, the 1355 proxy's while only it serves", () => {
  const home = mkdtempSync(join(tmpdir(), "verify-portless-"))
  const fallback = join(home, ".portless", "fallback")
  const log = join(home, "bunx.log")
  try {
    mkdirSync(fallback, { recursive: true })
    writeFileSync(join(fallback, "proxy.pid"), `${process.pid}\n`)
    writeFileSync(
      join(home, "bunx"),
      `#!/bin/sh\necho "$*|\${PORTLESS_STATE_DIR:-}" >> "${log}"\necho http://127.0.0.1:9\n`,
    )
    chmodSync(join(home, "bunx"), 0o755)
    const env = scratchEnv(home, { PATH: `${home}:${process.env.PATH}` })
    Bun.spawnSync(["bun", CLI, "health"], { cwd: home, env, stdin: "ignore" })
    expect(readFileSync(log, "utf8")).toBe(
      `portless get api.playground|${fallback}\nportless get playground|${fallback}\n`,
    )
  } finally {
    rmSync(home, { force: true, recursive: true })
  }
})

// Every check that reads a stack first asks /api/health on the web and the API and refuses one at another head, naming the version it found, before any page or API answer is read: the server sees /api/health alone and no browser opens (PG-2810).
const READS = [
  ["aside-bar"],
  ["changelog-entry"],
  ["cls"],
  ["cursor"],
  ["ended", "probe-x"],
  ["extension-node"],
  ["facets"],
  ["focus-marks"],
  ["pages"],
  ["problems"],
  ["rail"],
  ["reply-focus"],
  ["rows"],
  ["screenshots", "--label", "after"],
  ["send-focus"],
  ["send-top"],
  ["signin"],
  ["slash-menu"],
  ["stream-renders"],
  ["system"],
  ["tooltips"],
  ["typing-lag"],
  ["upload-keep"],
  ["ws"],
  ["all"],
]

for (const words of READS) {
  test(`verify ${words[0]} refuses a stack at another head before it reads (PG-2810)`, async () => {
    const { dir, env, log } = fakeBrowser("fail")
    const served = stack("0.0.0-older")
    try {
      const run = Bun.spawn(
        ["bun", CLI, ...words, "--web", served.url, "--api", served.url, "--expect", "0.0.0-test"],
        { env, stderr: "pipe", stdin: "ignore", stdout: "pipe" },
      )
      const out = (await new Response(run.stdout).text()) + (await new Response(run.stderr).text())
      expect(await run.exited).toBe(1)
      expect(out).toContain(`${served.url} runs 0.0.0-older (dashboard: fixture), not 0.0.0-test`)
      expect(new Set(served.paths)).toEqual(new Set(["/api/health"]))
      expect(existsSync(log)).toBe(false)
    } finally {
      await served.server.stop(true)
      rmSync(dir, { force: true, recursive: true })
    }
  })
}

// The fixture checks, named here as literals so a check dropped from FIXTURE_CHECKS fails its row: each refuses a stack that reads live data at the expected head, while a read-only check passes its stack line there (PG-2810).
const FIXTURE_READS = [
  ["cls"],
  ["reply-focus"],
  ["screenshots", "--label", "after"],
  ["send-focus"],
  ["send-top"],
  ["slash-menu"],
  ["stream-renders"],
  ["typing-lag"],
  ["upload-keep"],
]

for (const words of FIXTURE_READS) {
  test(`verify ${words[0]} refuses a stack that reads live data before it reads (PG-2810)`, async () => {
    const { dir, env, log } = fakeBrowser("fail")
    const served = stack("0.0.0-test", "live")
    try {
      const run = Bun.spawn(
        ["bun", CLI, ...words, "--web", served.url, "--api", served.url, "--expect", "0.0.0-test"],
        { env, stderr: "pipe", stdin: "ignore", stdout: "pipe" },
      )
      const out = (await new Response(run.stdout).text()) + (await new Response(run.stderr).text())
      expect(await run.exited).toBe(1)
      expect(out).toContain(`${served.url} reports dashboard: live, not fixture`)
      expect(new Set(served.paths)).toEqual(new Set(["/api/health"]))
      expect(existsSync(log)).toBe(false)
    } finally {
      await served.server.stop(true)
      rmSync(dir, { force: true, recursive: true })
    }
  })
}

test("verify rows passes its stack line on a stack that reads live data at the expected head (PG-2810)", async () => {
  const { dir, env, log } = fakeBrowser("fail")
  const served = stack("0.0.0-test", "live")
  try {
    const run = Bun.spawn(ROWS(served.url), {
      env,
      stderr: "pipe",
      stdin: "ignore",
      stdout: "pipe",
    })
    const out = (await new Response(run.stdout).text()) + (await new Response(run.stderr).text())
    await run.exited
    expect(out).toContain(
      `✓ stack  ${served.url} runs 0.0.0-test (dashboard: live), as 0.0.0-test expects`,
    )
    expect(existsSync(log)).toBe(true)
  } finally {
    await served.server.stop(true)
    rmSync(dir, { force: true, recursive: true })
  }
})

test("verify health refuses a web at another head than its API's, naming both (PG-2810)", async () => {
  const older = stack("0.0.0-older")
  const newer = stack()
  try {
    const run = Bun.spawn(
      ["bun", CLI, "health", "--web", older.url, "--api", newer.url, "--expect", "0.0.0-test"],
      { stderr: "pipe", stdin: "ignore", stdout: "pipe" },
    )
    const out = (await new Response(run.stdout).text()) + (await new Response(run.stderr).text())
    expect(await run.exited).toBe(1)
    expect(out).toContain(
      `${older.url} runs 0.0.0-older (dashboard: fixture) but ${newer.url} runs 0.0.0-test (dashboard: fixture)`,
    )
  } finally {
    await older.server.stop(true)
    await newer.server.stop(true)
  }
})

// In a linked worktree on a prefixed branch verify reads that worktree's own hosts (hostsOf), and anywhere else, the main checkout the live roll runs it in included, it keeps portless get's bare names
test("verify reads a prefixed worktree's own hosts there, and keeps the bare names in the main checkout", () => {
  const { linked, main, root } = scratchWorktree()
  const log = join(root, "bunx.log")
  try {
    writeFileSync(join(root, "bunx"), `#!/bin/sh\necho "$*" >> "${log}"\necho http://127.0.0.1:9\n`)
    chmodSync(join(root, "bunx"), 0o755)
    const env = scratchEnv(root, {
      PATH: `${root}:${process.env.PATH}`,
      PORTLESS_STATE_DIR: join(root, "portless"),
    })
    const own = Bun.spawnSync(["bun", CLI, "health"], { cwd: linked, env, stdin: "ignore" })
    expect([existsSync(log), own.stdout.toString() + own.stderr.toString()]).toEqual([
      false,
      expect.stringContaining("pg-1-made-up-hosts.playground.localhost"),
    ])
    Bun.spawnSync(["bun", CLI, "health"], { cwd: main, env, stdin: "ignore" })
    expect(readFileSync(log, "utf8")).toBe("portless get api.playground\nportless get playground\n")
  } finally {
    rmSync(root, { force: true, recursive: true })
  }
})
