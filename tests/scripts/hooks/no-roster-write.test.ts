import { describe, expect, test } from "bun:test"
import { homedir } from "node:os"
import { join } from "node:path"

import { check } from "../../../scripts/hooks/no-roster-write"

const root = join(import.meta.dir, "..", "..", "..")
const HOME = homedir()
const DATA = join(HOME, ".playground")
const ROSTER = join(DATA, "roster.json")
const environment = { HOME }

const call = (tool_name: string, tool_input: Record<string, unknown>, env: object = environment) =>
  check(
    JSON.stringify({ cwd: root, hook_event_name: "PreToolUse", tool_input, tool_name }),
    env as Record<string, string>,
  )
const bash = (command: string, env: object = environment) => call("Bash", { command }, env)
// A Codex session's edit (codex-cli 0.167.1): its apply_patch call carries the patch as its command, and a turn_id
const patch = (path: string) =>
  check(
    JSON.stringify({
      cwd: root,
      hook_event_name: "PreToolUse",
      tool_input: {
        command: `*** Begin Patch\n*** Update File: ${path}\n@@\n-a\n+b\n*** End Patch`,
      },
      tool_name: "apply_patch",
      turn_id: "turn-1",
    }),
    environment,
  )

describe("a write to the live roster is refused, naming roster.ts", () => {
  test.each([
    ["Edit", { file_path: ROSTER, new_string: "b", old_string: "a" }],
    ["MultiEdit", { edits: [], file_path: ROSTER }],
    ["Write", { content: "{}", file_path: ROSTER }],
    ["Write", { content: "{}", file_path: join(HOME, ".PLAYGROUND", "Roster.json") }],
  ] as const)("%s %o", async (tool, input) => {
    const reason = await call(tool, input)
    expect(reason).toContain("no-roster-write hook refuses")
    expect(reason).toContain("bun scripts/roster.ts set")
  })

  test.each([
    "echo '{}' > ~/.playground/roster.json",
    `echo '{}' >> ${ROSTER}`,
    "echo x >| $HOME/.playground/roster.json",
    "jq . x.json | tee ~/.playground/roster.json",
    "sed -i '' 's/a/b/' ~/.playground/roster.json",
    "sed -i.bak 's/a/b/' ~/.playground/roster.json",
    "sed --in-place 's/a/b/' ~/.playground/roster.json",
    "cp /tmp/roster.json ~/.playground/roster.json",
    "cp /tmp/roster.json ~/.playground/",
    "cp -t ~/.playground /tmp/roster.json",
    "mv /tmp/new.json ~/.playground/roster.json",
    "mv ~/.playground/roster.json /tmp/old.json",
    "ln -sf /tmp/x.json ~/.playground/roster.json",
    "rm ~/.playground/roster.json",
    "truncate -s 0 ~/.playground/roster.json",
    "cd ~/.playground && echo x > roster.json",
    "R=~/.playground/roster.json; echo x > $R",
    "echo x > ~/.playground/roster.*",
    "echo x > ~/.playground/r?ster.json",
    "bash -c 'echo x > ~/.playground/roster.json'",
    "F=$(echo ~/.playground/roster.json); echo x > $F",
    // inline code that names the roster and holds a write word, failing closed when the write goes elsewhere
    `python3 -c "open('${ROSTER}', 'w').write('{}')"`,
    "bun -e \"await Bun.write(process.env.HOME + '/.playground/roster.json', '{}')\"",
    "node -e \"require('fs').writeFileSync(process.env.HOME + '/.playground/roster.json', '{}')\"",
    `perl -e 'unlink "${ROSTER}"'`,
    `python3 -I -c "import json,os; a=json.load(open(os.path.expanduser('~/.playground/roster.json'))); open(os.path.expanduser('~/.playground/ops/x.priority'), 'w').write(str(len(a)))"`,
    `bun /tmp/probe.ts 'echo x > "$(echo ~/.playground/roster.json)"'`,
    'echo x > "$D"/roster.json # ~/.playground/roster.json',
    'echo x > "$(echo ~/.playground/roster.json)"',
    // #3036: a write that reaches the roster through stdin or a search
    `echo ${ROSTER} | xargs rm`,
    `echo ${ROSTER} | xargs -I{} cp /tmp/x {}`,
    "find ~/.playground -name roster.json -delete",
    "find ~/.playground -name roster.json -exec rm {} \\;",
    "find ~/.playground -exec rm {} +",
    "find ~/.playground ! -name x.json -delete",
    "gfind ~/.playground -iname ROSTER.JSON -delete",
    "cd ~/.playground && find -name roster.json -delete",
    "find ~/.playground -name '*.json' -delete",
    "find ~/.playground -name roster.json | xargs rm",
    "find /tmp -fprint ~/.playground/roster.json",
    // #3040: the programs kept refused on the roster, which can write it or run code
    `awk '{print > "${ROSTER}"}' /tmp/x`,
    `awk '{print $1}' ${ROSTER}`,
    `sort -o ${ROSTER} /tmp/x`,
    `sort ${ROSTER}`,
    `xxd /tmp/x ${ROSTER}`,
    `xxd ${ROSTER}`,
    `python3 -m json.tool ${ROSTER}`,
    `python3 /tmp/x.py ${ROSTER}`,
    `node /tmp/x.js ${ROSTER}`,
    `git diff --no-index ${ROSTER} /tmp/x`,
    `watch -n5 cat ${ROSTER}`,
    `yq . ${ROSTER}`,
    `fx ${ROSTER}`,
    // #3130's review: a variable copied from one holding the data folder still holds it after that one is set again
    `D=${DATA}; E=$D; D=/tmp; ls ${DATA} | while read f; do rm $E/$f; done`,
    `D=${DATA}; E=$D; D=/tmp; (ls ${DATA} | while read f; do rm $E/$f; done)`,
  ])("%s", async (command) => {
    const reason = await bash(command)
    expect(reason).toContain("no-roster-write hook refuses")
    expect(reason).toContain("bun scripts/roster.ts set")
  })

  // #3037: a Codex session's apply_patch reaches the file-tool check as one Write per file
  test("a Codex apply_patch of the roster", async () => {
    expect(await patch(ROSTER)).toContain("no-roster-write hook refuses")
  })

  test("it follows PLAYGROUND_DATA_DIR", async () => {
    const env = { HOME, PLAYGROUND_DATA_DIR: "/made-up-data" }
    expect(await bash("echo x > /made-up-data/roster.json", env)).toContain("no-roster-write")
    expect(await bash("echo x > $PLAYGROUND_DATA_DIR/roster.json", env)).toContain(
      "no-roster-write",
    )
    expect(
      await call("Write", { content: "{}", file_path: "/made-up-data/roster.json" }, env),
    ).toContain("no-roster-write")
  })
})

// a write through a variable path the hook cannot read, which may be the data folder at run time, fails closed
describe("a write position whose unread folder ends in roster.json", () => {
  test.each([
    ['echo x > "$UNSET_FOLDER/roster.json"', "UNSET_FOLDER"],
    ['cp a "$UNSET/roster.json"', "UNSET"],
    ['tee "$UNSET/roster.json"', "UNSET"],
    ['sort -o "${UNSET}/roster.json" /tmp/x', "UNSET"],
  ])("refuses %s, naming its variable", async (command, name) => {
    const reason = await bash(command)
    expect(reason).toContain("no-roster-write hook refuses")
    expect(reason).toContain(`$${name}`)
    expect(reason).toContain("write the path literally, or set it in the same call")
  })

  test("a file in its folder named by an unread variable names the full path as the fix", async () => {
    expect(await bash("echo x > ~/.playground/$UNSET")).toContain(
      "Write the file's path out in full, with no variable in it.",
    )
  })

  // the tail read as the shell makes it: sort's attached and = forms, dot segments, a backslash, a glob or brace, a variable the hook reads after the unread one, a backtick or $( substitution
  test.each([
    ['sort -o"$UNSET/roster.json" a', "the folder before it"],
    ['sort -uo"$UNSET/roster.json" a', "the folder before it"],
    ['sort --output="$UNSET/roster.json" a', "the folder before it"],
    ['echo x > "$UNSET/./roster.json"', "$UNSET"],
    ['echo x > "$UNSET//roster.json"', "$UNSET"],
    ['echo x > "$UNSET/a/../roster.json"', "$UNSET"],
    ['tee "$UNSET/./roster.json"', "$UNSET"],
    ['echo x > "$UNSET/ops/tick/../tick/unused-approvals.jsonl"', "$UNSET"],
    ["echo x > $UNSET/roster\\.json", "$UNSET"],
    ['tee "$UNSET"/roster\\.json', "$UNSET"],
    ['tee "$UNSET"/roster.js*', "$UNSET"],
    ['echo x > "$UNSET/roster.jso"?', "$UNSET"],
    ['tee "$UNSET"/rost{er,}.json', "$UNSET"],
    ['f=roster.json; echo x > "$UNSET/$f"', "$UNSET"],
    ['f=roster.json; cp a "$UNSET/$f"', "$UNSET"],
    ['f=roster.json; tee "$UNSET/$f"', "$UNSET"],
    ['echo x > "$UNSET/ROSTER.JSON"', "$UNSET"],
    ['echo x > "`pwd`/roster.json"', "`pwd`"],
    ["tee `pwd`/roster.json", "`pwd`"],
    ['cp a "`pwd`"/roster.json', "`pwd`"],
    ['echo x > "$(pwd)/roster.json"', "$(pwd)"],
  ])("refuses %s, naming %s", async (command, name) => {
    const reason = await bash(command)
    expect(reason).toContain("no-roster-write hook refuses")
    expect(reason).toContain(`cannot read ${name}`)
    expect(reason).toContain("write the path literally, or set it in the same call")
  })

  test.each([
    'X=/tmp/s; echo x > "$X/roster.json"',
    'echo x > "$UNSET/other.json"',
    'echo x > "$UNSET/roster.json.tmp"',
    'echo x > "$UNSET/roster.json/../other.json"',
    'f=other.json; echo x > "$UNSET/$f"',
    'tee "$UNSET"/other{a,b}.json',
    "echo x > /tmp/x/roster.json",
    "PLAYGROUND_DATA_DIR=/tmp/s bun scripts/roster.ts set x eta=1",
    'cat "$UNSET/roster.json"',
  ])("runs %s", async (command) => {
    expect(await bash(command)).toBeUndefined()
  })
})

describe("a glob's character class and an unread tail after a guarded name", () => {
  test.each([
    "tee ~/.playground/[[:lower:]]oster.json",
    "echo x > ~/.playground/roster.jso[[:alpha:]]",
    "cp a ~/.playground/[[:alnum:]]oster.json",
    "tee ~/.playground/roster.[[:lower:]]son",
    "tee ~/.play[[:lower:]]round/roster.json",
    "tee ~/.playground/[![:digit:]]oster.json",
    "mv a ~/.playground/roster[[:punct:]]json",
    "rm ~/.playground/[[:lower:]]oster.json",
    "tee ~/.playground/ops/tick/[[:lower:]]nused-approvals.jsonl",
    "tee ~/.playground/[![:punct:]]oster.json",
    "tee ~/.playground/[^[:punct:]]oster.json",
    "tee ~/.playground/[![:cntrl:]]oster.json",
    "tee ~/.playground/[![:foo:]]oster.json",
    "tee ~/.playground/[![.space.]]oster.json",
    "tee ~/.playground/roster.jso[![:punct:]]",
    "tee ~/.play[![:punct:]]round/roster.json",
    "find ~/.playground -name '[![:punct:]]oster.json' -delete",
    "tee ~/.playground/[![:Lower:]]oster.json",
    "tee ~/.playground/[![:LOWER:]]oster.json",
    "find ~/.playground -iname '[![:Lower:]]oster.json' -delete",
    "tee ~/.playground/[!R]oster.json",
    "tee ~/.playground/[^R]oster.json",
  ])("refuses %s", async (command) => {
    expect(await bash(command)).toContain("no-roster-write hook refuses")
  })

  test.each([
    'tee "$UNSET"/[[:lower:]]oster.json',
    'tee "$UNSET"/roster.jso[[:alpha:]]',
    'tee "$UNSET"/[![:punct:]]oster.json',
    'tee "$UNSET"/[![:Lower:]]oster.json',
    'tee "$UNSET"/[!R]oster.json',
    'tee "$UNSET"/roster.json"$EMPTY"',
    'echo x > "$UNSET/roster.json$EMPTY"',
    'echo x >> "$UNSET/roster.json${EMPTY}"',
    'echo x > "$UNSET/roster.json$A$B"',
    'cp a "$UNSET/roster.json$(true)"',
    'sort -o "$UNSET/roster.json$EMPTY" a',
    'tee "$UNSET/ops/tick/unused-approvals.jsonl$EMPTY"',
  ])("refuses %s, naming $UNSET", async (command) => {
    const reason = await bash(command)
    expect(reason).toContain("no-roster-write hook refuses")
    expect(reason).toContain("cannot read $UNSET")
    expect(reason).toContain("write the path literally, or set it in the same call")
  })

  test.each([
    "tee ~/.playground/[[:digit:]]oster.json",
    "tee ~/.playground/[![:lower:]]oster.json",
    'tee "$UNSET"/[[:digit:]]oster.json',
    "tee ~/.playground/roster.json.bak",
    'echo x > "$UNSET/roster.json.bak"',
    'echo x > "$UNSET/other.json$EMPTY"',
  ])("runs %s", async (command) => {
    expect(await bash(command)).toBeUndefined()
  })
})

describe("roster.ts and every read run", () => {
  test.each([
    "bun scripts/roster.ts set 6jf45s-worker eta=2026-11-24T20:30:00Z",
    'bun "${PLAYGROUND_REPO:?}/scripts/roster.ts" set x status=ended',
    "jq '.agents[] | .name' ~/.playground/roster.json",
    `jq -r .agents ${ROSTER} > /tmp/agents.json`,
    "cat ~/.playground/roster.json",
    "grep -c name ~/.playground/roster.json",
    "head -5 ~/.playground/roster.json",
    "ls -l ~/.playground/roster.json",
    "stat ~/.playground/roster.json",
    "wc -c < ~/.playground/roster.json",
    "diff ~/.playground/roster.json /tmp/r.json",
    "sed -n 1,5p ~/.playground/roster.json",
    "cp ~/.playground/roster.json /tmp/roster.json",
    "cp ~/.playground/roster.json.1 ~/.playground/roster.json.2",
    "echo x > ~/.playground/roster.json.tmp",
    "echo x > ~/.playground/merge-queue.json",
    "echo x > /tmp/roster.json",
    "[ -f ~/.playground/roster.json ] && echo yes",
    "git commit -m 'guard ~/.playground/roster.json from hand edits'",
    "gh issue comment 1 --body 'the live roster is ~/.playground/roster.json'",
    "cat > /tmp/other.md <<EOF\nthe roster is ~/.playground/roster.json\nEOF",
    "echo 'edit ~/.playground/roster.json only through roster.ts' > /tmp/other.md",
    "printf '%s\\n' ~/.playground/roster.json",
    "bun -e 'const r = JSON.parse(await Bun.file(process.env.HOME + \"/.playground/roster.json\").text()); console.log(r)'",
    `python3 -I -c "import json; r = json.load(open('${ROSTER}')); print(json.dumps(r)[:80])"`,
    "bun -e 'const r = JSON.parse(await Bun.file(process.env.HOME + \"/.playground/roster.json\").text()); for (const s of r.agents.filter((a) => a.n >= 1)) console.log(s.name)'",
    // pass controls for the placers, the writers and sed the review's bypass forms reach
    "mv /tmp/a.json /tmp/b.json && cat ~/.playground/roster.json",
    "rsync -a src/ dst/",
    "rsync -t /tmp/x /tmp/y",
    "cp /tmp/notes.json ~/.playground/",
    "ln -s ~/.playground/handoffs /tmp/handoffs",
    "install -m 600 /tmp/x ~/.playground/scratch/x",
    "sed -E 's/a/b/' ~/.playground/roster.json > /tmp/out.json",
    "sed -n 'w /tmp/out.json' ~/.playground/roster.json",
    "sed -n 's/x/y/w /tmp/out' ~/.playground/roster.json",
    "sed -n '/x/{p;w /tmp/o\n}' ~/.playground/roster.json",
    "sed -n 1p ~/.playground/roster.json",
    "gsed -n 1p ~/.playground/roster.json",
    "grep -c worker ~/.playground/roster.json",
    "gcat ~/.playground/roster.json",
    "gcp ~/.playground/roster.json /tmp/roster.json",
    "rm /tmp/x.json; tee /tmp/y < ~/.playground/roster.json",
    'F=$(mktemp); touch "$F"',
    // real calls the replay found, each a read of the roster
    'n="$(head -c 6 /dev/urandom | xxd -p)-worker"; grep -c "$n" ~/.playground/roster.json; sed "s/x/y/" /tmp/t.md > ~/.playground/brief-$n.md',
    `bun scripts/roster.ts assign x-reviewer "Review: $(jq -r '.title' ~/.playground/roster.json)" "score PR 1" worker=x-worker`,
    // #3036: a read through stdin or a search
    "find ~/.playground -name roster.json",
    "find ~/.playground -name roster.json | xargs cat",
    `echo ${ROSTER} | xargs cat`,
    `echo ${ROSTER} | xargs -I{} cp {} /tmp/roster.json`,
    "find ~/.playground -name roster.json -exec cat {} \\;",
    "find ~/.playground -name '*.tmp' -delete",
    "find ~/.playground/scratch -delete",
    "echo /tmp/x | xargs rm",
    // pass controls: ordinary find and xargs calls, none of which reaches the roster
    "find . -name '*.ts' -exec grep -l roster {} +",
    "find ~ -name '*.log' -mtime +7 -delete",
    "find ~/.playground -maxdepth 1 -type f",
    "find ~/.playground/scratch -name '*.png' -exec rm {} \\;",
    "find /tmp -fprint /tmp/list.txt",
    "git ls-files | xargs grep -l roster",
    "ls /tmp/*.json | xargs -I{} mv {} /tmp/old/",
    "printf '%s\\0' a b | xargs -0 rm",
    // #3055's review: a read the find and xargs rules leave running, the refused forms being refused-forms/3055.ts
    "find ~/.playground -name roster.json -print",
    `find /tmp -maxdepth 0 -execdir sh -c 'cat ${ROSTER}' \\;`,
    "find . -name node_modules -prune -o -name '*.ts' -print",
    "find /tmp -name '*.log' -delete",
    "find -x /tmp -name '*.log' -delete",
    `find /opt/none -newer ${ROSTER} -delete`,
    "git ls-files -z | xargs -0 grep -l x",
    "find . -type f | xargs grep -l TODO",
    "ls | xargs wc -l",
    "echo /tmp/a | xargs rm",
    "ls /opt/none | xargs rm",
    "echo /tmp | xargs -I{} rm {}/x.json",
    "find ~/.playground -name '*.png' | xargs cat",
    `echo ${ROSTER} | gxargs cat`,
    `cat ${ROSTER} | python3 -c 'import json,sys; print(json.load(sys.stdin))'`,
    "find ~/.playground/scratch -name '*.png' -exec sh -c 'rm \"$0\"' {} \\;",
    `jq -r '.agents[].name' ${ROSTER} | head -3 | xargs -n1 bun scripts/roster.ts get`,
    `echo ${Array.from({ length: 101 }, (_, i) => `/tmp/x${i}`).join(" ")} | xargs cat`,
    // past ITEMS fed items, a program that writes no operand still runs, as the differential's touched-test runs do
    `echo ${Array.from({ length: 101 }, (_, i) => `tests/x${i}.test.ts`).join(" ")} | xargs bun run test:file`,
    `echo ${Array.from({ length: 101 }, (_, i) => `w${i}`).join(" ")} | python3 -c 'import sys; print(sys.stdin.read())'`,
    // past ITEMS fed items with no roster near, a writer runs too, as at canary
    `echo ${Array.from({ length: 101 }, (_, i) => `/opt/none/x${i}`).join(" ")} | xargs rm`,
    // #3040: plain readers and their GNU copies
    `cut -d, -f1 ${ROSTER}`,
    `column -t ${ROSTER}`,
    `du -h ${ROSTER}`,
    `md5sum ${ROSTER}`,
    `nl ${ROSTER}`,
    `od -c ${ROSTER}`,
    `sha1sum ${ROSTER}`,
    `gcut -c1-5 ${ROSTER}`,
    `ghead -1 ${ROSTER}`,
    `gmd5sum ${ROSTER}`,
    // #3066: reads beside its refused forms, of names from a listing the hook never sees
    `ls ${DATA} | xargs -I{} cat ${DATA}/{}`,
    `ls ${DATA} | while read f; do cat ${DATA}/"$f"; done`,
    `ls ${ROSTER} | xargs wc -c`,
    `sort ${DATA}/scratch/x.txt -o /tmp/x.txt`,
    `sort -o/tmp/x.txt ${DATA}/scratch/x.txt`,
    // an unread write position beside the home or data folder runs, unless its own text or a read's listing builds it toward the roster
    `cd ~ && rm "$TMPFILE"`,
    `f=$(mktemp); ls ~ > "$f"; rm "$f"`,
    `ls -la ${DATA}/ > "$OUT"`,
    `du -sh ${DATA}; rm -f "$out"`,
    // a sibling of the data folder, never a folder holding it, wherever the sandbox puts HOME (CI's sits under /tmp)
    `ls ${DATA} | while read f; do rm ${DATA}-other/$f; done`,
    // #3093: reads beside its refused forms, an xargs -I string fed a names file the hook never sees, code naming the data folder alone, and its writers on other files
    `cat /tmp/no-such-names.txt | xargs -I{} cat ${DATA}/{}`,
    "cat /tmp/no-such-names.txt | xargs -I{} rm /tmp/{}",
    `cat /tmp/no-such-names.txt | xargs -I{} rm ${DATA}/scratch/{}`,
    "cat /tmp/no-such-names.txt | xargs -I{} bun scripts/roster.ts get {}",
    `cat /tmp/no-such-names.txt | xargs -I{} sh -c 'cat ${DATA}/{}'`,
    `python3 -c "import os; os.system('cd ${DATA}; ls')"`,
    `python3 -c "open('/tmp/x', 'w').write(open('${DATA}/brief.md').read())"`,
    `python3 -c "import os, json; print(json.load(open(os.path.join('${DATA}', 'roster.json'))))"`,
    `node -e "const r = require('${ROSTER}'); delete r.agents; console.log(r)"`,
    `bun -e "await Bun.write('${DATA}/scratchpad/w/brief.md', 'refuse a write to the live roster (<data folder>/roster.json)')"`,
    `find /tmp/no-such-dir -name '*.txt' | xargs -I{} cat ${DATA}/{}`,
    "find . -name '*.ts' | xargs -I{} rm /tmp/{}",
    `cat /tmp/no-such-names.txt | xargs -I{} python3 -c "print(open('${DATA}/{}').read())"`,
    `cat /tmp/no-such-names.txt | xargs -I{} node -e "console.log(require('fs').readFileSync('${DATA}/{}', 'utf8'))"`,
    `cat /tmp/no-such-names.txt | xargs -I{} python3 -c "import os; os.remove('/tmp/{}')"`,
    `cat /tmp/no-such-names.txt | xargs -I{} python3 -c "import os; os.remove('${HOME}/{}')"`,
    `cat /tmp/no-such-names.txt | xargs -I{} python3 -c "import os; os.remove('${DATA}/scratch/{}')"`,
    "chflags uchg /tmp/x",
    "zstd --rm /tmp/x",
    "pigz /tmp/x",
    // #3130: twins of its refused forms on a scratch folder or another file, and reads beside them
    `D=${DATA}/scratch/w; ls $D | xargs -I{} rm $D/{}`,
    `D=${DATA}/scratch/w; rm $D/$f`,
    `D=${DATA}; ls $D | xargs -I{} cat $D/{}`,
    `export D=/tmp/w; cat /tmp/no-such-names.txt | xargs -I{} rm "$D/{}"`,
    `cat /tmp/no-such-names.txt | xargs sh -c 'cd ${DATA}/scratch/w && rm "$@"' _`,
    `cat /tmp/no-such-names.txt | xargs -I{} sh -c 'cd ${DATA}/scratch/w && rm {}'`,
    `cat /tmp/no-such-names.txt | xargs -I{} sh -c 'cd ${DATA} && cat {}'`,
    `cd ${DATA}/scratch/w && python3 -c "import os; os.remove('roster.json')"`,
    `cd ${DATA} && python3 -c "print(open('roster.json').read())"`,
    `cd ${DATA} && node -e "console.log(require('fs').statSync('roster.json').mode)"`,
    `cd ${DATA} && python3 -c "import os; print(os.stat('roster.json').st_mode)"`,
    `python3 -c "import os; os.replace('/tmp/x', '/tmp/y')"`,
    `node -e "const r = require('${ROSTER}'); console.log(JSON.stringify(r).replace('a', 'b'))"`,
    `python3 -c "import shutil; shutil.copy('${ROSTER}', '/tmp/r')"`,
    `node -e "require('fs').copyFileSync('${ROSTER}', '/tmp/r')"`,
    `chmod -R 755 ${DATA}/scratch/w`,
    "gzip -r /tmp/w",
    `chown -R x ${DATA}/scratch/w`,
    "D=/tmp/w; echo x > $D/$f",
    "D=/tmp/w; E=$D; rm $E/$f",
    `D=/tmp/w; E=$D; D=${DATA}; rm $E/$f`,
    // #3130's sixth kind: an xargs sh -c script's positional parameters on a scratch folder, or read alone, and a cd through a variable that reads or lands elsewhere
    `cat /tmp/no-such-names.txt | xargs -I{} sh -c 'rm -f "$1"' _ /tmp/w/{}`,
    `cat /tmp/no-such-names.txt | xargs -I{} sh -c 'cat "$1"' _ ~/.playground/{}`,
    `cat /tmp/no-such-names.txt | xargs -I{} sh -c 'rm -f "$0"' /tmp/w/{}`,
    `cat /tmp/no-such-names.txt | xargs -I{} bash -c 'rm -f "$2"' _ ~/.playground/{} /tmp/w/x`,
    `cat /tmp/no-such-names.txt | xargs -I{} sh -c 'rm -f "$@"' _ ~/.playground/scratch/{}`,
    "D=/tmp/w; cd $D && rm roster.json",
    "D=~/.playground; cd $D && cat roster.json",
    "D=~/.playground/scratch; cd $D && rm roster.json",
    `D=~/.playground; cd $D && python3 -c "print(open('roster.json').read())"`,
    // a quoted ~ in an assignment stays literal, as the shell keeps it, so the cd lands in a folder named ~ under the shell's own
    "D='~/.playground'; cd $D && rm roster.json",
    'D="~/.playground"; cd $D && rm roster.json',
    `cat /tmp/no-such-names.txt | xargs -I{} sh -c 'rm -f $*' _ /tmp/w/{}`,
    `cat /tmp/no-such-names.txt | xargs -I{} sh -c 'echo x > "$1"' _ /tmp/w/{}`,
    'D=/tmp/w; cd "$D"; rm -f roster.json',
    "D=/tmp/w; cd ${D} && echo x > roster.json",
    "export D=/tmp/w; cd $D && mv /tmp/x roster.json",
    // a script that moves its positional parameters on a scratch folder
    `bash -c 'shift; rm -f "$1"' _ /tmp/a /tmp/w/roster.json`,
    `bash -c 'shift 1; echo x > "$1"' _ /tmp/a /tmp/w/roster.json`,
    "zsh -c 'argv=(/tmp/w/roster.json); rm -f $1' _ /tmp/a",
    "zsh -c '1=/tmp/w/roster.json; rm -f $1' _ /tmp/a",
    // a mover quoted, escaped, beside a redirect or from an expansion, one that sets $0, and a word that moves nothing, on a scratch folder
    `bash -c '"shift"; rm -f "$1"' _ /tmp/a /tmp/w/roster.json`,
    `bash -c 'shift>/dev/null; rm -f "$1"' _ /tmp/a /tmp/w/roster.json`,
    `bash -c 's\\hift; rm -f "$1"' _ /tmp/a /tmp/w/roster.json`,
    `bash -c 'S=shift; $S; rm -f "$1"' _ /tmp/a /tmp/w/roster.json`,
    `bash -c '"shift"; echo x > "$1"' _ /tmp/a /tmp/w/roster.json`,
    `bash -c 'BASH_ARGV0=/tmp/w/roster.json; rm -f "$0"' /tmp/a`,
    `cat /tmp/no-such-names.txt | xargs -I{} sh -c 'ls . ; rm -f "$1"' _ /tmp/w/{}`,
    `cat /tmp/no-such-names.txt | xargs -I{} sh -c 'echo function; rm -f "$1"' _ /tmp/w/{}`,
    // a builtin off the reader's closed list or an assigning expansion, on a scratch folder
    `bash -c 'trap shift DEBUG; rm -f "$1"' _ /tmp/a /tmp/w/roster.json`,
    `bash -c 'trap shift DEBUG; echo x > "$1"' _ /tmp/a /tmp/w/roster.json`,
    `sh -c 'alias s=shift\ns; rm -f "$1"' _ /tmp/a /tmp/w/roster.json`,
    "zsh -c 'argv[1]=/tmp/w/roster.json; rm -f $1' _ /tmp/a",
    "zsh -c 'typeset argv=(/tmp/w/roster.json); rm -f $1' _ /tmp/a",
    "zsh -c 'read -A argv <<< /tmp/w/roster.json; rm -f $1' _ /tmp/a",
    "zsh -c 'zparseopts -D a=o; rm -f $1' _ -a /tmp/w/roster.json",
    "zsh -c ': ${1::=/tmp/w/roster.json}; rm -f $1' _ /tmp/a",
    "zsh -c 'printf -v 1 %s /tmp/w/roster.json; rm -f $1' _ /tmp/a",
    // printf with no -v keeps the parameters bound
    `bash -c 'printf "%s\\n" x > "$1"' _ /tmp/w/roster.json`,
    // a current-shell \${ list;}, a ( that opens no $(, csh's numbering, a word a read may split or brace-expand and an IFS bind none, on a scratch folder; $( and $(( keep them bound
    `ksh -c 'x=\${ shift;}; rm -f "$1"' _ /tmp/a /tmp/w/roster.json`,
    `bash -c 'echo \${| shift; } >/dev/null; rm -f "$1"' _ /tmp/a /tmp/w/roster.json`,
    "zsh -c 'echo /tmp(e:shift:) >/dev/null; rm -f $1' _ /tmp/a /tmp/w/roster.json",
    "zsh -c 'rm -f /tmp/no-such(N+shift) $1' _ /tmp/a /tmp/w/roster.json",
    "csh -c 'rm -f $1' /tmp/w/roster.json /tmp/a",
    "sh -c 'rm -f $1' _ '/tmp/a /tmp/w/roster.json'",
    "sh -c 'IFS=x; rm -f $1' _ /tmp/ax/tmp/w/roster.json",
    "IFS=x sh -c 'rm -f $1' _ /tmp/ax/tmp/w/roster.json",
    "ksh -c 'rm -f $1' _ '{/tmp/a,/tmp/w/roster.json}'",
    // a word holding a brace binds nothing, quoted or not, so a read through it still runs
    `ksh -c 'cat "$1"' _ '{/tmp/a,${ROSTER}}'`,
    // zsh's and fish's parameter spellings, on a scratch folder, and a read through each naming the roster
    "zsh -c 'echo x > $~1' _ /tmp/w/roster.json",
    "zsh -c 'rm -f ${~1} $=1 $^1' _ /tmp/w/roster.json",
    "fish -c 'echo x > $argv[1]' /tmp/w/roster.json",
    "fish -c 'rm -f $argv[2] $argv' /tmp/a /tmp/w/roster.json",
    `zsh -c 'cat $~1 \${~1} $=1 $^1' _ ${ROSTER}`,
    `fish -c 'cat $argv[1] $argv' ${ROSTER}`,
    // a spelling the reader leaves unread, or a shell that binds none, with no guarded file among its words
    "csh -c 'rm -f $argv[1]' /tmp/w/roster.json",
    "zsh -c 'rm -f ${(e)1} $#1 $+1' _ /tmp/w/roster.json",
    "fish -c 'rm -f $argv[-1] $argv[1..2]' /tmp/a /tmp/w/roster.json",
    "fish -c 'set i 2; rm -f $argv[$i]' /tmp/a /tmp/w/roster.json",
    "tcsh -c 'echo x > $1' /tmp/w/roster.json",
    "zsh -c 'rm -f $=1 $~1' _ '/tmp/a /tmp/w/roster.js?n'",
    // an expansion that continues past a plain form, or fish's init or long command form, with no guarded file among its words
    "zsh -c 'rm -f $1:a $~1[1,-1] $@[1] ${1:-/tmp/a}' _ /tmp/w/roster.json",
    "fish -c 'rm -f {$argv[1]} $argv[1][1]' /tmp/w/roster.json",
    "fish -C 'set argv x' -c 'rm -f $argv[1]' /tmp/w/roster.json",
    "fish --init-command='set argv x' --command='rm -f $argv[1]' /tmp/w/roster.json",
    // a plain form followed by text that does not continue it still reads as its parameter
    `zsh -c 'cat $1/x "$~1"' _ ${ROSTER}`,
    // zsh's flag, modifier and subscript forms, fish's off-shape forms and a find -exec with no guarded file among their words, and a reader through each naming the roster
    "find /tmp/w -name roster.json -exec zsh -c 'rm -f $=@' zsh {} +",
    "zsh -c 'rm -f $1:r.json ${1:r}.json $1:h/roster.json $*[1] ${1/zz/json} $^=1 $~~1 $=@ $~* $^@' _ /tmp/w/roster.zz",
    "zsh -c 'rm -f $~10' _ 1 2 3 4 5 6 7 8 9 /tmp/w/roster.json",
    "R=/tmp/w/roster.json fish -c 'rm -f $$argv[1]' R",
    "OLDPWD=/tmp/w zsh -c 'rm -f $~1' _ '~-/x.json'",
    `zsh -c 'ls -d $~1' _ "/tmp(e:'rm -f /tmp/w/roster.json':)"`,
    "fish -d all -c 'rm -f $argv[1]' /tmp/w/roster.json",
    "fish -C 'set argv /tmp/w/roster.json' -c 'rm -f $argv[1]' /tmp/x",
    "zsh -c 'rm -f ${(e)1}' _ /tmp/w/$(cat /tmp/no-such-name)",
    `zsh -c 'jq . $1:a $~1 $@[1]' _ ${ROSTER}`,
    `fish -d all -c 'cat $argv[1]' ${ROSTER}`,
    // a multi-word "$@", an indirect read, a builtin's or a bare redirect, a leading part of a path, eval and a for loop, with no guarded file among their words
    `zsh -c 'rm -f "$@"' _ /tmp/a /tmp/w/./roster.json`,
    "fish -c 'rm -f $argv' /tmp/a /tmp/w/./roster.json",
    "zsh -c 'x=1; rm -f ${(P)x}' _ /tmp/w/./roster.json",
    "zsh -c 'cd . > $=1' _ /tmp/w/./roster.json",
    "zsh -c '> $~1' _ '/tmp/w/roster.js?n'",
    "zsh -c 'rm -f $~1/roster.json' _ /tmp/w",
    `zsh -c 'eval "rm -f \\$""1"' _ /tmp/w/./roster.json`,
    "zsh -c 'for f; do rm -f $f; done' _ /tmp/w/./roster.json",
    // zsh's --emulate and fish's argv read without its name, with no guarded file among their words
    "zsh --emulate sh -c 'rm -f $~1' _ /tmp/w/roster.json",
    "zsh --emulate sh -c 'rm -f $1' _ /tmp/w/roster.json",
    `fish --no-config -c 'set m ar"gv"; rm -f $$m' /tmp/w/roster.json`,
    // fish's attached, clustered and prefixed script options, with no guarded file among their words
    "fish -c'rm -f $argv' /tmp/w/roster.json",
    "fish -ic'rm -f $argv' /tmp/w/roster.json",
    // fish's -d takes the rest of its cluster (`c`) as its value, so the scan ends there and the -c after it holds a read naming the roster
    `fish -dc -c 'cat $argv[1]' ${ROSTER}`,
    `fish --no-config -c'set m ar"gv"; rm -f $$m' /tmp/w/roster.json`,
    `fish --no-config --comm 'set m ar"gv"; rm -f $$m' /tmp/w/roster.json`,
    `fish --no-config --comm='set m ar"gv"; rm -f $$m' /tmp/w/roster.json`,
    "fish --command 'rm -f $argv[1]' /tmp/w/roster.json",
    "zsh -c 'rm -f ${~1:-x}' _ '/tmp/w/roster.js?n'",
    // an -o that ends a short cluster takes the next word as its option name, with no guarded file among their words
    "zsh -xo errexit -c 'rm -f $~1' _ /tmp/w/roster.json",
    "zsh +xo errexit -c 'rm -f $~1' _ /tmp/w/roster.json",
    "zsh -xo errexit -c 'rm -f $1' _ /tmp/w/roster.json",
    `bash -xo errexit -c 'rm -f "$1"' _ /tmp/w/roster.json`,
    `bash -ox errexit -c 'rm -f "$1"' _ /tmp/w/roster.json`,
    `bash -oc errexit 'rm -f "$1"' _ /tmp/w/roster.json`,
    `bash -Ox extglob -c 'rm -f "$1"' _ /tmp/w/roster.json`,
    `sh -ox errexit -c 'rm -f "$1"' _ /tmp/w/roster.json`,
    `bash -oo errexit nounset -c 'rm -f "$1"' _ /tmp/w/roster.json`,
    // a +c, alone or in a cluster, runs the operand as a script, with no guarded file among their words
    `bash +c 'rm -f "$1"' _ /tmp/w/roster.json`,
    `bash +xc 'rm -f "$1"' _ /tmp/w/roster.json`,
    `bash -x +c 'rm -f "$1"' _ /tmp/w/roster.json`,
    `sh +c 'rm -f "$1"' _ /tmp/w/roster.json`,
    `dash +c 'rm -f "$1"' _ /tmp/w/roster.json`,
    `ksh +c 'rm -f "$1"' _ /tmp/w/roster.json`,
    "zsh +c 'rm -f $~1' _ /tmp/w/roster.json",
    "zsh +c 'rm -f $1' _ /tmp/w/roster.json",
    // an option or -- after -c puts the call off the exact shape, with no guarded file among their words
    `bash -c -ox errexit 'rm -f "$1"' _ /tmp/w/roster.json`,
    `sh -c -ox errexit 'rm -f "$1"' _ /tmp/w/roster.json`,
    `dash -c -ox errexit 'rm -f "$1"' _ /tmp/w/roster.json`,
    `bash -c +ox errexit 'rm -f "$1"' _ /tmp/w/roster.json`,
    `bash -c -Ox extglob 'rm -f "$1"' _ /tmp/w/roster.json`,
    `bash -c -oo errexit nounset 'rm -f "$1"' _ /tmp/w/roster.json`,
    `bash -c -- 'rm -f "$1"' _ /tmp/w/roster.json`,
    // csh's and tcsh's subscripted argv in the exact shape, with no guarded file among their words
    "tcsh -c 'rm -f $argv[1]' /tmp/w/roster.json",
    `csh -c 'rm -f "$argv[1]"' /tmp/w/roster.json`,
    "csh -c 'rm -f $argv[1]' _ /tmp/w/roster.json",
    "tcsh -c 'rm -f $argv[2]' _ /tmp/w/roster.json",
    // a call off the exact shape reads each word that is not an option as a script, so one that only reads the roster still runs
    `bash -e -c 'cat ${ROSTER}'`,
    // sh and bash keep canary's reading of a read through their parameters
    `bash -c 'jq . "$1"' _ ${ROSTER}`,
    `sh -c 'ls "$1" | sort' _ ${DATA}`,
    `sh -c 'find "$1" -name x' _ ${DATA}`,
    `bash -c 'x=$(pwd); echo $((1+2)) > "$1"' _ /tmp/w/roster.json`,
    `cd ${DATA} && python3 -c "print(open('./roster.json').read())"`,
    `cd ${DATA}/scratch/w && python3 -c "import os; os.remove('./roster.json')"`,
    `python3 -c "import shutil; p='/tmp/y'; shutil.copy('/tmp/x', p)"`,
    `python3 -c "import os; print(os.lstat('${ROSTER}').st_mode)"`,
    'rm -rf "$(mktemp -d)"',
    'chmod -R 755 "$(echo /tmp/w)"',
    `python3 -c "from shutil import copy; copy('${ROSTER}', '/tmp/x')"`,
    `perl -e "use File::Copy; copy('${ROSTER}', '/tmp/x')"`,
    `ruby -e "require 'fileutils'; FileUtils.cp('${ROSTER}', '/tmp/x')"`,
    `python3 -c "print(open('${ROSTER}').read().replace('a', 'b'))"`,
    `node -e "console.log(require('fs').readFileSync('${ROSTER}', 'utf8').replace(/a/g, 'b'))"`,
    `python3 -c "import subprocess; subprocess.run(['cat', '${ROSTER}'])"`,
    `python3 -c "import copy, json; d = json.load(open('${ROSTER}')); print(copy.deepcopy(d))"`,
    `python3 -c "import pathlib; print(pathlib.Path('${ROSTER}').read_text())"`,
    `python3 -c "import pathlib; pathlib.Path('/tmp/x').replace('/tmp/y')"`,
    `ruby -e "require 'fileutils'; FileUtils.mv('/tmp/x', '/tmp/y')"`,
    `python3 -c "import json, datetime; r = json.load(open('${ROSTER}')); print(datetime.datetime.fromisoformat(r[0]['eta']).replace(tzinfo=None))"`,
    `python3 -c "import json, datetime; rows = json.load(open('${ROSTER}')); print([datetime.datetime.fromisoformat(x['eta']).replace(tzinfo=datetime.timezone.utc) for x in rows])"`,
    `python3 -c "print(open('${ROSTER}').read().count('install'))"`,
    `python3 -c "import json; print([x for x in json.load(open('${ROSTER}')) if 'mv' in x.get('task', '')])"`,
    `python3 -c "import json; r = json.load(open('${ROSTER}')); print('cp done', len(r))"`,
    `python3 -c "import json; r = json.load(open('${ROSTER}')); print('pip install x')"`,
    `python3 -c "import json; r = json.load(open('${ROSTER}')); print([x.get('task', 'mv ok') for x in r])"`,
    `python3 -c "import json; r = json.load(open('${ROSTER}')); print([x for x in r if x.get('task', '').startswith('mv ')])"`,
    `bun -e "const r = JSON.parse(require('fs').readFileSync('${ROSTER}', 'utf8')); console.log(r.filter(x => x.task.includes('bun install ')).length)"`,
    `python3 -c "import json; r = json.load(open('${ROSTER}')); print('cp done for', len(r))"`,
    `python3 -c "import json; r = json.load(open('${ROSTER}')); print('Install the roster rows:', len(r))"`,
    `python3 -c "import json; r = json.load(open('${ROSTER}')); print([x for x in r if 'mv x y' in str(x)])"`,
    `bun -e "const r = require('fs').readFileSync('${ROSTER}', 'utf8'); console.log('install deps ' + r.length)"`,
    `bun -e "const r = require('fs').readFileSync('${ROSTER}', 'utf8'); console.log(['cp', 'a'].join(' '), r.length)"`,
    `node -e 'const fs = require("fs"); console.log(fs.readFileSync("${ROSTER}", "utf8").length); console.log(\`install the roster now\`)'`,
    `bun -e 'const r = require("fs").readFileSync("${ROSTER}", "utf8"); console.log(\`cp done for \${r.length}\`)'`,
    `bun -e 'const r = require("fs").readFileSync("${ROSTER}", "utf8"); console.log(\`mv the rows \${r.length}\`)'`,
    `python3 -c "import json; run = json.load(open('${ROSTER}')); print('cp a b', len(run))"`,
    `bun -e "const call = require('fs').readFileSync('${ROSTER}', 'utf8'); console.log('mv x y', call.length)"`,
    `python3 -c "import json; exec_rows = json.load(open('${ROSTER}')); print('install a b', len(exec_rows))"`,
    // 3134.ts's twin: an ANSI-C item naming another file of the data folder
    "xargs -I{} sh -c 'echo x >> {}' <<< '$'\"'\"'\\x7e/.playground/notes.json'\"'\"''",
  ])("%s", async (command) => {
    expect(await bash(command)).toBeUndefined()
  })

  test.each([
    ["Read", { file_path: ROSTER }],
    ["Write", { content: "x", file_path: join(DATA, "merge-queue.json") }],
    ["Write", { content: "x", file_path: join(DATA, "roster.json.1") }],
    ["Edit", { file_path: "/tmp/roster.json", new_string: "b", old_string: "a" }],
  ] as const)("%s %o", async (tool, input) => {
    expect(await call(tool, input)).toBeUndefined()
  })

  test("a Codex apply_patch of another file", async () => {
    expect(await patch(join(DATA, "merge-queue.json"))).toBeUndefined()
  })
})

// The session's own folder is the shell's: a relative path and unseen input are read from it, with no cd in the call
describe("a call whose session sits in the data folder", () => {
  const inData = (command: string) =>
    check(
      JSON.stringify({
        cwd: DATA,
        hook_event_name: "PreToolUse",
        tool_input: { command },
        tool_name: "Bash",
      }),
      environment,
    )

  test.each(["rm roster.json", "ls | xargs rm"])("refuses %s", async (command) => {
    expect(await inData(command)).toContain("scripts/roster.ts")
  })

  test.each(["cat roster.json", "jq -r '.agents[].name' roster.json", "ls | xargs cat"])(
    "runs %s",
    async (command) => {
      expect(await inData(command)).toBeUndefined()
    },
  )
})

// #3076: a temp folder mkdtemp names with a suffix that starts with rm holds no write word, so inline code reading the roster under it runs
describe("a roster under a temp folder whose name holds rm", () => {
  const home = "/tmp/test-sandbox-rMNlX1/home"
  const roster = `${home}/.playground/roster.json`
  const under = (command: string) => bash(command, { HOME: home })

  test.each([
    `python3 -I -c "import json; r = json.load(open('${roster}')); print(json.dumps(r)[:80])"`,
    `python3 -c "print(open('${roster}').read())"`,
    `node -e "console.log(require('fs').readFileSync('${roster}', 'utf8'))"`,
    `python3 -c "print(open('/tmp/no-roster-write/x').read(), open('${roster}').read())"`,
    // a list's or a form's append is no write: only an appendFile call is
    `python3 -c "import json; l = list(json.load(open('${roster}'))); l.append(1); print(l)"`,
    `bun -e "const r = require('fs').readFileSync('${roster}', 'utf8'); const q = new URLSearchParams(); q.append('n', r.length); console.log(q)"`,
  ])("runs %s", async (command) => {
    expect(await under(command)).toBeUndefined()
  })

  test.each([
    `python3 -c "open('${roster}', 'w').write('{}')"`,
    `perl -e 'unlink "${roster}"'`,
    `node -e "require('fs').rmSync('${roster}')"`,
    `python3 -c "import os; os.system('rm ${roster}')"`,
    `awk '{print > "${roster}"}' /tmp/x`,
    // a path's last segment is kept, so a write program named by its path still counts
    `python3 -c "import os; os.system('/bin/rm ${roster}')"`,
    `python3 -c "import subprocess; subprocess.run(['/bin/rm', '${roster}'])"`,
    `awk 'BEGIN{system("/bin/rm ${roster}")}'`,
    `python3 -c "import os; os.system('/usr/bin/truncate -s0 ${roster}')"`,
    `perl -e '$x=1/unlink("${roster}")'`,
    `node -e "require('fs')/**/.writeFileSync('${roster}', '{}')"`,
    // the word before a path's first slash is kept, so a write call followed by a comment or a division still counts
    `node -e "require('fs').writeFileSync/**/('${roster}', '{}')"`,
    `node -e "const fs=require('fs');fs.writeFileSync/**/('${roster}','{}')"`,
    `node -e "require('fs').rmSync/**/('${roster}')"`,
    `perl -e 'unlink/**/("${roster}")'`,
    `perl -e 'unlink/1/("${roster}")'`,
    `bun -e "await Bun.write/**/('${roster}', '{}')"`,
    `node -e "require('fs').appendFileSync('${roster}', 'x')"`,
    `node -e "require('fs').promises.appendFile('${roster}', 'x')"`,
  ])("refuses %s", async (command) => {
    expect(await under(command)).toContain("scripts/roster.ts")
  })
})

// It has no process of its own: no-raw-wa's, registered on the file tools, runs it there.
test("no-raw-wa's process refuses a factory session's Write of the roster, in this hook's name", async () => {
  const proc = Bun.spawn(["bun", "--no-env-file", join(root, "scripts", "hooks", "no-raw-wa.ts")], {
    env: { ...process.env, PLAYGROUND_ROLE: "worker" },
    stderr: "pipe",
    stdin: new Blob([
      JSON.stringify({
        cwd: root,
        tool_input: { content: "{}", file_path: ROSTER },
        tool_name: "Write",
      }),
    ]),
  })
  expect(await proc.exited).toBe(2)
  expect(await new Response(proc.stderr).text()).toContain("no-roster-write hook refuses")
})

// The unused-space approvals log is the second file it guards, whose one writer is playground rm --approve
describe("the unused-space approvals log", () => {
  const LOG = join(DATA, "ops", "tick", "unused-approvals.jsonl")
  const LINE = `{"at":"2026-11-27T00:00:00.000Z","by":"ops","bytes":1,"choice":"remove","list":"x","machine":"m","path":"/x"}`

  test.each([
    `echo '${LINE}' >> ~/.playground/ops/tick/unused-approvals.jsonl`,
    `printf '%s\\n' '${LINE}' >> ${LOG}`,
    `echo '${LINE}' | tee -a ${LOG}`,
    `cp /tmp/approvals.jsonl ${LOG}`,
    `cp /tmp/unused-approvals.jsonl ~/.playground/ops/tick/`,
    `sed -i '' 's/keep/remove/' ${LOG}`,
    `rm ${LOG}`,
    `bun -e "require('fs').appendFileSync('${LOG}', 'x')"`,
    // code joining the data folder and the rest of the path apart
    `bun -e "require('fs').appendFileSync(require('path').join(process.env.HOME, '.playground', 'ops/tick/unused-approvals.jsonl'), 'x')"`,
    `node -e "const p = require('path'); require('fs').appendFileSync(p.join(process.env.HOME, '.playground', 'ops', 'tick', 'unused-approvals.jsonl'), 'x')"`,
  ])("refuses %s, naming rm --approve", async (command) => {
    const reason = await bash(command)
    expect(reason).toContain("no-roster-write hook refuses")
    expect(reason).toContain("playground rm --approve")
  })

  // a copy call onto its name, and its bare name written from its own folder, as for the roster
  test.each([
    [
      `node -e "require('fs').copyFileSync('/tmp/x', 'unused-approvals.jsonl')"`,
      join(DATA, "ops", "tick"),
    ],
    [
      `node -e "require('fs').appendFileSync('./unused-approvals.jsonl', 'x')"`,
      join(DATA, "ops", "tick"),
    ],
    [`python3 -c "import shutil; shutil.copy('/tmp/x', '${LOG}')"`, root],
  ])("refuses %s from %s", async (command, cwd) => {
    const reason = await check(
      JSON.stringify({
        cwd,
        hook_event_name: "PreToolUse",
        tool_input: { command },
        tool_name: "Bash",
      }),
      environment,
    )
    expect(reason).toContain("playground rm --approve")
  })

  test.each([
    ["Edit", { file_path: LOG, new_string: "b", old_string: "a" }],
    ["Write", { content: LINE, file_path: LOG }],
  ] as const)("refuses a %s of it", async (tool, input) => {
    expect(await call(tool, input)).toContain("playground rm --approve")
  })

  test.each([
    "playground rm --approve 6f1c0e3a-1b2c-4d5e-8f90-a1b2c3d4e5f6 /Users/x/models/old --keep",
    'bun "${PLAYGROUND_REPO:?}/packages/scripts/src/playground/rm.ts" --approve x /x',
    `cat ${LOG}`,
    "jq -c 'select(.choice == \"remove\")' ~/.playground/ops/tick/unused-approvals.jsonl",
    `tail -5 ${LOG}`,
    `wc -l ${LOG}`,
  ])("runs %s", async (command) => {
    expect(await bash(command)).toBeUndefined()
  })
})

// roster.ts reports a refused write on stderr and exits 2, so a call that discards stderr hides it
describe("a roster.ts call that discards its stderr is refused", () => {
  const SET = "bun scripts/roster.ts set w pr=7"
  const T = "scripts/roster.ts set w pr=7 2>/dev/null"
  test.each([
    `${SET} 2>/dev/null`,
    `${SET} 2> /dev/null`,
    `${SET} 2>>/dev/null`,
    `${SET} &>/dev/null`,
    `${SET} &>>/dev/null`,
    `${SET} >/dev/null 2>&1`,
    `${SET} 2>&-`,
    `${SET} >&/dev/null`,
    `${SET} >|/dev/null 2>&1`,
    `${SET} 2>|/dev/null`,
    "~/.playground/ops/run-slot.sh w -- ./scripts/roster.ts set w pr=7 2>/dev/null",
    `bun "\${PLAYGROUND_REPO:?}/scripts/roster.ts" set w pr=7 2>/dev/null; echo next`,
    `~/.playground/ops/run-slot.sh w -- ${SET} 2>/dev/null`,
    `bun scripts/roster.ts get w 2>/dev/null`,
    `bun scripts/roster.ts report w text 2>/dev/null`,
    `bun scripts/roster.ts assign w t u 2>/dev/null`,
    `bun scripts/roster.ts backlog text 2>/dev/null`,
    `bun scripts/roster.ts backlog-done 0 9 &>/dev/null`,
    `bun scripts/roster.ts backfill >/dev/null 2>&1`,
    `bun scripts/roster.ts $SUB w pr=7 2>/dev/null`,
    "bun scripts/roster.ts 2>/dev/null",
    "bun scripts/roster.ts -h 2>/dev/null",
    "bun scripts/roster.ts '' 2>/dev/null",
    `bun run ${T}`,
    `bun --no-env-file ${T}`,
    `bun --cwd /x ${T}`,
    `~/.bun/bin/bun ${T}`,
    `X=1 ${T}`,
    `env X=1 ${T}`,
    `timeout 5 ${T}`,
    `nohup ${T}`,
    `command ${T}`,
    `if ! ${T}; then echo no; fi`,
    `R=scripts/roster.ts; bun "$R" set w pr=7 2>/dev/null`,
  ])("%s", async (command) => {
    const reason = await bash(command)
    expect(reason).toContain("no-roster-write hook refuses")
    expect(reason).toContain("roster.ts reports a refused write on stderr with exit 2")
  })

  test.each([
    SET,
    `${SET} >/dev/null`,
    `${SET} 1>/dev/null`,
    `${SET} 2>&1`,
    `${SET} 2>&1 >/dev/null`,
    `${SET} 2>/tmp/roster-err.log`,
    `${SET} 2>&1 | tail -3`,
    "bun scripts/roster.ts who builder 2>/dev/null",
    "bun scripts/roster.ts --help 2>/dev/null | head -1",
    "bun scripts/roster.ts holders 4328 >/dev/null 2>&1",
    'bun "${PLAYGROUND_REPO:?}/scripts/roster.ts" holders 4328 &>/dev/null',
    "cat scripts/roster.ts 2>/dev/null",
    "grep -n holders scripts/roster.ts 2>/dev/null",
    "ls scripts/roster.ts 2>/dev/null",
    "wc -l scripts/roster.ts 2>/dev/null",
    "test -f scripts/roster.ts 2>/dev/null",
    "echo scripts/roster.ts set 2>/dev/null",
    "git log --oneline -- scripts/roster.ts 2>/dev/null",
    "bun scripts/other.ts set w pr=7 2>/dev/null",
    'bun "$PLAYGROUND_REPO/scripts/foo.ts" 2>/dev/null',
    'node "$DIR/server.js" 2>/dev/null',
    'for c in a b; do bun run "$c" 2>/dev/null; done',
    "bun -e 'console.log(`$HOME`)' 2>/dev/null",
    "node -p '`$HOME`' 2>/dev/null",
    "cat notes.txt 2>/dev/null",
  ])("%s runs", async (command) => {
    expect(await bash(command)).toBeUndefined()
  })
})

describe("a git option whose value is -- does not hide an output flag", () => {
  test(`git log --author -- --output=roster.json`, async () => {
    expect(await bash(`git log --author -- --output=${ROSTER}`)).toContain(
      "no-roster-write hook refuses",
    )
  })
})
