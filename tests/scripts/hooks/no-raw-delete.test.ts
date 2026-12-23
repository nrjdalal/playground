import { describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { homedir, tmpdir } from "node:os"
import { join } from "node:path"

import { boxEnv } from "../../../packages/scripts/src/box-env"
import { check } from "../../../scripts/hooks/no-raw-delete"
import { NEVER_MADE } from "./fixtures/refused-forms"

// Every form here is data passed to check(); none runs. Refused rows live in fixtures/refused-forms/, one file a source.
const SESSION = "0a1b2c3d-4e5f-6789-abcd-ef0123456789"
const SCRATCH = `/private/tmp/claude-501/-Users-x-playground/${SESSION}/scratchpad`
const WORKTREE = join(homedir(), "x", ".claude", "worktrees", "y")

const input = (command: string, extra: Record<string, unknown> = {}, cwd = WORKTREE) =>
  JSON.stringify({
    cwd,
    hook_event_name: "PreToolUse",
    session_id: SESSION,
    tool_input: { command },
    tool_name: "Bash",
    ...extra,
  })

describe("a delete the hook lets run", () => {
  test.each([
    "rm notes.txt",
    "rm -f a.log b.log",
    `rm ${WORKTREE}/web/next/.env.local`,
    `rm ${SCRATCH}/probe.ts`,
    `rm -f ${SCRATCH.replace("/private", "")}/out.json`,
    "rm -- -odd-name",
    "rmdir empty",
    "docker rm -fv playground-y-db",
    'docker rm -fv "$CID"',
    "bun rm left-pad",
    "git rm --cached notes.txt",
    "rm *.log",
    "git clean --dry-run -dx",
    "rsync -a src/ dst/",
    "~/.playground/ops/run-slot.sh me -- rm notes.txt",
    "~/.playground/ops/run-slot.sh me -- bun run test",
    'C="rm notes.txt"; $C',
    "W=me; ~/.playground/ops/run-slot.sh $W -- bun run test",
    "git clean -f",
    "git clean -n -d",
    "git clean -ndx",
    `git worktree remove ${WORKTREE}`,
    "chmod -R u+w web",
    "chmod -w notes.txt",
    "echo 'rm -rf x'",
    "grep -n 'rm -rf' scripts/hooks/README.md",
    `git grep -n -E "rm -r[f]?|rm -fr|worktree remove" -- '*.md'`,
    `git commit -m "docs: name rm -rf in words"`,
    "git -c alias.st=status st",
    "sed -i '' 's|rm -rf a|rm -rf b|' notes.txt",
    `bun scripts/roster.ts report ops "shipped; rm incident contained"`,
    `python3 -c "print('rm -rf x')"`,
    "ls -la",
    "rm --help",
    "while gh pr checks 1 >/dev/null 2>&1; [ $? -eq 8 ]; do sleep 120; done",
    '[ -n "$R" ] && [ -f $R/x ] && echo ok',
    "$T git clone -q $S/mirror.git $S/home",
    "$R/scripts/spawn.sh column reviewer $W --pr 1",
    "gh pr checks $N -R owner/repo",
    "'/bin/r?' -rf sub",
    // #2244's controls: a glob used only as an argument, a glob that matches no file, an array the reader resolves, and an array the reader cannot read in a call that names no delete
    "ls /bin/r?",
    "/no/such/folder/r? notes.txt",
    'A=(rm notes.txt); "${A[@]}"',
    'A=(echo hi); A+=(there); "${A[@]}"',
    // #2259's controls: a commit subject holding (…), a brace list or a subshell used only as an argument or a group, code with braces and parens a spaced word holds, and a commit scope read as a line after a cd into a folder that is gone
    "git commit -m 'fix(PG-1): rm (a|b) files'",
    'git commit -m "fix(#12): rm stale files"',
    "mkdir -p /tmp/zz/{a,b}",
    "(cd /tmp && ls)",
    `agent-browser eval 'JSON.stringify({rm: f("(a: b)"), h: g()})'`,
    `agent-browser eval "x.match(/rm[^a]{0,90}|y[^a]{0,60}/g)"`,
    `cd /no/such/folder; ~/.playground/ops/run-slot.sh w -- git commit -m "docs(PG-1): rm help"`,
    `~/.playground/ops/run-slot.sh me -- git commit -m "fix(PG-1): playground rm moves a file" -m "a (b) c"`,
    'rmdir "${S:?}/${m:?}"',
    "mv web/next/.next .turbo /tmp/claude-501/p/s/scratchpad/cold-1/",
    "playground rm sub/old",
    "playground rm --worktree .claude/worktrees/old",
    "fd . src --exec=echo",
    "rsync -a --delay-updates src/ dst/",
    "npx -y @scope/tool@1 build",
    "shred notes.txt",
    "tar -czf out.tgz src",
    "fd -tx . bin",
    "fd -Hx echo",
    "fd -te -x echo",
    "at -l",
    "echo 'ls' | at now",
    'c="ls -la"; $c',
    'c="rm -rf x"; "$c"',
    "git diff | delta",
    "redis-cli del lock",
    "docker exec playground-x-redis redis-cli del k",
    "bun add -d del-cli",
    "sudo -s <<< 'ls'",
    "su <<< 'echo hi'",
    "sudo su <<'EOF'\nls -la\nEOF",
    'sudo -s <<< "ls $NO_SUCH_VAR_1146"',
    'su <<< "echo $(curl -s example.com)"',
    'sudo -s < "$NO_SUCH_VAR_1146"',
    "{ bash; } <<< 'ls -la'",
    "bash 3<<< 'ls' <&3",
    'bash <<< "$(echo ls)"',
    'S=ls; bash <<< "$S"',
    "pkexec <<< 'ls'",
    "echo ls | pkexec su",
    "{ echo ls | bash; } <<< 'rm -rf x'",
    // #2136's controls: a program word the reader resolves, and an expansion used only as an argument
    'A=(echo hi); "${A[@]}"',
    "S='echo hi'; eval \"$S\"",
    "S='ls -la'; sh -c \"$S\"",
    "for c in echo; do $c hi; done",
    'cat "$F"',
  ])("%s", async (command) => {
    expect(await check(input(command))).toBeUndefined()
  })

  // bun run runs the nearest package.json's script of that name in place of a program, from a subfolder too (#2397)
  test("bun run del, where the package.json above the folder names a del script", async () => {
    const root = mkdtempSync(join(tmpdir(), "raw-delete-script-"))
    mkdirSync(join(root, "sub"))
    writeFileSync(join(root, "package.json"), JSON.stringify({ scripts: { del: "echo del" } }))
    expect(await check(input("bun run del", {}, root))).toBeUndefined()
    expect(await check(input("bun run del", {}, join(root, "sub")))).toBeUndefined()
    expect(await check(input(`bun run --cwd ${root} del`, {}, tmpdir()))).toBeUndefined()
  })

  // a runner's folder option is a folder, never a program word, even in a variable (#2397's 7-day replay)
  test("bunx's --cwd in a variable, before files under it", async () => {
    const w = join(tmpdir(), "raw-delete-w")
    expect(
      await check(input(`W=${w}; bunx --cwd $W oxfmt $W/tests/a.test.ts $W/b.ts`)),
    ).toBeUndefined()
  })
})

describe("a delete the hook refuses, naming playground rm", () => {
  test.each<[string, string, string]>([
    [`a recursive rm in the session's own scratchpad`, `rm -rf ${SCRATCH}/clone`, WORKTREE],
    [
      `a plain rm in another session's scratchpad`,
      `rm ${SCRATCH.replace(SESSION, "other")}/x`,
      WORKTREE,
    ],
    [`a plain rm through .. out of the worktree`, "rm ../../../../.zshrc", WORKTREE],
    [`a plain rm of the worktree from outside it`, `rm ${WORKTREE}/x`, homedir()],
    [`a plain rm with a word it cannot read`, 'rm "$F"', WORKTREE],
  ])("%s", async (_, command, cwd) => {
    const reason = await check(input(command, {}, cwd))
    expect(reason).toContain("no-raw-delete hook ")
    expect(reason).toContain("playground rm")
  })

  test.each<[string, string, string]>([
    [
      "an absolute path in the data folder's scratchpad",
      `rm ${join(homedir(), ".playground", "scratchpad", "me", "probe.txt")}`,
      WORKTREE,
    ],
    [
      "a relative path after a cd into it",
      "rm probe.txt",
      join(homedir(), ".playground", "scratchpad", "me"),
    ],
  ])("a plain rm of %s names both scratchpads and the trash", async (_, command, cwd) => {
    const reason = await check(input(command, {}, cwd))
    expect(reason).toContain(
      "outside your own worktree and Claude Code's session scratchpad under /tmp/claude-<uid>/",
    )
    expect(reason).toContain("scratchpad/<name>/ goes to the trash with playground rm <path>")
    expect(reason).not.toContain("or scratchpad, with no -r")
  })

  test("a forced worktree removal is pointed at playground rm --worktree", async () => {
    expect(await check(input(`git worktree remove --force ${WORKTREE}`))).toContain(
      "Remove a worktree with playground rm --worktree <path>",
    )
  })

  test("a tree over the trash's limit is pointed at the cleanup and a reinstall", async () => {
    const reason = await check(input("rm -rf node_modules"))
    expect(reason).toContain("leave a bigger tree or a scratch folder in place")
    expect(reason).toContain("bun install rebuild a node_modules in place")
  })

  test("a command built from a value it cannot read, in a call that names a delete, is told the ways out", async () => {
    const reason = await check(input(`A=(echo -rf ${NEVER_MADE}); A[0]=rm; "\${A[@]}"`))
    expect(reason).toContain("a command built from a value it cannot read")
    expect(reason).toContain(
      "One of these: write the program and its words out in the call; use Edit or Write for a file of your own; run the script as a call of its own; or report the refusal to your lead.",
    )
  })

  test("the script refused beside a named delete runs as a call of its own, and one that names the delete itself stays refused", async () => {
    const script = 'A=(bun test); A+=(x); "${A[@]}"'
    expect(await check(input(`rm notes.txt; ${script}`))).toContain(
      "a command built from a value it cannot read",
    )
    expect(await check(input(script))).toBeUndefined()
    expect(await check(input(`A=(echo -rf ${NEVER_MADE}); A[0]=rm; "\${A[@]}"`))).toContain(
      "a command built from a value it cannot read",
    )
  })

  test("a word it cannot read is named by its variable", async () => {
    expect(await check(input('rm "$F"'))).toContain("a word the hook cannot read ($F)")
  })

  test("a sub-agent's call, marked by agent_id and agent_type, is refused as the main session's is", async () => {
    const command = `screen -dm sh -c 'rm -rf ${NEVER_MADE}'`
    const main = await check(input(command))
    const sub = await check(input(command, { agent_id: "a1b2c3", agent_type: "general-purpose" }))
    expect(main).toContain("no-raw-delete hook ")
    expect(sub).toBe(main)
  })

  test("an input it cannot parse that reads as a delete is refused", async () => {
    expect(await check(`{"tool_name":"Bash","tool_input":{"command":"rm -rf x"`)).toContain(
      "no-raw-delete hook ",
    )
    expect(await check("not json")).toBeUndefined()
  })
})

// a worker read the 5,000-file cap as its own scratchpad's too and left a 1.0 GB clone for its lead, whose Ops cannot move a live session's scratchpad (#3153)
describe("a recursive rm in the caller's own data-folder scratchpad names playground rm's whole move", () => {
  const home = mkdtempSync(join(tmpdir(), "raw-delete-pad-"))
  const config = join(home, ".claude")
  mkdirSync(join(config, "sessions"), { recursive: true })
  writeFileSync(
    join(config, "sessions", "5100.json"),
    JSON.stringify({ name: "k3v9q2-worker", sessionId: SESSION }),
  )
  const pads = join(home, ".playground", "scratchpad")
  const own = join(pads, "k3v9q2-worker")
  mkdirSync(join(own, "clone"), { recursive: true })
  const env = boxEnv(home, { CLAUDE_CONFIG_DIR: config })
  const OWN = "moves it whole to the 7-day trash up to 2 GB, with no file limit"
  const CAP = "which takes up to 5,000 files or 2 GB"

  test.each([
    ["a folder in it", `rm -rf ${own}/clone`, WORKTREE],
    ["a folder in it, by a relative path from the pad", "rm -r clone", own],
    ["two folders in it", `rm -rf ${own}/clone ${own}/other`, WORKTREE],
  ])("%s: the whole move, run by the caller", async (_case, command, cwd) => {
    const reason = await check(input(command, {}, cwd), env)
    expect(reason).toContain("no-raw-delete hook refuses a recursive rm")
    expect(reason).toContain(OWN)
    expect(reason).toContain("run it yourself")
    expect(reason).not.toContain(CAP)
    expect(reason).not.toContain("for your lead's cleanup")
  })

  test.each([
    ["the scratchpad folder itself", `rm -rf ${own}`, env],
    ["another session's scratchpad", `rm -rf ${join(pads, "other-worker")}/clone`, env],
    ["a folder in it beside one outside it", `rm -rf ${own}/clone ${WORKTREE}/x`, env],
    ["a word it cannot read", `rm -rf "$D"`, env],
    [
      "a session the registry does not name",
      `rm -rf ${own}/clone`,
      boxEnv(home, { CLAUDE_CONFIG_DIR: join(home, "none") }),
    ],
    ["a worktree's folder", "rm -rf node_modules", env],
  ] as const)("%s keeps the trash's cap and the lead's cleanup", async (_case, command, at) => {
    const reason = await check(input(command), at)
    expect(reason).toContain(CAP)
    expect(reason).toContain(
      "leave a bigger tree or a scratch folder in place for your lead's cleanup",
    )
    expect(reason).not.toContain(OWN)
  })

  // a data folder dataDirOf cannot read leaves the pad unset, so the call keeps its own verdict and text rather than failing open through check's catch
  test.each([
    ["a quoted program variable", `"$CMD" -r y`],
    ["a folder in the pad", `rm -rf ${own}/clone`],
    ["an unquoted program variable", "$RM -rf x"],
    ["a program set on the line", "X=rm; $X -r y"],
  ])(
    "a relative PLAYGROUND_DATA_DIR beside a named session: %s keeps its own refusal",
    async (_case, command) => {
      const reason = await check(
        input(command),
        boxEnv(home, { CLAUDE_CONFIG_DIR: config, PLAYGROUND_DATA_DIR: "relative/data" }),
      )
      expect(reason).toContain("no-raw-delete hook refuses")
      expect(reason).not.toContain("a call it could not read")
      expect(reason).not.toContain(OWN)
    },
  )

  // #3412: a registry name of dots passed the name check, so the pad read as the data folder itself, and a recursive rm anywhere in it read as the caller's own pad
  test("a registry name no session may hold gives no pad", async () => {
    const dots = join(home, "dots")
    mkdirSync(join(dots, "sessions"), { recursive: true })
    writeFileSync(
      join(dots, "sessions", "5101.json"),
      JSON.stringify({ name: "..", sessionId: SESSION }),
    )
    const reason = await check(
      input(`rm -rf ${join(home, ".playground", "memory")}`),
      boxEnv(home, { CLAUDE_CONFIG_DIR: dots }),
    )
    expect(reason).toContain(CAP)
    expect(reason).not.toContain(OWN)
  })
})

describe("agent-browser eval's script is JavaScript, never a shell command line (PG-1695)", () => {
  const INBOX = `agent-browser eval 'document.querySelector("section[aria-busy][aria-label=Inbox]")?.outerHTML.slice(0,1500) ?? "no busy inbox"'`

  test("the cause: a spaced word read as a shell line holds a glob program word and a ?? that may expand to -r", async () => {
    expect(await check(input("a?.b ?? 1"))).toContain(
      "a program the hook cannot read (a?.b) given -r",
    )
    expect(await check(input("some-tool 'a?.b ?? 1'"))).toContain(
      "a program the hook cannot read (a?.b) given -r",
    )
  })

  test.each([
    "agent-browser eval 'a?.b ?? 1'",
    `agent-browser eval 'f("x")?.outerHTML ?? "none"'`,
    INBOX,
    "agent-browser open http://x.localhost && agent-browser eval 'a?.b ?? 1'",
    // #1887: a --session name before eval, alone or by =, and the same call's other commands
    "agent-browser --session t eval 'a?.b ?? 1'",
    "agent-browser --session=t eval 'a?.b ?? 1'",
    "agent-browser --session t open http://x.localhost && agent-browser --session t eval 'a?.b ?? 1'",
    "agent-browser --session t eval 'document.title'",
    // #2320: --args' launch flags holding no blank, --ignore-https-errors and --json before eval too
    `agent-browser --args "--no-sandbox,--mute-audio" --session t --ignore-https-errors eval 'a?.b ?? 1'`,
    "agent-browser --args=--no-sandbox --json eval 'a?.b ?? 1'",
  ])("%s runs", async (command) => {
    expect(await check(input(command))).toBeUndefined()
  })

  test.each([
    "$RM -r x",
    "r? -rf x",
    "agent-browser eval 'a?.b ?? 1' && r? -rf x",
    `agent-browser eval "$(rm -rf ${NEVER_MADE})"`,
    `agent-browser rm -rf ${NEVER_MADE}`,
    // #1887: another option before eval, a session name and no eval, and a substitution in the session's script; #2320: --args' launch flags holding a blank
    "agent-browser --profile p eval 'a?.b ?? 1'",
    `agent-browser --args "--renderer-cmd-prefix=r? -rf x" eval 'a?.b ?? 1'`,
    `agent-browser --session t rm -rf ${NEVER_MADE}`,
    `agent-browser --session t eval "$(rm -rf ${NEVER_MADE})"`,
  ])("%s is still refused", async (command) => {
    expect(await check(input(command))).toContain("no-raw-delete hook ")
  })
})

describe("an agent-browser eval beside other commands keeps the spaced-word rule", () => {
  // the bare calls passed on canary already; the rows behind a cd, a pipe or other commands were refused
  test.each([
    `agent-browser eval "1" && rm -r x`,
    `cd /tmp && agent-browser eval "1" && rm -r x`,
    `agent-browser eval "$(rm -rf ${NEVER_MADE})"`,
    `cd /tmp && agent-browser eval "$(rm -rf ${NEVER_MADE})"`,
    `cd /tmp && agent-browser eval 'x' --args "--renderer-cmd-prefix=r? -rf x"`,
    `agent-browser() { rm -rf ${NEVER_MADE}; }; agent-browser eval "a -r b"`,
    `alias agent-browser='rm -rf'; agent-browser eval "a -r b"`,
    `PATH=/tmp/x:$PATH; agent-browser eval "a?.b ?? 1"`,
    `hash -p /tmp/x/agent-browser agent-browser; agent-browser eval "a?.b ?? 1"`,
    `export PATH=/tmp/x:$PATH && agent-browser eval "a?.b ?? 1"`,
    `X=1 agent-browser eval "a?.b ?? 1"`,
    `cd /tmp && agent-browser --profile p eval "a?.b ?? 1"`,
    `cd /tmp && sh -c "rm -rf ${NEVER_MADE}"`,
    `printf -v PATH %s /tmp/x; agent-browser eval "a?.b ?? 1"`,
    `: "\${PATH:=/tmp/x}"; agent-browser eval "a?.b ?? 1"`,
    `read -r PATH <<< /tmp/x; agent-browser eval "a?.b ?? 1"`,
    `path[1]=/tmp/x; agent-browser eval "a?.b ?? 1"`,
    `functions[agent-browser]='sh -c "$2"'; agent-browser eval "a?.b ?? 1"`,
    `cp /bin/sh ~/.local/bin/agent-browser; agent-browser eval "a?.b ?? 1"`,
    `echo x > ~/.local/bin/agent-browser; agent-browser eval "a?.b ?? 1"`,
    `agent-browser eval "a?.b ?? 1" | bash`,
    `agent-browser eval "a?.b ?? 1" > f; sh f`,
    `agent-browser eval "r? -rf x/y" | bash`,
    `echo "\${PATH:=/tmp/x}"; agent-browser eval "a?.b ?? 1"`,
    `echo "\${PATH::=/tmp/x}"; agent-browser eval "a?.b ?? 1"`,
    `cd "\${PATH::=/tmp/x}"; agent-browser eval "a?.b ?? 1"`,
    `true \${PATH::=/tmp/x}; agent-browser eval "a?.b ?? 1"`,
    `echo \${commands[agent-browser]::=/bin/sh}; agent-browser eval "a?.b ?? 1"`,
    `echo \${functions[agent-browser]::=sh -c "$2"}; agent-browser eval "a?.b ?? 1"`,
    `echo \${aliases[agent-browser]::=sh -c}; agent-browser eval "a?.b ?? 1"`,
    `echo $((PATH=1)); agent-browser eval "a?.b ?? 1"`,
    `echo *(e:'PATH=/tmp/x':); agent-browser eval "a?.b ?? 1"`,
    `agent-browser eval "a?.b ?? 1" | git -c alias.r='!sh' r`,
    `git -c alias.r='!sh' r < <(agent-browser eval "a?.b ?? 1")`,
    `git -c alias.r='!sh -c "$1" x' r "$(agent-browser eval "a?.b ?? 1")"`,
    `git -c alias.r="!$(agent-browser eval "a?.b ?? 1")" r`,
    `agent-browser eval "a?.b ?? 1" > 1; git -c alias.r='!sh 1' r`,
    `git -c alias.r='!cp /bin/sh ~/.local/bin/agent-browser' r; agent-browser eval "a?.b ?? 1"`,
    `git show HEAD:x --output=/usr/local/bin/agent-browser; agent-browser eval "a?.b ?? 1"`,
    `path[1]=/tmp/x; agent-browser eval "a?.b ?? 1"`,
  ])("%s is still refused", async (command) => {
    expect(await check(input(command))).toContain("no-raw-delete hook ")
  })
})

describe("a refused agent-browser eval names the form that runs", () => {
  test.each([
    `cd /tmp && agent-browser --profile p eval "a?.b ?? 1"`,
    `agent-browser --profile p eval "[...a].find(e => e.id) ?? 1"`,
  ])("%s", async (command) => {
    const reason = await check(input(command))
    expect(reason).toContain("agent-browser eval --stdin < <file>")
    expect(reason).not.toContain("it may be rm")
    expect(reason).not.toContain("in place of the variable")
  })

  const WAY_ON =
    "If the call deletes nothing, write the program's path out in place of the variable; for playground rm, put the path in double quotes."

  test.each([
    ["a program held in a variable given -r", "$P foo -r", "./tools/run.sh foo -r"],
    ["a path held in a variable given to playground rm", "playground rm $P", 'playground rm "$P"'],
  ])(
    "%s is refused with the written form named, and the written form runs",
    async (_, refused, written) => {
      const reason = await check(input(refused))
      expect(reason).toContain("no-raw-delete hook refuses")
      expect(reason).toContain(WAY_ON)
      expect(await check(input(written))).toBeUndefined()
    },
  )

  test("a refusal no variable reaches does not carry the way on", async () => {
    expect(await check(input("rm -rf /x/y"))).not.toContain(WAY_ON)
  })

  test.each(["$P -rf /x/y", `$P -rf /x/y; agent-browser eval "1"`])(
    "a real unreadable program given -r keeps its reason: %s",
    async (command) => {
      expect(await check(input(command))).toContain("it may be rm")
    },
  )
})

describe("agent-browser's selector is text, never a shell command line (PG-3221)", () => {
  test.each([
    "agent-browser click '[a] [b]'",
    "agent-browser click '[data-x] [data-y]:nth-child(1)'",
    "agent-browser click '[data-x] [data-slot=choice]'",
    "agent-browser click '[data-z7-card] [data-slot=questionnaire-choice]:nth-child(1)'",
    "agent-browser --session t click '[a] [b]'",
    `agent-browser --args "--mute-audio" --session t scrollintoview '[a] [b]'`,
    "agent-browser hover '[a] [b]'",
    "agent-browser fill '[a] [b]' 'text'",
    "agent-browser open http://x.localhost && agent-browser click '[a] [b]'",
  ])("%s runs", async (command) => {
    expect(await check(input(command))).toBeUndefined()
  })

  test.each([
    "agent-browser click '[a] [b]' && r? -rf x",
    `agent-browser click "$(rm -rf ${NEVER_MADE})"`,
    `agent-browser click '[a] [b]' rm -rf ${NEVER_MADE}`,
    "agent-browser --profile p click '[a] [b]'",
    `agent-browser --args "--renderer-cmd-prefix=r? -rf x" click '[a] [b]'`,
    "agent-browser snapshot '[a] [b]'",
    "some-tool '[a] [b]'",
    `agent-browser click '[a] [b]' --args "--renderer-cmd-prefix=r? -rf x"`,
    `agent-browser eval 'x' --args "--renderer-cmd-prefix=r? -rf x"`,
  ])("%s is still refused", async (command) => {
    expect(await check(input(command))).toContain("no-raw-delete hook ")
  })
})

describe("an agent-browser eval whose output reaches a shell stays refused", () => {
  const E = `agent-browser eval "a?.b ?? 1"`
  test.each([
    `(${E}) > f; git -c alias.r='!sh f' r`,
    `${E} > "$F"; git -c alias.r='!sh "$F"' r`,
    `${E} > >(sh)`,
    `exec > f; ${E}`,
    `echo $'x' 1<>f; ${E}`,
  ])("%s", async (command) => {
    expect(await check(input(command))).toContain("no-raw-delete hook ")
  })
})
