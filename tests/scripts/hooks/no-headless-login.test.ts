import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { accountSettings } from "../../../packages/settings/src/accounts"
import { settingsFor } from "../../../packages/settings/src/settings"
import { check, KEYCHAIN_SERVICE } from "../../../scripts/hooks/no-headless-login"
import { OLD_NAMES } from "../../session-names"
import { storeWith } from "./render-set"

const root = join(import.meta.dir, "..", "..", "..")
const script = join(root, "scripts", "hooks", "no-headless-login.ts")
const slackLink = join(root, "scripts", "hooks", "no-bare-slack-link.ts")
const READ = 'tk="$(security find-generic-password -s playground-claude-oauth -a a@b.c -w)"'
const CHECKED = `${READ}; [ -n "$tk" ] || exit 1`
const SHAPE =
  `${CHECKED}; ` +
  'CLAUDE_CODE_OAUTH_TOKEN="$tk" PLAYGROUND_ROLE=worker env -u CLAUDE_CONFIG_DIR -u ANTHROPIC_API_KEY claude -p "score it"'

let dir: string
let home: string
let config: string

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "headless-"))
  home = join(dir, "home")
  config = join(dir, "config")
  await mkdir(join(config, "playground", "resume"), { recursive: true })
  await mkdir(join(config, "sessions"), { recursive: true })
  storeWith(join(config, "playground"), {}, { "sessions.aliases": OLD_NAMES })
  await writeFile(
    join(config, "sessions", "1.json"),
    JSON.stringify({ name: "dispatcher", sessionId: "s-dispatcher" }),
  )
  await writeFile(
    join(config, "sessions", "2.json"),
    JSON.stringify({ name: "worker-picked", sessionId: "s-picked" }),
  )
  await writeFile(
    join(config, "playground", "resume", "worker-picked.sh"),
    "# server: factory\n# account: picked@example.com\nexec scripts/spawn.sh resume worker-picked /x 1234\n",
  )
  await writeFile(
    join(config, "playground", "resume", "dispatcher.sh"),
    "exec scripts/spawn.sh resume dispatcher /x 1234 --account nd@example.com\n",
  )
  await writeFile(
    join(config, "sessions", "3.json"),
    JSON.stringify({ name: "worker-plain", sessionId: "s-plain" }),
  )
  await writeFile(
    join(config, "playground", "resume", "worker-plain.sh"),
    "# server: factory\nexec scripts/spawn.sh resume worker-plain /x 1234\n",
  )
  await writeFile(
    join(config, "sessions", "4.json"),
    JSON.stringify({ name: "worker-own", sessionId: "s-own" }),
  )
  await writeFile(
    join(config, "playground", "resume", "worker-own.sh"),
    "exec scripts/spawn.sh resume worker-own /x 1234 --account Own@Example.com\n",
  )
  await writeFile(
    join(config, ".claude.json"),
    JSON.stringify({ oauthAccount: { emailAddress: "own@example.com" } }),
  )
})

afterAll(async () => {
  await rm(dir, { force: true, recursive: true })
})

const input = (command: string, sessionId = "s-other") =>
  JSON.stringify({
    hook_event_name: "PreToolUse",
    session_id: sessionId,
    tool_input: { command },
    tool_name: "Bash",
  })
const worker = {
  CLAUDE_CONFIG_DIR: "/nonexistent",
  HOME: "/nonexistent",
  PLAYGROUND_ROLE: "worker",
}
const restored = () => ({
  CLAUDE_CONFIG_DIR: config,
  PLAYGROUND_DATA_DIR: join(config, "playground"),
  HOME: home,
})

describe("a factory session's headless claude that would bill this machine's login is refused, with the shape", () => {
  test.each([
    "claude -p 'score it'",
    "arr=($(claude -p hi))",
    "claude --print 'score it'",
    "claude --model claude-opus-5-5 -p hi",
    "cd /tmp && claude -p hi",
    "env -u ANTHROPIC_API_KEY claude -p hi",
    "OTHER=1 claude -p hi",
    "CLAUDE_CODE_OAUTH_TOKEN= claude -p hi",
    "bash -c 'claude -p hi'",
    "for i in 1 2; do claude -p hi; done",
    'CLAUDE_CODE_OAUTH_TOKEN="" claude -p hi',
    "export CLAUDE_CODE_OAUTH_TOKEN=; claude -p hi",
  ])("%s", async (command) => {
    const reason = await check(input(command), worker)
    expect(reason).toContain("no-headless-login hook refuses a headless claude")
    expect(reason).toContain('CLAUDE_CODE_OAUTH_TOKEN="$tk" PLAYGROUND_ROLE=worker env -u')
  })

  test("the shape names the session's own account from its resume record, and its role", async () => {
    const reason = await check(input("claude -p hi", "s-dispatcher"), restored())
    expect(reason).toContain("-a nd@example.com -w")
    expect(reason).toContain("PLAYGROUND_ROLE=dispatcher")
  })

  test("the shape names a login spawn.sh's usage gate picked, from the record's account line (PG-2137)", async () => {
    expect(await check(input("claude -p hi", "s-picked"), restored())).toContain(
      "-a picked@example.com -w",
    )
  })

  test("the shape reads the token from usage.keychainService, its default with no extensions", async () => {
    expect(KEYCHAIN_SERVICE).toBe(
      accountSettings.get(settingsFor([], "me"), "usage.keychainService"),
    )
    expect(await check(input("claude -p hi"), worker)).toContain(
      `find-generic-password -s ${KEYCHAIN_SERVICE} -a`,
    )
    const data = storeWith(join(dir, "data"), {}, { "usage.keychainService": "made-up-service" })
    expect(await check(input("claude -p hi"), { ...worker, PLAYGROUND_DATA_DIR: data })).toContain(
      "find-generic-password -s made-up-service -a",
    )
  })

  test("with no resume record, the account is left for the session to fill", async () => {
    expect(await check(input("claude -p hi"), worker)).toContain("-a <your --account> -w")
  })

  test("a session whose role is not in its environment must set it too", async () => {
    const command = 'tk=x; CLAUDE_CODE_OAUTH_TOKEN="$tk" claude -p hi'
    expect(await check(input(command, "s-dispatcher"), restored())).toContain(
      "does not set PLAYGROUND_ROLE",
    )
    expect(await check(input(command), worker)).toBeUndefined()
  })
})

describe("a headless claude that sets the token, or a command that only names one, runs", () => {
  test.each([
    SHAPE,
    `${CHECKED}; export CLAUDE_CODE_OAUTH_TOKEN="$tk"; claude -p hi`,
    `${CHECKED}\nCLAUDE_CODE_OAUTH_TOKEN=$tk claude -p hi`,
    `${CHECKED}; env CLAUDE_CODE_OAUTH_TOKEN="\${tk}" claude --print hi`,
    `${READ} && [ -n "$tk" ] || exit 1; CLAUDE_CODE_OAUTH_TOKEN="$tk" claude -p hi`,
    `cd /x && ${CHECKED}; CLAUDE_CODE_OAUTH_TOKEN="$tk" claude -p hi`,
    `${CHECKED}; for i in 1 2; do CLAUDE_CODE_OAUTH_TOKEN="$tk" claude -p "$i"; done`,
    'tk=x; CLAUDE_CODE_OAUTH_TOKEN="$tk" claude -p hi',
    "CLAUDE_CODE_OAUTH_TOKEN=x claude -p hi",
    'echo "claude -p hi"',
    "grep -n 'claude -p' scripts/spawn.sh",
    "cat > /tmp/x.sh <<'EOF'\nclaude -p hi\nEOF",
    "claude -n worker-x",
    "claude --resume abc",
    "claude --version",
  ])("%s", async (command) => {
    expect(await check(input(command), worker)).toBeUndefined()
  })

  test("a session outside the factory runs a bare headless claude", async () => {
    expect(
      await check(input("claude -p hi"), {
        CLAUDE_CONFIG_DIR: config,
        PLAYGROUND_DATA_DIR: join(config, "playground"),
        HOME: home,
      }),
    ).toBe(undefined)
  })

  test("another tool, or input it cannot read, runs", async () => {
    expect(
      await check(
        JSON.stringify({ tool_input: { file_path: "claude" }, tool_name: "Read" }),
        worker,
      ),
    ).toBeUndefined()
    expect(await check("not json", worker)).toBeUndefined()
  })
})

// a lookup that finds no item prints nothing, so the run went on with an empty token, which claude reads as none
describe("a token read with no check that stops the run on an empty one is refused, with the shape", () => {
  const RUN = 'CLAUDE_CODE_OAUTH_TOKEN="$tk" claude -p hi'
  test.each([
    ["no check", `${READ}; ${RUN}`],
    ["no check, chained", `${READ} && ${RUN}`],
    ["a variable the line never sets", RUN],
    [
      "a variable the line never sets, exported",
      'export CLAUDE_CODE_OAUTH_TOKEN="$tk"; claude -p hi',
    ],
    ["the lookup in the prefix", 'CLAUDE_CODE_OAUTH_TOKEN="$(security x)" claude -p hi'],
    ["a check after the run", `${READ}; ${RUN}; [ -n "$tk" ] || exit 1`],
    ["a check before the lookup", `[ -n "$tk" ] || exit 1; ${READ}; ${RUN}`],
    ["a check of another variable", `${READ}; [ -n "$other" ] || exit 1; ${RUN}`],
    ["a check that stops nothing", `${READ}; [ -n "$tk" ] || echo empty; ${RUN}`],
    ["a check whose exit runs in the background", `${READ}; [ -n "$tk" ] || exit 1 & ${RUN}`],
    ["a check whose exit runs in a pipe", `${READ}; [ -n "$tk" ] || exit 1 | cat; ${RUN}`],
    ["a check in a subshell", `${READ}; ([ -n "$tk" ] || exit 1); ${RUN}`],
    ["a check in a branch", `${READ}; if false; then [ -n "$tk" ] || exit 1; fi; ${RUN}`],
    ["a check an || skips", `${READ}; true || [ -n "$tk" ] || exit 1; ${RUN}`],
    ["an unquoted check, which an empty value passes", `${READ}; [ -n $tk ] || exit 1; ${RUN}`],
    ["a second lookup after the check", `${CHECKED}; ${READ}; ${RUN}`],
    [
      "an export before the lookup",
      `export CLAUDE_CODE_OAUTH_TOKEN="$tk"; ${CHECKED}; claude -p hi`,
    ],
    ["a token set and not exported", `${CHECKED}; CLAUDE_CODE_OAUTH_TOKEN="$tk"; claude -p hi`],
    [
      "a lookup into the token's own variable, checked and not exported",
      'CLAUDE_CODE_OAUTH_TOKEN="$(security x)"; [ -n "$CLAUDE_CODE_OAUTH_TOKEN" ] || exit 1; claude -p hi',
    ],
  ])("%s", async (_name, command) => {
    expect(await check(input(command), worker)).toContain('[ -n "$tk" ] || exit 1; CLAUDE_CODE')
  })
})

describe("on Linux, a run with no token by a session on the machine's own login bills the right account", () => {
  const env = () => ({ ...restored(), PLAYGROUND_ROLE: "worker" })
  const on = (platform: NodeJS.Platform, command: string, session: string) =>
    check(input(command, session), env(), platform)

  test.each([
    ["a record that names no account", "s-plain"],
    ["a record that names the machine's login, in any case", "s-own"],
  ])("passes with %s, and stays refused on macOS", async (_name, session) => {
    expect(await on("linux", "claude -p hi", session)).toBeUndefined()
    expect(await on("linux", "timeout 600 claude -p hi", session)).toBeUndefined()
    expect(
      await on("linux", "cd /x && claude -p hi < /dev/null | tee out", session),
    ).toBeUndefined()
    expect(await on("darwin", "claude -p hi", session)).toContain("no-headless-login hook refuses")
  })

  test.each([
    ["another account, by --account", "s-dispatcher"],
    ["another account, by the account line", "s-picked"],
    ["no record", "s-other"],
  ])("refused with %s", async (_name, session) => {
    expect(await on("linux", "claude -p hi", session)).toContain("no-headless-login hook refuses")
  })

  test.each([
    ["an empty token", "CLAUDE_CODE_OAUTH_TOKEN= claude -p hi"],
    ["a token read with no check", `${READ}; CLAUDE_CODE_OAUTH_TOKEN="$tk" claude -p hi`],
    ["another config folder", "CLAUDE_CONFIG_DIR=/x claude -p hi"],
    ["another home", "export HOME=/x; claude -p hi"],
    ["an API key", "ANTHROPIC_API_KEY=x claude -p hi"],
    ["another user", "sudo -u other claude -p hi"],
    ["another user, by the wrapper's path", "/usr/bin/sudo -u other claude -p hi"],
    ["another user, by doas's path", "/usr/bin/doas -u other claude -p hi"],
    ["an emptied environment", "env -i claude -p hi"],
    ["an emptied environment, by env's path", "/usr/bin/env -i claude -p hi"],
    ["an environment file read with every name exported", "set -a; . ./.env; set +a; claude -p hi"],
    ["an environment file sourced", "source ./env.sh; claude -p hi"],
    ["an export of names the hook cannot read", "export $(cat .env); claude -p hi"],
    ["text the line evaluates", 'eval "$x"; claude -p hi'],
    ["another shell, whose environment the hook does not follow", "bash -c 'claude -p hi'"],
  ])("refused on the machine's own login with %s", async (_name, command) => {
    expect(await on("linux", command, "s-own")).toContain("no-headless-login hook refuses")
  })

  test("a session whose role is not in its environment must still set it", async () => {
    expect(await check(input("claude -p hi", "s-own"), restored(), "linux")).toContain(
      "does not set PLAYGROUND_ROLE",
    )
  })
})

// dispatcher's headless Slack post sent a url-only link on 23 Oct and no-bare-slack-link passed it, since the run had no role.
describe("a headless run started in the refusal's shape carries its parent's role to the hooks", () => {
  const post = JSON.stringify({
    hook_event_name: "PreToolUse",
    session_id: "s-headless",
    tool_input: {
      blocks: [
        {
          elements: [
            {
              elements: [{ type: "link", url: "https://github.com/acme/app/pull/12" }],
              type: "rich_text_section",
            },
          ],
          type: "rich_text",
        },
      ],
      channel: "C0EXAMPLE02",
      text: "Please review",
    },
    tool_name: "mcp__slack-shared__chat_post_message",
  })

  // Runs a command under a fake claude and a fake security whose script the caller gives, the fake claude saving the role it was started with.
  async function headlessRun(command: string, security: string) {
    const bin = await mkdtemp(join(dir, "bin-"))
    const saved = join(bin, "role")
    await writeFile(join(bin, "security"), `#!/bin/sh\n${security}\n`)
    await writeFile(join(bin, "claude"), `#!/bin/sh\nprintf '%s' "$PLAYGROUND_ROLE" > ${saved}\n`)
    await chmod(join(bin, "security"), 0o755)
    await chmod(join(bin, "claude"), 0o755)
    const proc = Bun.spawn(["bash", "-c", command], {
      env: { HOME: home, PATH: `${bin}:/usr/bin:/bin` },
    })
    return { code: await proc.exited, saved: Bun.file(saved) }
  }

  async function headlessRole(command: string): Promise<string> {
    const { code, saved } = await headlessRun(command, "echo fake-token")
    expect(code).toBe(0)
    return saved.text()
  }

  const shapeOf = (reason = "") =>
    reason
      .slice(reason.indexOf("Run it as: ") + "Run it as: ".length)
      .replace("claude -p ...", "claude -p 'post it'")

  // the secret store on Linux exits 44 for an item it does not hold
  test("on Linux, a missing stored item never reaches claude: the lookup alone is refused, and the shape stops", async () => {
    const reason = await check(
      input(`${READ}; CLAUDE_CODE_OAUTH_TOKEN="$tk" claude -p 'post it'`, "s-dispatcher"),
      { ...restored(), PLAYGROUND_ROLE: "worker" },
      "linux",
    )
    expect(reason).toContain("playground accounts")
    const { code, saved } = await headlessRun(shapeOf(reason), "exit 44")
    expect(code).toBe(1)
    expect(await saved.exists()).toBe(false)
  })

  async function slackHook(role: string): Promise<[number, string]> {
    const env = Object.fromEntries(
      Object.entries(process.env).filter(([k]) => k !== "PLAYGROUND_ROLE"),
    )
    const proc = Bun.spawn(["bun", "--no-env-file", slackLink], {
      env: {
        ...env,
        CLAUDE_CONFIG_DIR: config,
        PLAYGROUND_DATA_DIR: join(config, "playground"),
        ...(role ? { PLAYGROUND_ROLE: role } : {}),
      },
      stderr: "pipe",
      stdin: new Blob([post]),
    })
    return [await proc.exited, await new Response(proc.stderr).text()]
  }

  test("a url-only link from a run in the shape is refused by no-bare-slack-link", async () => {
    const reason = await check(input("claude -p 'post it'", "s-dispatcher"), restored())
    const role = await headlessRole(shapeOf(reason))
    expect(role).toBe("dispatcher")
    const [code, stderr] = await slackHook(role)
    expect(code).toBe(2)
    expect(stderr).toContain("no-bare-slack-link hook refused")
  })

  test("the same post from a run with no role passes, as before", async () => {
    const role = await headlessRole("claude -p 'post it'")
    expect(role).toBe("")
    expect((await slackHook(role))[0]).toBe(0)
  })
})

test("the script exits 2 with the reason on stderr", async () => {
  const proc = Bun.spawn(["bun", "--no-env-file", script], {
    env: { ...process.env, ...worker },
    stderr: "pipe",
    stdin: new Blob([input("claude -p hi")]),
  })
  expect(await proc.exited).toBe(2)
  expect(await new Response(proc.stderr).text()).toContain("no-headless-login hook refuses")
})
