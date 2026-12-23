import { afterAll, describe, expect, test } from "bun:test"
import {
  closeSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { check } from "../../../scripts/hooks/no-headed-browser"

const HOME = "/nonexistent-home"

const bash = (command: string, environment: Record<string, string> = {}) =>
  check(
    JSON.stringify({
      cwd: "/tmp",
      hook_event_name: "PreToolUse",
      tool_input: { command },
      tool_name: "Bash",
    }),
    { HOME, ...environment },
  )

const HEADED = "it opens a headed browser window"
const UNREAD = "it cannot read"
const EXTENSION = 'an extension session with no "--headless=new" in its last --args'

// Each refused form, fed to check() as data alone, with the words its reason names.
const REFUSED: [string, string, string][] = [
  ["agent-browser --headed open https://example.com", HEADED, "(--headed)"],
  ["agent-browser open --headed https://example.com", HEADED, "(--headed)"],
  ["agent-browser --headed true open https://example.com", HEADED, "(--headed)"],
  ["agent-browser --headed=true open https://example.com", HEADED, "(--headed=true)"],
  [
    "AGENT_BROWSER_HEADED=1 agent-browser open https://example.com",
    HEADED,
    "AGENT_BROWSER_HEADED=1",
  ],
  [
    "AGENT_BROWSER_HEADED=true agent-browser open https://example.com",
    HEADED,
    "AGENT_BROWSER_HEADED=true",
  ],
  [
    "AGENT_BROWSER_HEADED=yes agent-browser open https://example.com",
    HEADED,
    "AGENT_BROWSER_HEADED=yes",
  ],
  [
    "env AGENT_BROWSER_HEADED=1 agent-browser open https://example.com",
    HEADED,
    "AGENT_BROWSER_HEADED=1",
  ],
  [
    "export AGENT_BROWSER_HEADED=1; agent-browser open https://example.com",
    HEADED,
    "AGENT_BROWSER_HEADED=1",
  ],
  [
    "export AGENT_BROWSER_HEADED=1 && agent-browser open https://example.com",
    HEADED,
    "AGENT_BROWSER_HEADED=1",
  ],
  ["npx agent-browser --headed open https://example.com", HEADED, "(--headed)"],
  ["npx -y agent-browser@0.43.0 --headed open https://example.com", HEADED, "(--headed)"],
  ["bunx agent-browser --headed open https://example.com", HEADED, "(--headed)"],
  // agent-browser lowercases AGENT_BROWSER_HEADED and never trims it, so a padded off value is headed (flags.rs env_var_is_truthy, v0.43.0)
  [
    'AGENT_BROWSER_HEADED=" 0" agent-browser open https://example.com',
    HEADED,
    "AGENT_BROWSER_HEADED= 0",
  ],
  [
    'AGENT_BROWSER_HEADED="false " agent-browser open https://example.com',
    HEADED,
    "AGENT_BROWSER_HEADED=false ",
  ],
  [
    "AGENT_BROWSER_HEADED=$'0\\n' agent-browser open https://example.com",
    HEADED,
    "AGENT_BROWSER_HEADED=0",
  ],
  [
    "AGENT_BROWSER_HEADED=' ' agent-browser open https://example.com",
    HEADED,
    "AGENT_BROWSER_HEADED= ",
  ],
  // agent-browser splits --args on a comma only before spaces or tabs and --, so another blank there keeps one launch arg (flags.rs split_launch_args, v0.43.0)
  [
    "agent-browser --extension /tmp/ext --args $'--mute-audio,\\v--headless=new' open about:blank",
    HEADED,
    EXTENSION,
  ],
  [
    "agent-browser --extension /tmp/ext --args $'--mute-audio,\\f--headless=new' open about:blank",
    HEADED,
    EXTENSION,
  ],
  [
    'agent-browser --extension /tmp/ext --args "--mute-audio,\u00a0--headless=new" open about:blank',
    HEADED,
    EXTENSION,
  ],
  [
    "AGENT_BROWSER_EXTENSIONS=/tmp/ext AGENT_BROWSER_ARGS=$'--mute-audio,\\v--headless=new' agent-browser open about:blank",
    HEADED,
    EXTENSION,
  ],
  ["playwright test --headed", HEADED, "(--headed)"],
  ["npx playwright test --headed", HEADED, "(--headed)"],
  ["bunx playwright test tests/e2e --headed", HEADED, "(--headed)"],
  ["bun x playwright test --headed", HEADED, "(--headed)"],
  ["find . -name x -exec agent-browser --headed open {} \\;", HEADED, "(--headed)"],
  ["find . -execdir agent-browser --headed open {} +", HEADED, "(--headed)"],
  ["find . -ok playwright test --headed {} \\;", HEADED, "(--headed)"],
  ["find . -okdir agent-browser --extension /tmp/ext open {} \\;", HEADED, EXTENSION],
  [
    "AGENT_BROWSER_HEADED=1 find . -exec agent-browser open {} \\;",
    HEADED,
    "AGENT_BROWSER_HEADED=1",
  ],
  [
    "AGENT_BROWSER_HEADED=1 ~/.playground/ops/run-slot.sh me -- agent-browser open https://example.com",
    HEADED,
    "AGENT_BROWSER_HEADED=1",
  ],
  ["/usr/local/bin/agent-browser --headed open https://example.com", HEADED, "(--headed)"],
  ["bash -c 'agent-browser --headed open https://example.com'", HEADED, "(--headed)"],
  ['sh -c "agent-browser --headed open https://example.com"', HEADED, "(--headed)"],
  ["eval 'agent-browser --headed open https://example.com'", HEADED, "(--headed)"],
  [
    "~/.playground/ops/run-slot.sh me -- agent-browser --headed open https://example.com",
    HEADED,
    "(--headed)",
  ],
  ["agent-browser --extension /tmp/ext open about:blank", HEADED, EXTENSION],
  ["agent-browser --extension=/tmp/ext open about:blank", HEADED, EXTENSION],
  ["agent-browser --extension /tmp/ext --args --mute-audio open about:blank", HEADED, EXTENSION],
  [
    'agent-browser --extension /tmp/ext --args "--headless=new" --args "--mute-audio" open about:blank',
    HEADED,
    EXTENSION,
  ],
  ["AGENT_BROWSER_EXTENSIONS=/tmp/ext agent-browser open about:blank", HEADED, EXTENSION],
  // a variable the line sets once at its top level reads as its value (steady.ts)
  ["F=--headed; agent-browser $F open https://example.com", HEADED, "(--headed)"],
  [
    'A=--mute-audio; agent-browser --extension /tmp/ext --args "$A" open about:blank',
    HEADED,
    EXTENSION,
  ],
  ["S=--headed; find . -exec agent-browser $S open {} \\;", HEADED, "(--headed)"],
  [
    "for s in a b; do agent-browser --session $s open https://example.com; done",
    UNREAD,
    "a word built from",
  ],
  ["agent-browser $FLAG open https://example.com", UNREAD, "a word built from"],
  ['agent-browser "$(echo --headed)" open https://example.com', UNREAD, "a word built from"],
  [
    "X=$(cat f); AGENT_BROWSER_HEADED=$X agent-browser open https://example.com",
    UNREAD,
    "AGENT_BROWSER_HEADED",
  ],
  ["echo --headed | xargs agent-browser open", UNREAD, "the words xargs appends"],
  ["$B --headed open https://example.com # agent-browser", UNREAD, "the program it runs"],
]

// The headless forms and the calls that only name agent-browser, each of which runs.
const PASSES = [
  "agent-browser open https://example.com",
  "agent-browser --session me open http://x.localhost",
  "agent-browser --session me close",
  'agent-browser --extension /tmp/ext --args "--window-size=1280,720,--headless=new" open about:blank',
  "S=me; agent-browser --session $S open https://example.com",
  'S=/tmp/shots; agent-browser screenshot "$S/before.png"',
  'A=--headless=new; agent-browser --extension /tmp/ext --args "$A" open about:blank',
  "playwright test",
  "find . -name '*.png' -exec ls {} \\;",
  "find . -name '*.html' -exec agent-browser open {} \\;",
  "npx playwright test tests/e2e",
  "agent-browser screenshot $HOME/shot.png",
  "agent-browser --headed false open https://example.com",
  "agent-browser --headed=false open https://example.com",
  "AGENT_BROWSER_HEADED=0 agent-browser open https://example.com",
  "AGENT_BROWSER_HEADED=false agent-browser open https://example.com",
  "AGENT_BROWSER_HEADED= agent-browser open https://example.com",
  'agent-browser --session me --extension /tmp/ext --args "--headless=new" open about:blank',
  'agent-browser --extension /tmp/ext --args "--headless=new,--mute-audio" open about:blank',
  "AGENT_BROWSER_EXTENSIONS=/tmp/ext AGENT_BROWSER_ARGS=--headless=new agent-browser open about:blank",
  'git commit -m "agent-browser --headed is refused"',
  "gh pr comment 1 --body 'agent-browser --headed is refused'",
  "ls -la",
]

describe("no-headed-browser", () => {
  test.each(REFUSED)("refuses %s", async (command, kind, names) => {
    const reason = await bash(command)
    expect(reason).toContain(kind)
    expect(reason).toContain(names)
  })

  test("its reason names the owner's route and the headless fix", async () => {
    const reason = await bash("agent-browser --headed open https://example.com")
    expect(reason).toContain("tell your lead, who asks the owner with an Inbox decision")
    expect(reason).toContain("with the ! prefix")
    expect(reason).toContain('--args "--headless=new"')
  })

  test.each(PASSES)("passes %s", async (command) => {
    expect(await bash(command)).toBeUndefined()
  })

  test("refuses every agent-browser call while the session's own environment sets AGENT_BROWSER_HEADED", async () => {
    const reason = await bash("agent-browser open https://example.com", {
      AGENT_BROWSER_HEADED: "1",
    })
    expect(reason).toContain("AGENT_BROWSER_HEADED=1")
  })

  test("refuses an inherited AGENT_BROWSER_HEADED padded around an off value", async () => {
    const reason = await bash("agent-browser open https://example.com", {
      AGENT_BROWSER_HEADED: " 0",
    })
    expect(reason).toContain("AGENT_BROWSER_HEADED= 0")
  })

  test("passes a call that empties an inherited AGENT_BROWSER_HEADED", async () => {
    const reason = await bash("AGENT_BROWSER_HEADED= agent-browser open https://example.com", {
      AGENT_BROWSER_HEADED: "1",
    })
    expect(reason).toBeUndefined()
  })

  test("passes an inherited AGENT_BROWSER_HEADED=0", async () => {
    expect(
      await bash("agent-browser open https://example.com", { AGENT_BROWSER_HEADED: "0" }),
    ).toBeUndefined()
  })

  test("passes a call that is not Bash, or holds no command", async () => {
    expect(
      await check(JSON.stringify({ tool_input: { file_path: "/x" }, tool_name: "Read" })),
    ).toBeUndefined()
    expect(await check("not json")).toBeUndefined()
  })
})

describe("a URL read from a file", () => {
  const dir = mkdtempSync(join(tmpdir(), "no-headed-browser-"))
  afterAll(() => rmSync(dir, { force: true, recursive: true }))
  const file = (name: string, text: string) => {
    writeFileSync(join(dir, name), text)
    return join(dir, name)
  }
  const url = file("url", "https://example.com/a?b=c\n")
  const flag = file("headed", "--headed\n")
  const open = `agent-browser open "$(cat ${url})"`
  const link = (name: string, target: string) => {
    symlinkSync(target, join(dir, name))
    return join(dir, name)
  }
  mkdirSync(join(dir, "folder"))
  const fd = openSync(url, "r")
  afterAll(() => closeSync(fd))

  test.each([
    ["quoted", `agent-browser open "$(cat ${url})"`],
    ["behind a session", `agent-browser --session me open "$(cat ${url})"`],
    ["in a slot", `~/.playground/ops/run-slot.sh me -- agent-browser open "$(cat ${url})"`],
    [
      "in a slot, behind a session",
      `~/.playground/ops/run-slot.sh me -- agent-browser --session me open "$(cat ${url})"`,
    ],
    ["with a line break after it", `agent-browser open "$(cat ${url})"\n`],
  ])("opens when the file holds one URL on one line: %s", async (_name, command) => {
    expect(await bash(command)).toBeUndefined()
  })

  test.each([
    ["a flag", `agent-browser open "$(cat ${file("flag", "--headed\n")})"`],
    ["two lines", `agent-browser open "$(cat ${file("two", "https://example.com\n--headed\n")})"`],
    ["two words", `agent-browser open $(cat ${file("words", "https://example.com --headed")})`],
    ["another scheme", `agent-browser open "$(cat ${file("scheme", "file:///etc/hosts")})"`],
    ["no file", `agent-browser open "$(cat ${dir}/missing)"`],
    ["a relative path", 'agent-browser open "$(cat url)"'],
    ["a path under /proc", `agent-browser open "$(cat /proc/self/root${url})"`],
    ["a path under /dev", `agent-browser open "$(cat /dev/fd/${fd})"`],
    [
      "a link to one under /proc",
      `agent-browser open "$(cat ${link("root", "/proc/self/root")}${url})"`,
    ],
    ["a link to one under /dev", `agent-browser open "$(cat ${link("fd", "/dev/fd")}/${fd})"`],
    ["a link to a file", `agent-browser open "$(cat ${link("linked", url)})"`],
    ["a folder", `agent-browser open "$(cat ${dir}/folder)"`],
    ["a session that holds two dots", `agent-browser --session a..b open "$(cat ${url})"`],
    ["a quoted session", `agent-browser --session 'me' open "$(cat ${url})"`],
    ["a backslash in the path", `agent-browser open "$(cat ${dir}/\\url)"`],
    ["a path that climbs", `agent-browser open "$(cat ${dir}/folder/../url)"`],
    ["a file the line writes first", `echo --headed > ${url}; agent-browser open "$(cat ${url})"`],
    ["a program that prints the path", `agent-browser open "$(head -1 ${url})"`],
    ["a file the line copies over", `cp ${dir}/flag ${url}; agent-browser open "$(cat ${url})"`],
    [
      "a file its own assignment writes",
      `A=$(cp ${dir}/flag ${url}) agent-browser open "$(cat ${url})"`,
    ],
    ["a program that shares cat's name", `./cat; agent-browser open "$(cat ${url})"`],
    ["one in another folder", `/tmp/x/cat; agent-browser open "$(cat ${url})"`],
    ["a copy beside it", `agent-browser open "$(cat ${url})" & cp ${dir}/flag ${url}`],
    ["a copy it is piped into", `agent-browser open "$(cat ${url})" | cp ${dir}/flag ${url}`],
    ["a copy beside its group", `{ agent-browser open "$(cat ${url})"; } & cp ${dir}/flag ${url}`],
    ["a copy beside its subshell", `(agent-browser open "$(cat ${url})") & cp ${dir}/flag ${url}`],
    ["a copy in its group's redirect", `{ ${open}; } > "$(cp ${flag} ${url}; echo /dev/null)"`],
    ["one in its subshell's redirect", `(${open}) > "$(cp ${flag} ${url}; echo /dev/null)"`],
    ["one in its group's input", `{ ${open}; } < "$(cp ${flag} ${url}; echo /dev/null)"`],
    ["a function called after a copy", `function f { ${open}\n}\ncp ${flag} ${url}\nf`],
    [
      "an unquoted read the shell splits",
      `IFS=/; agent-browser open $(cat ${file("split", "http://localhost:3000/--headed")})`,
    ],
    ["the unquoted read alone", `agent-browser open $(cat ${url})`],
    ["zsh's path array", `path=/tmp/x; ${open}`],
    ["zsh's commands array", `commands=(cat /tmp/x); ${open}`],
    ["zsh's functions array", `functions=(cat 'print -- --headed'); ${open}`],
    ["bash's table of commands", `BASH_CMDS=([cat]=/tmp/x); ${open}`],
    ["a glob in the path", `agent-browser open "$(cat ${file("u[1]", "https://example.com")})"`],
    ["a brace in the path", `agent-browser open "$(cat ${dir}/{url,flag})"`],
    ["any assignment before it", `S=me; ${open}`],
    ["a cat before it", `cat ${url}; ${open}`],
    ["a command after it", `${open}; ls`],
    ["a redirect on it", `${open} > /dev/null`],
    ["another flag", `agent-browser --json open "$(cat ${url})"`],
    ["a session that is a flag", `agent-browser --session --headed open "$(cat ${url})"`],
    ["a run-slot of another folder", `/tmp/x/run-slot.sh me -- ${open}`],
    ["a runner before it", `npx ${open}`],
    ["a comment after it", `${open} # x`],
    ["a PATH the line sets", `PATH=/tmp/x; agent-browser open "$(cat ${url})"`],
    ["a session's name", `agent-browser --session "$(cat ${url})" open x`],
    ["a script to run", `agent-browser eval "$(cat ${url})"`],
    ["the subcommand", `agent-browser "$(cat ${url})"`],
    ["playwright", `playwright test "$(cat ${url})"`],
    ["playwright's open", `playwright open "$(cat ${url})"`],
    ["the shell's own read", `agent-browser open "$(< ${url})"`],
    ["a URL with the text joined on", `agent-browser open "https://a.test/?u=$(cat ${url})"`],
  ])("stays refused for %s", async (_name, command) => {
    expect(await bash(command)).toContain(UNREAD)
  })

  test("a refusal names the one line that opens", async () => {
    expect(await bash(`S=me; ${open}`)).toContain('agent-browser open "$(cat /absolute/path)"')
  })

  test("frees no headed window", async () => {
    expect(await bash(`agent-browser --headed open "$(cat ${url})"`)).toContain(UNREAD)
    expect(await bash(open, { AGENT_BROWSER_HEADED: "1" })).toContain(HEADED)
    expect(await bash(open, { AGENT_BROWSER_EXTENSIONS: "/x" })).toContain(EXTENSION)
  })
})
