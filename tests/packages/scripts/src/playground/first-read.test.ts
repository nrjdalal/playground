import { expect, test } from "bun:test"
import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { healthOf } from "../../../../../packages/scripts/src/playground/first-read"

const script = join(import.meta.dir, "../../../../../packages/scripts/src/playground/first-read.ts")

// The script run with fakes first on PATH, or the shell command given run from cwd: playground prints the setting given (or fails on null), bun runs the real bun but answers `bun run ... ask open` itself with the POSTGRES_URL it got, bunx names an API and curl answers the health given, printing its arguments on stderr.
const run = (opts: {
  branch: string | null
  caDir?: string
  command?: string
  cwd?: string
  health?: string
  repo: string
}) => {
  const bin = mkdtempSync(join(tmpdir(), "first-read-bin-"))
  const fake = (name: string, body: string) => {
    writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`)
    chmodSync(join(bin, name), 0o755)
  }
  fake(
    "playground",
    opts.branch === null
      ? 'echo "playground: settings failed" >&2; exit 1'
      : `echo '{"key":"live.branch","value":"${opts.branch}"}'`,
  )
  fake(
    "bun",
    `[ "$1" = run ] && { echo "inbox: $*"; echo "inbox env: POSTGRES_URL=\${POSTGRES_URL-unset}"; exit 0; }; exec "${process.execPath}" "$@"`,
  )
  fake("bunx", 'echo "https://api.example.localhost"')
  fake("curl", `for a in "$@"; do echo "arg:$a" >&2; done; printf '%s' '${opts.health ?? ""}'`)
  const child = Bun.spawnSync(
    opts.command ? ["bash", "-c", opts.command] : [process.execPath, script],
    {
      cwd: opts.cwd,
      env: {
        HOME: process.env.HOME!,
        PATH: `${bin}:/usr/bin:/bin`,
        PLAYGROUND_REPO: opts.repo,
        ...(opts.caDir ? { PORTLESS_STATE_DIR: opts.caDir } : {}),
      },
      stderr: "pipe",
      stdout: "pipe",
    },
  )
  return { code: child.exitCode, err: child.stderr.toString(), out: child.stdout.toString() }
}

const fixtureRepo = () => {
  const repo = join(mkdtempSync(join(tmpdir(), "first-read-repo-")), "repo")
  const git = (...args: string[]) =>
    Bun.spawnSync(["git", "-c", "user.email=fixture", "-c", "user.name=a", "-C", repo, ...args])
  Bun.spawnSync(["git", "init", "-q", "-b", "main", repo])
  git("commit", "-q", "--allow-empty", "-m", "first")
  git("worktree", "add", "-q", "-b", "live", join(repo, ".claude", "worktrees", "desk"))
  symlinkSync(join(import.meta.dir, "../../../../../api"), join(repo, "api"))
  return realpathSync(repo)
}

test("healthOf reads the API's health answer, its fields under data, as setup, db ok or db unreachable, and quotes any other answer as down (#3699 D13)", () => {
  expect(healthOf('{"data":{"message":"ok","setup":true}}')).toBe("setup")
  expect(healthOf('{"data":{"db":"ok","message":"ok"}}')).toBe("db ok")
  expect(healthOf('{"data":{"db":"unreachable","message":"ok"}}')).toBe("db unreachable")
  expect(healthOf('{"db":"ok"}')).toBe('down: "{\\"db\\":\\"ok\\"}"')
  expect(healthOf("404 page not found\n")).toBe('down: "404 page not found"')
  expect(healthOf("")).toBe('down: ""')
})

test("healthOf names the answer's dashboard source beside the verdict, so a fixture or hosted stack never reads as the live one, and leaves a missing or unknown source out (#3699 D13 A/B)", () => {
  expect(healthOf('{"data":{"dashboard":"fixture","db":"ok","message":"ok"}}')).toBe(
    "db ok (fixture)",
  )
  expect(healthOf('{"data":{"dashboard":"live","db":"ok","message":"ok"}}')).toBe("db ok (live)")
  expect(healthOf('{"data":{"dashboard":"hosted","db":"ok","message":"ok"}}')).toBe(
    "db ok (hosted)",
  )
  expect(healthOf('{"data":{"dashboard":"live","db":"unreachable"}}')).toBe("db unreachable (live)")
  expect(healthOf('{"data":{"dashboard":"elsewhere","db":"ok"}}')).toBe("db ok")
  expect(healthOf('{"data":{"dashboard":7,"db":"ok"}}')).toBe("db ok")
})

test("the first read prints the Dashboard's health from the stubbed proxy and the open Inbox from the Dashboard's checkout (#3699 D13)", () => {
  const repo = fixtureRepo()
  const got = run({ branch: "live", health: '{"data":{"db":"ok"}}', repo })
  expect(got.code).toBe(0)
  expect(got.out).toContain("Dashboard: db ok\n")
  expect(got.out).toContain(
    `Inbox:\ninbox: run --cwd ${join(repo, ".claude", "worktrees", "desk")} ask open\n`,
  )
  expect(got.err).toContain("arg:https://api.example.localhost/api/health")
})

test("the first read quotes a down Dashboard's answer and still reads the Inbox (#3699 D13)", () => {
  const got = run({ branch: "live", health: "Bad Gateway", repo: fixtureRepo() })
  expect(got.out).toContain('Dashboard: down: "Bad Gateway"\n')
  expect(got.out).toContain("Inbox:\n")
})

test("a failed live.branch read stops the first read with its own line and exit 1, reading neither (#3699 D13)", () => {
  const got = run({ branch: null, repo: fixtureRepo() })
  expect(got.code).toBe(1)
  expect(got.out).toContain("could not read the live.branch setting")
  expect(got.out).not.toContain("Dashboard:")
  expect(got.out).not.toContain("Inbox:")
})

test("with no worktree on the live branch the first read says so, exit 0, reading neither (#3699 D13)", () => {
  const got = run({ branch: "missing", repo: fixtureRepo() })
  expect(got.code).toBe(0)
  expect(got.out).toContain("no worktree is on missing, so no Dashboard is set up yet")
  expect(got.out).not.toContain("Dashboard:")
})

test("the first read passes portless's CA to curl when portless has one (#3699 D13)", () => {
  const caDir = mkdtempSync(join(tmpdir(), "first-read-ca-"))
  const repo = fixtureRepo()
  expect(run({ branch: "live", caDir, health: '{"data":{"db":"ok"}}', repo }).err).not.toContain(
    "arg:--cacert",
  )
  writeFileSync(join(caDir, "ca.pem"), "fixture")
  const got = run({ branch: "live", caDir, health: '{"data":{"db":"ok"}}', repo })
  expect(got.err).toContain(`arg:--cacert\narg:${join(caDir, "ca.pem")}\n`)
})

// The old step ran its program in the session's own shell; a bare `bun` would load the clone root's .env, whose empty POSTGRES_URL the Inbox read would inherit and keep over the Dashboard checkout's own.
test("the command step 2 names, run from a clone root whose .env leaves POSTGRES_URL empty, hands the Inbox read the session's environment (#3699 D13)", () => {
  const brief = readFileSync(
    join(import.meta.dir, "../../../../../scripts/briefs/dispatcher.md"),
    "utf8",
  )
  const step = brief.match(/^2\. .*$/m)?.[0] ?? ""
  const command = [...step.matchAll(/`([^`]+)`/g)]
    .map((m) => m[1] ?? "")
    .find((span) => span.endsWith("packages/scripts/src/playground/first-read.ts"))
  expect(command).toBeDefined()
  const clone = mkdtempSync(join(tmpdir(), "first-read-clone-"))
  writeFileSync(join(clone, ".env"), "POSTGRES_URL=\n")
  symlinkSync(join(import.meta.dir, "../../../../../packages"), join(clone, "packages"))
  const got = run({
    branch: "live",
    command,
    cwd: clone,
    health: '{"data":{"db":"ok"}}',
    repo: fixtureRepo(),
  })
  expect(got.out).toContain("Dashboard: db ok\n")
  expect(got.out).toContain("inbox env: POSTGRES_URL=unset\n")
})
