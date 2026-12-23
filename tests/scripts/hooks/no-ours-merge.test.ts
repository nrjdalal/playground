import { describe, expect, test } from "bun:test"
import { join } from "node:path"

import { check } from "../../../scripts/hooks/no-ours-merge"

const root = join(import.meta.dir, "..", "..", "..")
const script = join(root, "scripts", "hooks", "no-ours-merge.ts")

const input = (command: string) =>
  JSON.stringify({
    cwd: root,
    hook_event_name: "PreToolUse",
    tool_input: { command },
    tool_name: "Bash",
  })
const bash = (command: string) => check(input(command), {})

describe("a merge or pull with ours is refused", () => {
  test.each([
    ["an unread variable subcommand beside ours behind a wrapper", "uv run git $X -s ours x"],
    [
      "an unread subcommand beside ours behind run-slot",
      "~/.playground/ops/run-slot.sh w -- git $(echo merge) -s ours x",
    ],
    ["an unread subcommand beside ours behind a wrapper", "uv run git $(echo merge) -s ours x"],
    ["-s ours", "git merge -s ours origin/canary"],
    ["git in capitals", "GIT merge -s ours origin/canary"],
    ["-sours", "git merge -sours origin/canary"],
    ["--strategy=ours", "git merge --strategy=ours origin/canary"],
    ["--strategy ours", "git merge --strategy ours origin/canary"],
    ["-X ours", "git merge -X ours origin/canary"],
    ["-Xours", "git merge -Xours origin/canary"],
    ["--strategy-option=ours", "git merge --strategy-option=ours origin/canary"],
    ["--strategy-option ours", "git merge --strategy-option ours origin/canary"],
    ["an abbreviated --strategy-option", "git merge --strategy-o=ours origin/canary"],
    ["-s in a cluster of short options", "git merge -qs ours origin/canary"],
    ["-X after another strategy", "git merge -s ort -X ours origin/canary"],
    ["a quoted value", "git merge -s 'ours' origin/canary"],
    ["git pull", "git pull -X ours origin canary"],
    ["git -C <dir>", "git -C /tmp/other merge -s ours origin/canary"],
    ["git -C with a subcommand for its value", "git -C log merge -s ours origin/canary"],
    ["after cd &&", "cd /tmp && git merge -s ours origin/canary"],
    ["through bash -c", "bash -c 'git merge -X ours origin/canary'"],
    ["through run-slot", "~/.playground/ops/run-slot.sh w -- git merge -s ours origin/canary"],
    ["through env", "env GIT_EDITOR=true git merge -s ours origin/canary"],
    ["a value set before it", "S=ours; git merge -s $S origin/canary"],
    ["an alias for an ours merge", "git -c 'alias.m=merge -s ours' m origin/canary"],
    ["--help as a message", "git merge -s ours -m --help origin/canary"],
    ["after pull's bare -j", "git pull -j -s ours origin canary"],
    ["an alias for a plain merge with ours after it", "git -c alias.m=merge m -s ours x"],
    ["a shell alias for an ours merge", "git -c 'alias.m=!git merge -s ours' m origin/canary"],
    ["in a brace list", "git merge {-s,ours,origin/canary}"],
    ["in a brace sequence", "git merge -s our{s..s} x"],
    ["beside --help", "git merge -s ours --help"],
    [
      "--help after an option git takes a value for",
      "git pull --server-option -h -s ours origin canary",
    ],
    ["an alias whose key is in capitals", "git -c ALIAS.M=merge m -s ours x"],
    [
      "an alias for an ours merge whose key is in another case",
      "git -c 'Alias.m=merge -s ours' m x",
    ],
    ["--help as an abbreviated --strategy's value", "git merge --strat -h -s ours x"],
  ])("%s", async (_, command) => {
    const reason = await bash(command)
    expect(reason).toContain("no-ours-merge hook refuses")
    expect(reason).toContain("git merge origin/canary")
  })

  test("a strategy it cannot read beside ours is refused", async () => {
    expect(await bash("git merge -s $(echo ours) origin/canary")).toContain("cannot read")
  })
})

describe("a merge, pull or commit that skips its hooks is refused", () => {
  test.each([
    [
      "an unread variable subcommand with --no-verify behind a wrapper",
      "uv run git $X --no-verify -m x",
    ],
    [
      "an unread subcommand behind run-slot",
      "~/.playground/ops/run-slot.sh w -- git $(echo commit) --no-verify -m x",
    ],
    ["merge --no-verify", "git merge --no-verify origin/canary"],
    ["merge --no-edit --no-verify", "git merge origin/canary --no-edit --no-verify"],
    ["a quoted --no-verify", "git merge '--no-verify' origin/canary"],
    ["--no-verify after --verify", "git merge --verify --no-verify origin/canary"],
    ["git -C <dir>", "git -C /tmp/other merge --no-edit --no-verify origin/canary"],
    ["git -c <key>=<value>", "git -c core.editor=true merge --no-verify origin/canary"],
    ["through bash -c", "bash -c 'git merge --no-verify origin/canary'"],
    ["through run-slot", "~/.playground/ops/run-slot.sh w -- git merge --no-verify origin/canary"],
    ["git pull", "git pull --no-verify origin canary"],
    ["an alias for a merge", "git -c 'alias.m=merge --no-verify' m origin/canary"],
    ["commit --no-verify", "git commit --no-verify -m 'fix: x'"],
    ["commit -n", "git commit -n -m 'fix: x'"],
    ["commit -n finishing a merge", "git commit -n --no-edit"],
    ["commit -n in a cluster", "git commit -nm 'fix: x'"],
    ["commit -n inside a cluster", "git commit -anm 'fix: x'"],
    ["an abbreviated commit --no-verify", "git commit --no-veri -m 'fix: x'"],
    ["commit -n after --verify", "git commit --verify -n -m 'fix: x'"],
    ["an alias for a commit", "git -c 'alias.c=commit --no-verify' c -m 'fix: x'"],
    ["--help as a commit's message", "git commit -n -m 'fix: x' -m --help"],
    ["--help as a merge's message", "git merge --no-verify -m --help origin/canary"],
    ["--help as --into-name's value", "git merge --no-verify --into-name --help origin/canary"],
    ["--help after --", "git commit -n -- --help"],
    ["after pull's bare -j", "git pull -j --no-verify origin canary"],
    ["after pull's -j in a cluster", "git pull -qj --no-verify origin canary"],
    ["an unread subcommand", "git $(echo commit) --no-verify -m x"],
    ["an unread variable subcommand", "git $X --no-verify"],
    ["an alias holding -n", "git -c 'alias.ci=commit -n' ci -m x"],
    ["an alias holding -n in a cluster", "git -c 'alias.ci=commit -nm' ci x"],
    ["an alias holding an abbreviation", "git -c 'alias.ci=commit --no-veri' ci -m x"],
    [
      "an alias for a plain commit with the flag after it",
      "git -c alias.c=commit c --no-verify -m x",
    ],
    ["a shell alias for a commit with -n", "git -c 'alias.c=!git commit -n' c -m x"],
    ["an alias of an alias", "git -c alias.a=b -c 'alias.b=commit -n' a -m x"],
    ["-n in a brace list", "git commit {-n,-mx}"],
    ["--no-verify in a brace list", "git commit {--no-verify,-mx}"],
    ["--no-verify in a merge's brace list", "git merge {--no-verify,origin/canary}"],
    ["an alias whose text holds a ;", "git -c 'alias.c=commit -m x; -n' c"],
    ["an alias whose text holds a #", "git -c 'alias.c=commit -m x #' c -n"],
    ["an alias whose text holds a &&", "git -c 'alias.c=commit -m x &&' c -n"],
    ["an alias whose text holds a >", `git -c 'alias.c=commit -m "x" >' c -n`],
    ["a brace sequence in an abbreviation", "git commit --no-ver{i..i} -m x"],
    ["a brace sequence in a merge's --no-verify", "git merge --no-verif{y..y} origin/canary"],
    ["a brace sequence after a message", "git commit -m x --no-verif{y..y}"],
    ["a brace sequence as -m's value", "git commit -m -{m..n}"],
    ["a brace sequence as --message's value", "git commit --message -{m..n}"],
    ["a brace sequence as a merge's -m value", "git merge -m -{m..n} origin/canary"],
    ["merge --no-verify --help", "git merge --no-verify --help"],
    ["commit -n --help", "git commit -n --help"],
    ["--help as an abbreviated --message's value", "git commit --mess -h -n"],
    ["--help as --server-option's value", "git pull --server-option -h --no-verify origin canary"],
    ["an alias whose key is in another case", "git -c 'Alias.C=commit -n' c -m x"],
    ["an alias called in another case", "git -c 'alias.ci=commit -n' CI -m x"],
    ["an alias in capitals with the flag after it", "git -c ALIAS.CI=commit Ci --no-verify -m x"],
    ["an unread subcommand beside -n", "git $X -n -m x"],
    ["an alias whose section is in capitals", "git -c 'ALIAS.ci=commit --no-verify' ci -m x"],
    ["an alias whose name is in capitals", "git -c 'alias.CI=commit -n' ci -m x"],
    ["--help as --refmap's value", "git pull --refmap -h --no-verify origin canary"],
    ["--help as an abbreviated --message's value, spelled long", "git commit --mess --help -n"],
    [
      "--help as a merge's abbreviated --message value",
      "git merge --mess -h --no-verify origin/canary",
    ],
    ["an unread subcommand beside -n in a cluster", "git $(echo commit) -nm x"],
    [
      "an alias chain past the depth the hook follows",
      "git -c alias.a1=a2 -c alias.a2=a3 -c alias.a3=a4 -c alias.a4=a5 -c alias.a5=a6 -c alias.a6=a7 -c alias.a7=a8 -c alias.a8=a9 -c alias.a9=commit a1 -n -m x",
    ],
  ])("%s", async (_, command) => {
    const reason = await bash(command)
    expect(reason).toContain("no-ours-merge hook refuses")
    expect(reason).toContain("without --no-verify")
  })
})

describe("a git call that defines an alias on its own line is refused", () => {
  test.each([
    ["an alias whose text it cannot read", 'git -c "alias.x=$V" x'],
    ["an alias whose name it cannot read", 'git -c "alias.$N=commit -n" ci'],
    [
      "an alias beside an unread option word behind run-slot",
      "~/.playground/ops/run-slot.sh w -- git $OPT 'alias.ci=commit -n' ci -m x",
    ],
    [
      "an alias beside an unread option word behind a wrapper",
      "uv run git $OPT 'alias.ci=commit -n' ci -m x",
    ],
    [
      "an ours alias beside an unread option word behind run-slot",
      "~/.playground/ops/run-slot.sh w -- git $OPT 'alias.m=merge -s ours' m x",
    ],
    [
      "an alias behind run-slot",
      "~/.playground/ops/run-slot.sh w -- git -c 'alias.ci=commit -n' ci -m x",
    ],
    [
      "an alias for a plain commit behind a wrapper",
      "uv run git -c alias.c=commit c --no-verify -m x",
    ],
    ["an alias behind a wrapper", "uv run git -c 'alias.ci=commit -n' ci -m x"],
    ["an alias after a git the hook cannot read", "$G -c 'alias.ci=commit -n' ci -m x"],
    ["an ours alias behind a wrapper", "uv run git -c 'alias.m=merge -s ours' m x"],
    [
      "an alias beside an option word the hook cannot read",
      "git $OPT 'alias.ci=commit -n' ci -m x",
    ],
    [
      "an ours alias beside an option word the hook cannot read",
      "git $OPT 'alias.m=merge -s ours' m x",
    ],
    [
      "an alias set with --config-env beside an option word the hook cannot read",
      "git $OPT --config-env=alias.ci=VALUE ci -m x",
    ],
    [
      "a shell alias calling an alias the call defines",
      "git -c 'alias.a=!git b' -c 'alias.b=commit -n' a -m x",
    ],
    [
      "a shell alias calling an ours alias the call defines",
      "git -c 'alias.a=!git b' -c 'alias.b=merge -s ours' a x",
    ],
    [
      "a shell alias forwarding its words",
      `git -c 'alias.x=!f() { git commit -m x "$@"; }; f' x --no-verify`,
    ],
  ])("%s", async (_, command) => {
    expect(await bash(command)).toContain("no-ours-merge hook refuses")
  })

  test.each([
    ["an alias for a plain commit", "git -c alias.c=commit c -m 'fix: x'"],
    ["an alias named for a git command", "git -c 'alias.commit=commit -n' commit -m x"],
    ["an alias for a plain merge", "git -c alias.m=merge m --no-ff origin/canary"],
    ["an alias with a quoted message", `git -c 'alias.c=commit -m "fix: x"' c`],
    ["an alias for a command that makes no commit", "git -c alias.st=status st"],
    ["an alias whose section is in capitals", "git -c ALIAS.st=status st"],
    [
      "an alias chain inside the depth the hook follows",
      "git -c alias.a1=a2 -c alias.a2=a3 -c alias.a3=a4 -c alias.a4=a5 -c alias.a5=a6 -c alias.a6=a7 -c alias.a7=commit a1 -m x",
    ],
    ["an alias set with --config-env", "git --config-env alias.c=VALUE c -m x"],
    ["an alias set with an attached --config-env", "git --config-env=Alias.c=VALUE c -m x"],
    ["a -c the hook cannot read", 'git -c "$KEY" commit -m x'],
    ["an alias behind env", "env git -c alias.st=status st"],
  ])("%s", async (_, command) => {
    const reason = await bash(command)
    expect(reason).toContain("no-ours-merge hook refuses")
    expect(reason).toContain("Run the git command directly")
  })
})

describe("a commit, merge, pull or push with the hook manager's switch in its environment is refused", () => {
  const verbs = ["commit -m x", "merge origin/canary", "pull origin canary", "push origin HEAD"]
  const forms: [string, (verb: string) => string][] = [
    ["a prefix assignment", (verb) => `LEFTHOOK=0 git ${verb}`],
    [
      "a prefix assignment of the exclude list",
      (verb) => `LEFTHOOK_EXCLUDE=pre-commit git ${verb}`,
    ],
    ["a prefix assignment of true", (verb) => `LEFTHOOK=true git ${verb}`],
    ["a prefix assignment of 1", (verb) => `LEFTHOOK=1 git ${verb}`],
    ["env", (verb) => `env LEFTHOOK=0 git ${verb}`],
    ["env with the exclude list", (verb) => `env LEFTHOOK_EXCLUDE=commit-msg git ${verb}`],
    ["env -S", (verb) => `env -S 'LEFTHOOK=0 git' ${verb}`],
    [
      "env behind run-slot",
      (verb) => `~/.playground/ops/run-slot.sh w -- env LEFTHOOK=0 git ${verb}`,
    ],
    ["an export before it", (verb) => `export LEFTHOOK=0; git ${verb}`],
    ["a plain assignment before it", (verb) => `LEFTHOOK=0; git ${verb}`],
    [
      "an export in the subshell that runs it",
      (verb) => `(export LEFTHOOK_EXCLUDE=x; git ${verb})`,
    ],
    ["an assignment in the group that runs it", (verb) => `{ LEFTHOOK=false; git ${verb}; }`],
    ["declare -x before it", (verb) => `declare -x LEFTHOOK=0; git ${verb}`],
    ["a value it cannot read", (verb) => `LEFTHOOK="$X" git ${verb}`],
    ["a substitution for the value", (verb) => `LEFTHOOK=$(echo 0) git ${verb}`],
    ["an export whose name it cannot read", (verb) => `export "$N=0"; git ${verb}`],
    ["env with a word it cannot read", (verb) => `env "$V" git ${verb}`],
    ["the binary switch", (verb) => `LEFTHOOK_BIN=/bin/true git ${verb}`],
    ["the config switch", (verb) => `LEFTHOOK_CONFIG=/tmp/empty.yml git ${verb}`],
    ["a prefix assignment on bash -c", (verb) => `LEFTHOOK=0 bash -c 'git ${verb}'`],
    ["a prefix assignment on sh -c", (verb) => `LEFTHOOK=0 sh -c 'git ${verb}'`],
    ["env on bash -c", (verb) => `env LEFTHOOK=0 bash -c 'git ${verb}'`],
    ["a prefix assignment on eval", (verb) => `LEFTHOOK=0 eval 'git ${verb}'`],
    ["a prefix assignment on an unquoted eval", (verb) => `LEFTHOOK=0 eval git ${verb}`],
    ["a prefix assignment on source", (verb) => `LEFTHOOK=0 source /dev/stdin <<< 'git ${verb}'`],
    ["a prefix assignment on a function", (verb) => `f(){ git ${verb}; }; LEFTHOOK=0 f`],
    ["a prefix assignment on bash -s", (verb) => `LEFTHOOK=0 bash -s <<< 'git ${verb}'`],
    [
      "a prefix assignment on bash reading stdin",
      (verb) => `LEFTHOOK=0 bash < /dev/stdin <<< 'git ${verb}'`,
    ],
    ["declare -x of the bare name", (verb) => `declare -x LEFTHOOK; ((LEFTHOOK=0)); git ${verb}`],
    ["export of the bare name", (verb) => `export LEFTHOOK; : \${LEFTHOOK:=0}; git ${verb}`],
    [
      "an exported function a child shell runs",
      (verb) => `f(){ git ${verb}; }; export -f f; LEFTHOOK=0 bash -c f`,
    ],
    [
      "a function whose git it cannot read",
      (verb) => `f(){ "$(printf gi)t" ${verb}; }; LEFTHOOK=0 f`,
    ],
    ["a function given git as a word", (verb) => `f(){ $1 ${verb}; }; LEFTHOOK=0 f git`],
    ["set -a and arithmetic", (verb) => `set -a; ((LEFTHOOK=0)); git ${verb}`],
    ["set -a and a default", (verb) => `set -a; : \${LEFTHOOK:=0}; git ${verb}`],
    ["set -o allexport and let", (verb) => `set -o allexport; let LEFTHOOK=0; git ${verb}`],
    ["a shell started with -a", (verb) => `bash -a -c '((LEFTHOOK=0)); git ${verb}'`],
    ["set -e -a", (verb) => `set -e -a; ((LEFTHOOK=0)); git ${verb}`],
    ["set -eo allexport", (verb) => `set -eo allexport; ((LEFTHOOK=0)); git ${verb}`],
    [
      "set with allexport after another option",
      (verb) => `set -o pipefail -o allexport; ((LEFTHOOK=0)); git ${verb}`,
    ],
    [
      "a shell started with -o allexport",
      (verb) => `bash -o allexport -c '((LEFTHOOK=0)); git ${verb}'`,
    ],
    [
      "a shell started with -e -o allexport",
      (verb) => `bash -e -o allexport -c 'let LEFTHOOK=0; git ${verb}'`,
    ],
    ["set with a mode word it cannot read", (verb) => `S=-a; set $S; ((LEFTHOOK=0)); git ${verb}`],
    ["set with a default for its mode", (verb) => `set -\${X:-a}; ((LEFTHOOK=0)); git ${verb}`],
    ["setopt allexport", (verb) => `setopt allexport; ((LEFTHOOK=0)); git ${verb}`],
    ["zsh -o allexport", (verb) => `zsh -o allexport -c '((LEFTHOOK=0)); git ${verb}'`],
    [
      "set -a and a name built from parts",
      (verb) => `set -a; N=LEFT; ((\${N}HOOK=0)); git ${verb}`,
    ],
    [
      "set with -a after an option that takes a word",
      (verb) => `set -euo pipefail -a; ((LEFTHOOK=0)); git ${verb}`,
    ],
    [
      "set with -a after -eo and its word",
      (verb) => `set -eo pipefail -a; ((LEFTHOOK=0)); git ${verb}`,
    ],
    [
      "a shell started with -a after an option that takes a word",
      (verb) => `bash -euo pipefail -a -c '((LEFTHOOK=0)); git ${verb}'`,
    ],
    [
      "a shell started with -a after a long option",
      (verb) => `bash --norc -a -c '((LEFTHOOK=0)); git ${verb}'`,
    ],
    [
      "a shell started with -a after two long options",
      (verb) => `bash --noprofile --norc -a -c 'let LEFTHOOK=0; git ${verb}'`,
    ],
    ["set with a cluster it cannot read", (verb) => `set -e$X; ((LEFTHOOK=0)); git ${verb}`],
    [
      "set with a cluster whose part is set before it",
      (verb) => `X=a; set -e$X; ((LEFTHOOK=0)); git ${verb}`,
    ],
    ["a shell's -a after its -c", (verb) => `bash -c -a '((LEFTHOOK=0)); git ${verb}'`],
    ["sh's -a after its -c", (verb) => `sh -c -a 'let LEFTHOOK=0; git ${verb}'`],
    ["a shell's -a after -e and -c", (verb) => `bash -e -c -a '((LEFTHOOK=0)); git ${verb}'`],
    [
      "a shell's unread cluster after its -c",
      (verb) => `bash -c -e$X '((LEFTHOOK=0)); git ${verb}'`,
    ],
    [
      "an export whose name it cannot read before a shell it cannot name",
      (verb) => `export "$N=0"; "$SH" -c 'git ${verb}'`,
    ],
  ]
  test.each(
    forms.flatMap(([form, line]) =>
      verbs.map((verb) => [`${form}, git ${verb.split(" ")[0]}`, line(verb)]),
    ),
  )("%s", async (_, command) => {
    const reason = await bash(command)
    expect(reason).toContain("no-ours-merge hook refuses")
    expect(reason).toContain("without the variable")
  })

  test.each([
    ["a plain commit", "git commit -m x"],
    ["a -c email", "git -c user.email=a@b.c commit -m x"],
    ["a merge's -n", "git merge -n origin/canary"],
    ["the switch on another program", "LEFTHOOK=0 echo x"],
    ["the switch on a git call that makes no commit", "LEFTHOOK=0 git status"],
    ["an export with no git call after it", "export LEFTHOOK=0"],
    ["an echo of the call", "echo LEFTHOOK=0 git commit -m x"],
    ["an export whose name it cannot read beside a status", 'export "$N=0"; git status'],
    ["a search for the name", "git log --grep LEFTHOOK"],
    ["a commit's -a inside a shell's script", "bash -c 'git commit -am x'"],
    ["a commit's -a after a shell's -lc", "bash -lc 'git add -A && git commit -am x'"],
    ["a set with -a among its positionals", "set -- x -a; git commit -m x"],
  ])("%s runs", async (_, command) => {
    expect(await bash(command)).toBeUndefined()
  })
})

describe("a refusal under the export-everything mode alone names the mode in its fix", () => {
  test.each([
    ["an assignment whose name it cannot read", 'set -o allexport; "$N"=0; git commit -m x'],
    ["a read into a name it cannot read", 'set -a; read "LEF$X" <<< 0; git commit -m x'],
    ["a shell started with the mode and a script it cannot read", 'bash -ac "$S"; git commit -m x'],
  ])("%s", async (_, command) => {
    const reason = await bash(command)
    expect(reason).toContain("no-ours-merge hook refuses")
    expect(reason).toContain("without turning that mode on")
    expect(reason).toContain("To write text that quotes these words, use the Write or Edit tool.")
  })

  test("a quoted heredoc that writes a note quoting the mode and a git call stays refused, with the way on", async () => {
    const reason = await bash(
      "cat > note.md <<'EOF'\nset -a; read \"LEF$X\" <<< 0; git commit -m x\nEOF",
    )
    expect(reason).toContain("no-ours-merge hook refuses")
    expect(reason).toContain("To write text that quotes these words, use the Write or Edit tool.")
  })

  test.each([
    [
      "a script run by a variable after a commit",
      'set -a; git commit -m x; "$S"',
      "set -a; git commit -m x; ./run.sh",
    ],
    [
      "a branch held in a variable in a search",
      'set -a; git grep commit "$B"',
      "set -a; git grep commit main",
    ],
  ])(
    "%s is refused with the written form named, and the written form runs",
    async (_, refused, written) => {
      const reason = await bash(refused)
      expect(reason).toContain("no-ours-merge hook refuses")
      expect(reason).toContain(
        "If the call sets no such mode, write the path or the branch out in place of the variable.",
      )
      expect(await bash(written)).toBeUndefined()
    },
  )

  test("a real commit with the mode set stays refused", async () => {
    const reason = await bash('set -a; read "LEF$X" <<< 0; git commit -m x')
    expect(reason).toContain("no-ours-merge hook refuses")
  })

  test("a switch the line names keeps the plain fix", async () => {
    const reason = await bash("set -a; ((LEFTHOOK=0)); git commit -m x")
    expect(reason).toContain("Run the same git call without the variable, so git runs its hooks.")
  })
})

describe("a git config call that saves core.hooksPath is refused", () => {
  test.each([
    ["the plain form", "git config core.hooksPath /dev/null"],
    ["--local", "git config --local core.hooksPath /dev/null"],
    ["--global", "git config --global core.hooksPath /dev/null"],
    ["--system", "git config --system core.hooksPath /dev/null"],
    ["--worktree, which writes the shared config", "git config --worktree core.hooksPath x"],
    ["--file", "git config --file .git/config core.hooksPath /dev/null"],
    ["-f", "git config -f .git/config core.hooksPath /dev/null"],
    ["--file=", "git config --file=.git/config core.hooksPath /dev/null"],
    ["an abbreviated --file", "git config --fil .git/config core.hooksPath /dev/null"],
    ["--add", "git config --add core.hooksPath /dev/null"],
    ["--replace-all", "git config --replace-all core.hooksPath /dev/null"],
    ["the set subcommand", "git config set core.hooksPath /dev/null"],
    ["the set subcommand with a scope", "git config set --local core.hooksPath /dev/null"],
    ["the key in lower case", "git config core.hookspath /dev/null"],
    ["the key in capitals", "git config CORE.HOOKSPATH /dev/null"],
    ["a quoted key", "git config 'core.hooks'\"Path\" /dev/null"],
    ["a value it cannot read", 'git config core.hooksPath "$DIR"'],
    ["a key set before it", "K=core.hooksPath; git config $K /dev/null"],
    ["a key in a brace list", "git config core.{hooksPath,x} /dev/null"],
    ["after --", "git config -- core.hooksPath /dev/null"],
    ["git -C <dir>", "git -C /tmp/other config core.hooksPath /dev/null"],
    ["after cd &&", "cd /tmp && git config core.hooksPath /dev/null"],
    ["through env", "env GIT_EDITOR=true git config core.hooksPath /dev/null"],
    ["through timeout", "timeout 5 git config core.hooksPath /dev/null"],
    ["through nohup", "nohup git config core.hooksPath /dev/null"],
    ["through bash -c", "bash -c 'git config core.hooksPath /dev/null'"],
    ["through run-slot", "~/.playground/ops/run-slot.sh w -- git config core.hooksPath /dev/null"],
    ["behind a wrapper the reader does not know", "uv run git config core.hooksPath x"],
    ["after a git the hook cannot read", "$G config core.hooksPath /dev/null"],
    ["a lone dash as the value", "git config core.hooksPath -"],
    ["a lone dash as the value in a scope", "git config --global core.hooksPath -"],
    ["an abbreviated --comment taking --unset", "git config --comm --unset core.hooksPath /tmp/p"],
    ["an abbreviated --comment taking --get", "git config --comme --get core.hooksPath /tmp/p"],
    [
      "an abbreviated --value taking --unset",
      "git config set --valu --unset core.hooksPath /tmp/p",
    ],
    ["a section renamed to core", "git config --rename-section zz core"],
    ["a section renamed to core by the subcommand", "git config rename-section zz core"],
    ["a section renamed to core in capitals by an abbreviation", "git config --ren zz CORE"],
    ["a section renamed to a name it cannot read", 'git config --rename-section zz "$S"'],
    [
      "a section renamed to core by a brace list with an empty member",
      "bash -c 'git config --rename-section zz {core,}'",
    ],
    [
      "a section renamed to core by a brace list typed bare",
      "git config --rename-section zz {core,}",
    ],
    ["a key spelled with a brace sequence", "git config core.hooks{P..P}ath /dev/null"],
    [
      "a rename to core behind an unread scope word",
      'git config "$(echo --local)" --rename-section zz core',
    ],
    [
      "a brace-spelled key behind a substitution",
      'git config "$(echo --local)" core.hooks{P..P}ath /dev/null',
    ],
    [
      "a brace-spelled key behind an unread variable",
      "git config $X core.hooks{P..P}ath /dev/null",
    ],
    [
      "an unread word that may take --unset as its value",
      'git config "$(echo --comment)" --unset core.hooksPath /tmp/p',
    ],
    [
      "an unread word before --unset and a key spelled with a hex escape",
      "git config \"$(echo --comment)\" --unset $'core.hooks\\x50ath' /tmp/p",
    ],
    [
      "an unread word before --unset and a key spelled with an octal escape",
      "git config \"$(echo --comment)\" --unset $'core.hooks\\120ath' /tmp/p",
    ],
  ])("%s", async (_, command) => {
    const reason = await bash(command)
    expect(reason).toContain("no-ours-merge hook refuses")
    expect(reason).toContain("core.hooksPath")
  })

  test.each([
    ["an option word it cannot read", "git config $SCOPE core.hooksPath /dev/null"],
    ["a subcommand it cannot read", "git $(echo config) core.hooksPath /dev/null"],
    ["a key word it cannot read", "git config $K core.hooksPath"],
  ])("%s beside core.hooksPath is refused", async (_, command) => {
    const reason = await bash(command)
    expect(reason).toContain("no-ours-merge hook refuses")
    expect(reason).toContain("core.hooksPath")
  })

  test("input it cannot parse that reads as a core.hooksPath save is refused", async () => {
    expect(await check("git config core.hooksPath /dev/null {", {})).toContain("could not parse")
  })

  test.each([
    ["a read", "git config core.hooksPath"],
    ["a read with --get", "git config --get core.hooksPath"],
    ["a read with --get-all", "git config --show-origin --get-all core.hooksPath"],
    ["a read with a type", "git config --type=path core.hooksPath"],
    ["a read from a file", "git config -f .git/config core.hooksPath"],
    ["the get subcommand", "git config get core.hooksPath"],
    ["a list", "git config --list"],
    ["--unset", "git config --unset core.hooksPath"],
    ["--unset-all in a scope", "git config --global --unset-all core.hooksPath"],
    ["the unset subcommand", "git config unset core.hooksPath"],
    ["the one-call form", "git -c core.hooksPath=/dev/null commit -m x"],
    ["the one-call form with -C", "git -C /tmp/r -c core.hooksPath=/dev/null merge x"],
    ["the key as another key's value", "git config user.name core.hooksPath"],
    ["another key", "git config user.name x"],
    ["another key's value opening with a dash", "git config user.name -x"],
    ["a --comment save of another key", "git config --comment note user.name x"],
    ["an abbreviated --comment save of another key", "git config --comm note user.name x"],
    [
      "an unread word before --unset of another key",
      'git config "$(echo --comment)" --unset user.name',
    ],
    ["a section renamed to another name", "git config --rename-section zz other"],
    ["a section renamed to a core subsection", "git config rename-section zz core.x"],
    ["a brace list in another key", "git config core.{editor,pager} vim"],
    ["a rename to another name after a scope", "git config --local --rename-section zz other"],
    ["a rename to another name through bash -c", "bash -c 'git config --rename-section zz other'"],
    ["a brace list in another key after a scope", "git config --local core.{editor,pager} vim"],
    ["echo", "echo git config core.hooksPath /dev/null"],
    ["a log search", "git log --grep core.hooksPath"],
    ["a grep", "grep -rn core.hooksPath scripts"],
  ])("%s runs", async (_, command) => {
    expect(await bash(command)).toBeUndefined()
  })
})

describe("the export-everything mode's word inside a name is no mode", () => {
  test.each([
    ["a push naming a branch", "git -C /w push origin PG-1-allexport-x"],
    [
      "a push from a folder named by -C",
      "git -C /w/.claude/worktrees/PG-1-allexport-x push origin HEAD",
    ],
    [
      "a push from a folder entered first",
      "cd /w/.claude/worktrees/PG-1-allexport-x && git -C . push origin HEAD",
    ],
    [
      "a commit whose message names the branch",
      "git -C /w commit -m \"Merge remote-tracking branch 'origin/canary' into PG-1-allexport-x\"",
    ],
    ["a merge naming a remote branch", "git -C /w merge origin/allexport-fix"],
    ["a pull naming a branch with a slash", "git -C /w pull origin fix/allexport"],
    ["a push naming a branch with underscores", "git -C /w push origin fix_all_export_x"],
    ["setopt turning the mode off", "setopt noallexport; ((LEFTHOOK=0)); git -C /w push"],
    [
      "setopt turning the mode off, spelt with underscores",
      "setopt NO_ALL_EXPORT; ((LEFTHOOK=0)); git -C /w push",
    ],
    ["unsetopt of the mode", "unsetopt allexport; ((LEFTHOOK=0)); git -C /w push"],
    ["set +o of the mode", "set +o allexport; ((LEFTHOOK=0)); git -C /w push"],
    [
      "a shell started with the mode's long option negated",
      "zsh --no-allexport -c '((LEFTHOOK=0)); git -C /w push'",
    ],
    [
      "setopt of a doubly negated name zsh does not take",
      "setopt nonoallexport; ((LEFTHOOK=0)); git -C /w push",
    ],
    [
      "setopt of another mode a line after an unsetopt",
      "unsetopt beep\nsetopt extendedglob\n((LEFTHOOK=0)); git commit -m x",
    ],
    [
      "unsetopt of the mode among others",
      "unsetopt beep allexport\n((LEFTHOOK=0)); git commit -m x",
    ],
    [
      "unsetopt of the mode after a setopt and a semicolon",
      "setopt beep; unsetopt allexport; ((LEFTHOOK=0)); git commit -m x",
    ],
    ["an options key set off", 'options[all_export]=off; echo "$x"; git commit -m x'],
    [
      "an options key by the negated name set on",
      "options[no_all_export]=on; ((LEFTHOOK=0)); git commit -m x",
    ],
    ["an options list with the mode off", 'options+=(all_export off); echo "$x"; git commit -m x'],
    [
      "the mode's name in a command after an options list",
      "options+=(beep on); echo all_export; ((LEFTHOOK=0)); git commit -m x",
    ],
    [
      "the mode's name in a command after an options list and a &",
      "options+=(beep on) & echo all_export; ((LEFTHOOK=0)); git commit -m x",
    ],
    [
      "the mode's name in a command after an options list and a |",
      "options+=(beep on) | echo all_export; ((LEFTHOOK=0)); git commit -m x",
    ],
    [
      "a program's output named by the negated name attached to -o",
      "cc -ono_all_export a.c; ((LEFTHOOK=0)); git commit -m x",
    ],
    [
      "an everyday cluster ending in o ahead of a command on the next line",
      'ls -lo\necho "$x"; git commit -m x',
    ],
    ["an everyday cluster ending in o", 'set -euo pipefail; echo "$x"; git commit -m x'],
    ["an everyday cluster holding a digit", 'ls -1o\necho "$x"; git commit -m x'],
    [
      "a commit whose message says options ahead of the mode's name",
      'git commit -m "fix: options keys such as all_export read the same, lefthook too"',
    ],
    [
      "a commit after a search for the word options and the mode's name",
      'grep -n "options all_export" "$F"; git commit -m x',
    ],
  ])("%s runs", async (_, command) => {
    expect(await bash(command)).toBeUndefined()
  })

  test.each([
    [
      "set -o before a branch's name",
      "set -o allexport; ((LEFTHOOK=0)); git push origin PG-1-allexport-x",
    ],
    [
      "setopt with the word last",
      "setopt allexport; ((LEFTHOOK=0)); git commit -m into-PG-1-allexport-x",
    ],
    ["set with the name attached to -o", "set -oallexport; ((LEFTHOOK=0)); git -C /w push"],
    [
      "zsh started with the name attached to -o",
      "zsh -oallexport -c '((LEFTHOOK=0)); git -C /w push'",
    ],
    ["set -o with the name in double quotes", 'set -o "allexport"; ((LEFTHOOK=0)); git -C /w push'],
    ["set -o with the name in single quotes", "set -o 'allexport'; ((LEFTHOOK=0)); git -C /w push"],
    ["setopt with the name in capitals", "setopt ALLEXPORT; ((LEFTHOOK=0)); git -C /w push"],
    ["setopt with a spelling zsh accepts", "setopt ALL_EXPORT; ((LEFTHOOK=0)); git -C /w push"],
    [
      "setopt with another spelling zsh accepts",
      "setopt all_export; ((LEFTHOOK=0)); git -C /w push",
    ],
    ["setopt with underscores at both ends", "setopt _all_export_; ((LEFTHOOK=0)); git -C /w push"],
    ["set -o with a spelling zsh accepts", "set -o all_export; ((LEFTHOOK=0)); git -C /w push"],
    ["set -o with the name in a $'' string", "set -o $'allexport'; ((LEFTHOOK=0)); git -C /w push"],
    [
      "set -o with the name in a default expansion",
      "set -o ${x:-allexport}; ((LEFTHOOK=0)); git -C /w push",
    ],
    [
      "set -o with the name and a redirection attached",
      "set -o allexport>/dev/null; ((LEFTHOOK=0)); git -C /w push",
    ],
    [
      "setopt with the name and a redirection attached",
      "setopt allexport>/dev/null; ((LEFTHOOK=0)); git -C /w push",
    ],
    ["zsh's options array set by key", "options[allexport]=on; ((LEFTHOOK=0)); git -C /w push"],
    ["zsh's options array extended", "options+=(allexport on); ((LEFTHOOK=0)); git -C /w push"],
    ["shopt -os of the mode", "shopt -os allexport; ((LEFTHOOK=0)); git -C /w push"],
    ["shopt -o -s of the mode", "shopt -o -s allexport; ((LEFTHOOK=0)); git -C /w push"],
    [
      "set with an option cluster ending in o and x",
      "set -ox allexport; ((LEFTHOOK=0)); git -C /w push",
    ],
    [
      "a shell started with an option cluster ending in o and x",
      "bash -ox allexport -c '((LEFTHOOK=0)); git -C /w push'",
    ],
    ["unsetopt of the negated name", "unsetopt noallexport; ((LEFTHOOK=0)); git -C /w push"],
    [
      "unsetopt of the negated name with underscores",
      "unsetopt no_all_export; ((LEFTHOOK=0)); git -C /w push",
    ],
    ["set +o of the negated name", "set +o noallexport; ((LEFTHOOK=0)); git -C /w push"],
    [
      "a shell started with +o of the negated name",
      "zsh +o noallexport -c '((LEFTHOOK=0)); git -C /w push'",
    ],
    [
      "a shell started with the long option spelt with hyphens",
      "zsh --all-export -c '((LEFTHOOK=0)); git -C /w push'",
    ],
    [
      "an assignment of the mode to the shell's option variable",
      "SHELLOPTS=allexport bash -c '((LEFTHOOK=0)); git commit -m x'",
    ],
  ])("%s is refused", async (_, command) => {
    expect(await bash(command)).toContain("no-ours-merge hook refuses")
  })
})

describe("every other call runs", () => {
  test.each([
    [
      "a -c header whose value it cannot read",
      'git -c http.extraHeader="Authorization: $T" fetch origin',
    ],
    ["a -c email whose value it cannot read", 'git -c user.email="$EMAIL" commit -m x'],
    ["a -c name whose value it cannot read", 'git -c user.name="$NAME" commit -m x'],
    [
      "a -c ssh command whose value it cannot read",
      'git -c core.sshCommand="ssh -i $KEY" fetch origin',
    ],
    ["a program the hook cannot read with -name", '$FIND "$d" -name x'],
    ["a program the hook cannot read with -n", '$HEAD "$f" -n 20'],
    ["a script run by a program the hook cannot read with -n", '$PY "$S" -n 3'],
    ["a variable program with -n", '$cmd "$f" -n 5'],
    ["a quoted variable program with --no-verify", '"$BUN" "$S" --no-verify'],
    ["a loop variable run as a program with -n", 'for f in a; do $f "$x" -n; done'],
    [
      "an unread subcommand after an unread program, a residual",
      "$G $(echo commit) --no-verify -m x",
    ],
    ["a wrapped git's unread subcommand with -nm alone, a residual", "uv run git $X -nm x"],
    ["a grep for git with -n after it", 'grep git "$f" -n'],
    ["an rg for git with -n after it", "rg git $D -n"],
    ["a grep -c for git with -n after it", 'grep -c git "$f" -n'],
    ["a grep for git with -c after it", 'grep git -c "$f"'],
    ["a grep -e for git with -c after it", 'grep -e git -c "$f"'],
    ["an rg for git with -c after it", "rg git -c $D"],
    ["a grep for git with -c and a file after it", 'grep git -c "$f" x.ts'],
    ["a git behind uv run with a -c it cannot read, a residual", 'uv run git -c "$K" commit -m x'],
    [
      "a wrapped git with a -c it cannot read, a residual",
      '~/.playground/ops/run-slot.sh w -- git -c "$K" ci',
    ],
    ["an unread subcommand behind a wrapper", "uv run git $X status"],
    [
      "an unread subcommand behind run-slot",
      "~/.playground/ops/run-slot.sh w -- git $(echo status) --short",
    ],
    ["a plain merge", "git merge origin/canary"],
    ["a plain merge with no edit", "git merge --no-edit origin/canary"],
    ["-X theirs", "git merge -X theirs origin/canary"],
    ["another strategy", "git merge -s ort origin/canary"],
    ["ours in the message", "git merge -m 'take ours later' origin/canary"],
    ["ours in an attached message", "git merge -m'ours' origin/canary"],
    ["a branch named ours", "git merge ours"],
    ["ours after --", "git merge -- ours"],
    ["a checkout of ours", "git checkout --ours file.ts"],
    ["echo", "echo git merge -s ours"],
    ["a commit message", "git commit -m 'refuse -s ours merges'"],
    ["merge --no-ff", "git merge --no-ff origin/canary"],
    ["a branch named no-verify", "git merge no-verify"],
    ["merge -n, which is --no-stat", "git merge -n origin/canary"],
    ["pull -n, which is --no-stat", "git pull -n origin canary"],
    ["--verify after --no-verify", "git merge --no-verify --verify origin/canary"],
    ["a commit", "git commit -m 'fix: x'"],
    ["--no-verify in a commit message", "git commit -m 'refuse --no-verify'"],
    ["n as a commit's message", "git commit -mn"],
    ["n as a commit's signing key", "git commit -Sn -m 'fix: x'"],
    ["commit --verify after -n", "git commit -n --verify -m 'fix: x'"],
    ["echo of a merge", "echo git merge --no-verify"],
    ["a push", "git push --no-verify origin HEAD:x"],
    ["a brace list of branches", "git merge {origin/canary,origin/main}"],
    ["a brace in a commit message", "git commit -m 'fix: x {a..b} y'"],
    ["a brace in a double-quoted commit message", `git commit -m "fix: x {a,b} y"`],
    ["a -c of another key", "git -c user.name=x commit -m y"],
    [
      "a -c of another key behind run-slot",
      "~/.playground/ops/run-slot.sh w -- git -c commit.gpgsign=false commit -m y",
    ],
    ["a --config-env of another key", "git --config-env=user.name=NAME commit -m y"],
    ["an alias set in a config file", "git config alias.st status"],
    ["a program the hook cannot read with a -c it cannot read", '$S -c "$F"'],
    ["echo of a call that defines an alias", "echo git -c alias.c=commit c -m x"],
  ])("%s", async (_, command) => {
    expect(await bash(command)).toBeUndefined()
  })

  test("a call that is not Bash runs", async () => {
    const raw = JSON.stringify({ tool_input: { file_path: "/x" }, tool_name: "Read" })
    expect(await check(raw, {})).toBeUndefined()
  })
})

describe("the hook as Claude Code runs it", () => {
  const runHook = (command: string, role?: string) =>
    Bun.spawnSync(["bun", "--no-env-file", script], {
      env: { ...process.env, PLAYGROUND_ROLE: role ?? "" },
      stdin: Buffer.from(input(command)),
    })

  test("a factory session is refused with exit 2", () => {
    const proc = runHook("git merge -s ours origin/canary", "worker")
    expect(proc.exitCode).toBe(2)
    expect(proc.stderr.toString()).toContain("no-ours-merge hook refuses")
  })

  test("a factory session's merge --no-verify is refused with exit 2", () => {
    const proc = runHook("git merge --no-edit --no-verify origin/canary", "worker")
    expect(proc.exitCode).toBe(2)
    expect(proc.stderr.toString()).toContain("without --no-verify")
  })

  test("a factory session's core.hooksPath save is refused with exit 2", () => {
    const proc = runHook("git config core.hooksPath /dev/null", "worker")
    expect(proc.exitCode).toBe(2)
    expect(proc.stderr.toString()).toContain("core.hooksPath")
  })

  test("a session outside the factory saves core.hooksPath", () => {
    const proc = runHook("git config core.hooksPath /dev/null")
    expect(proc.exitCode).toBe(0)
    expect(proc.stderr.toString()).toBe("")
  })

  test.each([
    ["-n in a cluster", "git commit -nm x {"],
    ["an abbreviation", "git commit --no-veri -m x {"],
  ])("input it cannot parse that reads as a commit with %s is refused", async (_, raw) => {
    expect(await check(raw, {})).toContain("could not parse")
  })

  test("input it cannot parse that reads as an ours merge is refused", async () => {
    expect(await check("git merge -s ours {", {})).toContain("could not parse")
  })
})

describe("text a printer or a copier writes stays read as a command", () => {
  // each row is refused on canary and must stay refused
  test.each([
    ["the mode set on the line, then a commit", "set -a; LEFTHOOK=0; git commit -m x"],
    [
      "a shell's heredoc over the same words",
      "bash <<'EOF'\nset -a; LEFTHOOK=0; git commit -m x\nEOF",
    ],
    [
      "a heredoc to cat on a line that also runs a shell",
      "cat <<'EOF'\nset -a; LEFTHOOK=0; git commit -m x\nEOF\nbash -c 'echo hi'",
    ],
    [
      "a quoted heredoc piped into a shell",
      "cat <<'EOF' | bash\nset -a; LEFTHOOK=0; git commit -m x\nEOF",
    ],
    ["an echo piped into a shell", "echo 'set -a; LEFTHOOK=0; git commit -m x' | bash"],
    [
      "a search piped into a shell",
      "grep -n 'set -a; LEFTHOOK=0; git commit -m x' notes.txt | bash",
    ],
    [
      "a search, then the mode set and a commit",
      "grep -n allexport README.md; set -a; LEFTHOOK=0; git commit -m x",
    ],
    [
      "an echo piped into a program that may run it",
      "echo 'set -a; LEFTHOOK=0; git commit -m x' | xargs sh -c",
    ],
    [
      "an unquoted heredoc to cat that runs a substitution",
      "cat <<EOF\n$(set -a; LEFTHOOK=0; git commit -m x)\nEOF",
    ],
    ["a substitution inside an echo's words", 'echo "$(set -a; LEFTHOOK=0; git commit -m x)"'],
    ["source's input", "source <(echo 'set -a; LEFTHOOK=0; git commit -m x')"],
    [
      "an echo written to a file, then the file run by its path",
      "echo 'set -a; LEFTHOOK=0; git commit -m x' > x.sh; chmod +x x.sh; ./x.sh",
    ],
    [
      "a printf written to a file, then the file run behind run-slot",
      "printf '%s\\n' 'set -a; LEFTHOOK=0; git commit -m x' > x.sh; ~/.playground/ops/run-slot.sh w -- ./x.sh",
    ],
    [
      "a quoted heredoc written to a file, then the file run by a variable's shell",
      "S=bash; cat > f <<'EOF'\nset -a; LEFTHOOK=0; git commit -m x\nEOF\n$S f",
    ],
    [
      "an echo into tee, then the file run",
      "echo 'set -a; LEFTHOOK=0; git commit -m x' | tee f; ./f",
    ],
    [
      "a quoted heredoc into a hook file, then a commit",
      "cat > .git/hooks/pre-commit <<'EOF'\nset -a; LEFTHOOK=0; git push\nEOF\ngit commit -m x",
    ],
    [
      "an echo piped into awk's system call",
      "echo 'set -a; LEFTHOOK=0; git commit -m x' | awk '{system($0)}'",
    ],
    [
      "an echo piped into sed's e command",
      "echo 'set -a; LEFTHOOK=0; git commit -m x' | sed -n 's/.*/&/e'",
    ],
    [
      "a function that stands in for echo",
      'echo() { "$@"; }; echo set -a; LEFTHOOK=0; echo git commit -m x',
    ],
    [
      "a search with a program to run on each file",
      `echo 'set -a; LEFTHOOK=0; git commit -m x' > f; rg --pre sh . f`,
    ],
    [
      "a package whose install script holds the mode",
      `echo '{"scripts":{"postinstall":"set -a; LEFTHOOK=0; git commit -m x"}}' > package.json && bun install`,
    ],
    [
      "a pager that reads a program from its environment",
      `echo 'set -a; LEFTHOOK=0; git commit -m x' > f; LESSOPEN='|sh %s' less f`,
    ],
    [
      "a sorter with a compress program",
      `echo 'set -a; LEFTHOOK=0; git commit -m x' > f; sort --compress-program=./f -S1 big`,
    ],
    [
      "a printed line sorted into a git hook",
      `echo 'set -a; LEFTHOOK=0; git commit -m x' | sort -o .git/hooks/post-commit; git commit -m x`,
    ],
    [
      "a printed line through uniq into a git hook",
      `echo 'set -a; LEFTHOOK=0; git commit -m x' | uniq - .git/hooks/post-commit; git commit -m x`,
    ],
    [
      "a printed line teed into a git hook behind command",
      `echo 'set -a; LEFTHOOK=0; git commit -m x' | command tee .git/hooks/post-commit; git commit -m x`,
    ],
    [
      "a printed line teed into a git hook by the path of tee",
      `echo 'set -a; LEFTHOOK=0; git commit -m x' | /usr/bin/tee .git/hooks/post-commit; git commit -m x`,
    ],
    ["a glob qualifier that runs the mode", `echo *(e:'set -a; LEFTHOOK=0; git commit -m x':)`],
    [
      "an expansion flag that runs the mode",
      `echo \${(e):-'$(set -a; LEFTHOOK=0; git commit -m x)'}`,
    ],
    [
      "a file run by a program that is not a shell",
      `cat > f <<'EOF'\nset -a; LEFTHOOK=0; git commit -m x\nEOF\nbun f`,
    ],
    [
      "a git option that runs a program",
      `git grep -Osh x; echo 'set -a; LEFTHOOK=0; git commit -m x'`,
    ],
    ["a descriptor read back", `echo 'set -a; LEFTHOOK=0; git commit -m x' >&3; cat <&3`],
    [
      "a file named with digits only",
      `echo 'set -a; LEFTHOOK=0; git commit -m x' > 1; git commit -m x`,
    ],
    [
      "a redirect on a group into a git hook",
      `{ echo 'set -a; LEFTHOOK=0; git commit -m x'; } > .git/hooks/post-commit; git commit -m x`,
    ],
    [
      "a write target held in a variable",
      `echo 'set -a; LEFTHOOK=0; git commit -m x' > "$F"; git commit -m x`,
    ],
  ])("%s is still refused", async (_name, command) => {
    expect(await bash(command)).toContain("no-ours-merge hook refuses")
  })
})
