import { describe, expect, test } from "bun:test"
import { join } from "node:path"

import { check } from "../../../scripts/hooks/no-prompt-stop"

const root = join(import.meta.dir, "..", "..", "..")
const script = join(root, "scripts", "hooks", "no-prompt-stop.ts")

const bash = (command: string) =>
  check(
    JSON.stringify({
      cwd: root,
      hook_event_name: "PreToolUse",
      tool_input: { command },
      tool_name: "Bash",
    }),
  )

describe("a removal whose target has two or more parts that start with a variable is refused, with the fix", () => {
  test.each([
    [
      "the loop that stopped a worker",
      "S=/tmp/x; for m in a b; do rm -rf $S/$m; mkdir -p $S/$m; done",
    ],
    ["the run-slot step that stopped ops", "O=~/q; rmdir $O/$s && echo freed"],
    ["a deeper path", "rmdir $O/$s/g"],
    ["HOME counts as a variable", "rmdir $HOME/$s"],
    ["rm -r", "rm -r $O/$s"],
    ["rm that is not recursive", "rm -f $O/$s"],
    ["two unguarded beside a guarded one", 'rmdir "${O:?}"/$s/$t'],
    ["inside a compound command", "git status && rm -rf $T/$u"],
    [
      "a part that starts with a variable and ends in a name",
      "S=/x; for v in p; do rmdir $S/$v.d; done",
    ],
  ])("%s", async (_name, command) => {
    const reason = await bash(command)
    expect(reason).toContain("no-prompt-stop hook refuses")
    // rmdir runs guarded, and no-raw-delete refuses a guarded rm, so an rm is sent to a literal path
    const rmdir = /refuses rmdir /.test(reason ?? "")
    expect(reason).toContain(rmdir ? "${VAR:?}" : "playground rm <literal path>")
    expect(reason).not.toContain(rmdir ? "playground rm" : "${VAR:?}")
  })
})

describe("a removal of a name directly in / is refused, with the fix", () => {
  test.each([
    [
      "the call that stopped a reviewer's sub-agent",
      "echo x > /scratchpad_$$.1; rm -f /scratchpad_*",
    ],
    ["a glob", "rm -f /scratchpad_*"],
    ["a literal name", "rm -f /scratchpad_x"],
    ["rmdir", "rmdir /scratchpad_x"],
    ["a trailing slash", "rm -rf /scratchpad_x/"],
    ["beside a removal that runs", "rm -f /tmp/x /scratchpad_x"],
  ])("%s", async (_name, command) => {
    const reason = await bash(command)
    expect(reason).toContain("no-prompt-stop hook refuses")
    // no-raw-delete refuses an rm in $TMPDIR, so only an rmdir is sent there
    expect(reason).toContain("the session's scratchpad")
    if (/refuses rmdir /.test(reason ?? "")) expect(reason).toContain("$TMPDIR")
    else expect(reason).not.toContain("$TMPDIR")
  })
})

test("the reason shows where the variable and guarded parts are", async () => {
  expect(await bash("rm -rf $S/$m")).toContain("rm $…/$…:")
  expect(await bash('rmdir "${O:?}"/$s/$t')).toContain("rmdir ${…:?}/$…/$…:")
})

describe("what Claude Code runs, runs", () => {
  test.each([
    ["a guarded path", 'rm -rf "${S:?}/${m:?}"'],
    ["one guarded, one not", 'rmdir "${O:?}"/$s'],
    ["a guarded variable with a message", 'rm -rf "${OUT:?set OUT}"/dist'],
    ["one variable and a name", 'rmdir "$O"/d'],
    ["one variable alone", 'rmdir "$O"'],
    ["one variable set earlier in the command", 'W=/x; rm -rf "$W"'],
    ["the merge-lock step", "rm -f $L/pr; rmdir $L"],
    ["one variable and a literal tail", "rmdir $O/run-slot"],
    ["a variable after a name in its part", "S=/x; for v in 9; do rmdir $S/p$v; done"],
    ["PWD and a variable after a name", "rm -rf $PWD/m$n"],
    ["a literal absolute path", "rm -rf /private/tmp/claude-501/scratch/old"],
    ["a home path", "rmdir ~/.playground/ops/run-slot"],
    ["a redirect into /", "echo x > /scratchpad_$$.1"],
    ["a name two levels below /", "rm -f /scratchpad_dir/x"],
    ["a glob in a folder of /", "rm -f /usr/scratchpad_*"],
    ["a glob in $TMPDIR", "rm -f $TMPDIR/scratchpad_*"],
    ["a name in /tmp", "rm -f /tmp/scratchpad_x"],
    ["a name in home", "rm -f ~/scratchpad_x"],
    ["text that only names rm", "echo 'rm -rf $X/$Y is refused'"],
    ["a heredoc that holds it", "cat <<'EOF'\nrm -rf $X/$Y\nEOF"],
    ["no rm at all", "ls $S/$m"],
  ])("%s", async (_name, command) => {
    expect(await bash(command)).toBeUndefined()
  })
})

describe("a zsh form Claude Code cannot read is refused, with the plain form", () => {
  test.each([
    ["a flag in a loop", "F=$(printf 'a\\nb'); for x in ${(f)F}; do echo $x; done", "${(f)F}"],
    ["a flag in double quotes", 'F=ab; echo "${(U)F}"', "${(U)F}"],
    ["a flag in an array", 'U=(${(f)"$(cat x)"}); echo ${#U}', "${(f)"],
    ["a flag in a heredoc the shell expands", "cat <<EOT\n${(U)F}\nEOT", "${(U)F}"],
    [
      "a flag in a substitution in double quotes",
      'echo "$(for x in ${(f)F}; do echo $x; done)"',
      "${(f)F}",
    ],
    [
      "a flag past an escaped backslash in an open heredoc",
      "F=ab; cat <<EOT\n$USER \\\\${(U)F}\nEOT",
      "${(U)F}",
    ],
    ["a flag past an escaped quote", "F=ab; echo $'a\\'b'${(U)F}", "${(U)F}"],
    [
      "a flag past a heredoc in a substitution",
      "echo \"$(cat <<'EOF'\nit's\nEOF\n)${(U)F}\"",
      "${(U)F}",
    ],
    ["a flag in a redirect's target", "echo a > ${(L)F}", "${(L)F}"],
    ["an expansion in an expansion", "echo ${${F}}", "${${F}}"],
    ["a substitution in an expansion", "echo ${$(echo ab)}", "${$(echo"],
    ["the length of an expansion", "echo ${#${F}} ", "${#${F}}"],
    ["the pattern of an expansion", "echo ${~${F}}", "${~${F}}"],
    ["an expansion in quotes in an expansion", 'echo ${"${F}"}', '${"${F}"}'],
    ["backquotes in an expansion", "echo ${`echo ab`}", "${`echo ab`}"],
    ["a subscript flag", "a=(x y); echo ${a[(r)x]}", "${a[(r)x]}"],
    ["a subscript flag and a length", "a=(x y); echo ${#a[(r)x]}", "${#a[(r)x]}"],
    ["a second subscript's flag", "a=('p q' y); echo ${a[1][(w)2]}", "${a[1][(w)2]}"],
    ["a subscript flag and a variable", "a=(x y); echo ${a[(ie)$x]}", "${a[(ie)$x]}"],
    ["a subscript flag and a quoted word", "a=(x y); echo ${a[(r)'y']}", "${a[(r)'y']}"],
    ["a subscript flag and a pattern", "a=(x y); echo ${a[(r)[y]*]}", "${a[(r)[y]*]}"],
    ["a subscript flag with an argument", "a='x y'; echo ${a[(s: :w)2]}", "${a[(s: :w)2]}"],
  ])("%s", async (_name, command, form) => {
    const reason = await bash(command)
    expect(reason).toStartWith(`no-prompt-stop hook refuses ${form}`)
    expect(reason).toContain("Claude Code could not read this command")
    expect(reason).toContain('echo "$F" | while read -r f; do ...; done')
    expect(reason).toContain("do not send it again in any form")
    expect(reason).not.toContain("playground rm")
  })
})

describe("text that only holds the zsh form runs, as it does in Claude Code", () => {
  test.each([
    ["the plain loop", 'F=$(ls); echo "$F" | while read -r f; do echo "$f"; done'],
    ["single quotes", "echo '${(f)F}'"],
    ["single quotes in a substitution in double quotes", "echo \"$(echo '${(f)F}')\""],
    ["a heredoc with a quoted end word", "cat <<'EOT'\nfor x in ${(f)F}\nEOT"],
    ["an escaped dollar in an open heredoc", "cat <<EOT\n# $USER\nfor x in \\${(f)F}\nEOT"],
    ["a file written through one", "cat > x.zsh <<'EOT'\nit's ${(f)F}\nEOT"],
    ["a commit message", "git commit -m 'refuse ${(f)F} at once'"],
    [
      "a commit message through a heredoc",
      "git commit -m \"$(cat <<'EOF'\nfix: refuse ${(f)F} at once\nEOF\n)\"",
    ],
    ["a variable set through a heredoc", "X=$(cat <<'EOF'\nit's ${(f)F}\nEOF\n)"],
    ["a comment in a substitution", 'echo "$(\n# use ${(f)F}\necho a)"'],
    ["quotes with escapes", "echo $'it\\'s ${(f)F}'"],
    ["single quotes in backquotes", "echo \"`echo '${(f)F}'`\""],
    ["an escaped dollar in double quotes", 'git commit -m "refuse \\${(f)F}"'],
    ["a comment", "echo a # don't use ${(f)F}"],
    ["a word split", "echo ${=F}"],
    ["a modifier", "echo ${F:u} $F:t"],
    ["a substring", "echo ${F:0:1} ${F:-(x)} ${#F}"],
    ["a subscript", "a=(x y); echo $a[1] ${a[1]} ${a[$((1 + 1))]}"],
    ["arithmetic in a subscript", "a=(x y); n=2; i=1; echo ${a[(i+1)%n]} ${a[(1+1)]}"],
    ["a split or an array join of an expansion", "echo ${=${F}} ${^${F}}"],
    ["a subscript flag Claude Code reads", "a=(x y); echo $a[(r)x] ${a[1,(r)y]} ${^a[(r)x]}"],
    ["nested arithmetic in a subscript", "a=(x y); i=1; echo ${a[((i+1))]} ${a[(i*(1+1))%3]}"],
    ["spaced arithmetic in a subscript", "a=(x y); i=1; echo ${a[(i + 1) % 3]}"],
    ["a test by regex", "a=xy; [[ $a =~ (x) ]] && echo yes"],
  ])("%s", async (_name, command) => {
    expect(await bash(command)).toBeUndefined()
  })
})

describe("it fails open", () => {
  test("input that is not JSON runs", async () => {
    expect(await check("rm -rf $X {")).toBeUndefined()
  })

  test("another tool runs", async () => {
    expect(
      await check(JSON.stringify({ tool_input: { file_path: "/x" }, tool_name: "Write" })),
    ).toBeUndefined()
  })

  test("as a script it exits 2 with the reason, and 0 otherwise", async () => {
    const run = async (command: string, role = "worker") => {
      const proc = Bun.spawn(["bun", "--no-env-file", script], {
        env: { ...process.env, PLAYGROUND_ROLE: role },
        stderr: "pipe",
        stdin: new Response(JSON.stringify({ tool_input: { command }, tool_name: "Bash" })),
      })
      return { code: await proc.exited, err: await new Response(proc.stderr).text() }
    }
    const refused = await run("rm -rf $S/$m")
    expect(refused.code).toBe(2)
    expect(refused.err).toContain("no-prompt-stop hook refuses")
    expect((await run("rm -rf /tmp/literal")).code).toBe(0)
    expect((await run('rmdir "$O"/d')).code).toBe(0)
    // a removal nobody could read goes to whom the session answers to
    const flag = 'echo "${(U)F}"'
    expect((await run(flag)).err).toContain("to your manager.")
    expect((await run(flag, "dispatcher")).err).toContain("to the owner.")
  })
})

test("the factory settings run it on Bash through guards", async () => {
  const settings = (await Bun.file(join(root, "scripts", "factory-settings.json")).json()) as {
    hooks: { PreToolUse: { hooks: { command: string }[]; matcher: string }[] }
  }
  const entry = settings.hooks.PreToolUse.find((e) =>
    e.hooks.some((h) => h.command.includes("scripts/hooks/bundled/guards.js")),
  )
  expect(entry?.matcher).toBe("^Bash$")
})
