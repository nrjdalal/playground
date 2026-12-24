import { describe, expect, test } from "bun:test"

import { check } from "../../../scripts/hooks/no-keepalive-watcher"

const input = (command: unknown, tool = "Bash") =>
  JSON.stringify({
    cwd: "/tmp",
    hook_event_name: "PreToolUse",
    tool_input: { command },
    tool_name: tool,
  })

describe("a reachability watcher the shell runs in a loop or detached is refused, naming the one-shot", () => {
  test.each([
    "while true; do playground alerts-wait dispatcher; done",
    "while :; do playground alerts-wait ops; sleep 1; done",
    "until playground alerts-wait builder; do sleep 5; done",
    "for i in 1 2 3; do playground alerts-wait ops; done",
    "nohup playground alerts-wait ops > /tmp/ops.log 2>&1 &",
    "setsid playground alerts-wait ops",
    "playground alerts-wait ops &",
    "playground alerts-wait ops & echo started",
    "playground alerts-wait ops > /tmp/ops.log 2>&1 &",
    "playground alerts-wait ops &!",
    "playground alerts-wait ops & disown",
    "bun packages/scripts/src/playground/cli.ts alerts-wait ops & disown",
    'tmux new -d -s watch "playground alerts-wait ops"',
    "screen -dmS watch playground alerts-wait ops",
    'echo "* * * * * playground alerts-wait ops" | crontab -',
    "systemd-run --user playground alerts-wait ops",
    "watch -n 5 playground alerts-wait ops",
    "bash -c 'playground alerts-wait ops' &",
    "bash -c 'while true; do playground alerts-wait ops; done'",
    // a lone & that ends a list the watcher sits in: a group, a brace group, a chain, a pipeline
    "(playground alerts-wait ops) &",
    "{ playground alerts-wait ops; } &",
    "playground alerts-wait ops && echo done &",
    "playground alerts-wait ops || true &",
    "playground alerts-wait ops | tee /tmp/a.log &",
    "playground alerts-wait ops < /dev/null | tee /tmp/a.log & disown",
    "(cd /tmp && playground alerts-wait ops) > /tmp/a 2>&1 &",
    // the watcher as a loop's condition
    'while line=$(playground alerts-wait ops); do echo "$line"; done',
    "until line=$(playground alerts-wait ops); do sleep 1; done",
    // crontab fed by a group
    "(crontab -l; echo '* * * * * playground alerts-wait ops') | crontab -",
    "{ crontab -l; echo '* * * * * playground alerts-wait ops'; } | crontab -",
    // the watcher inside a command substitution of a loop's body, which a lead's loop ran
    'while true; do out="$(playground alerts-wait ops)"; echo "$out"; done',
    "while true; do out=$(playground alerts-wait ops); echo $out; done",
    "for i in 1 2 3; do x=`playground alerts-wait ops`; echo $x; done",
    'until false; do echo "$(playground alerts-wait ops)"; done',
    // the three launches a day's replay found, each from a lead's session
    "setsid bash -c 'cd ~/src/playground && exec playground alerts-wait builder' < /dev/null >> /tmp/builder-alerts-wait.log 2>&1 & disown; sleep 1",
    "playground alerts-wait builder >/dev/null 2>&1 & disown 2>/dev/null; jq -c . /tmp/roster.json",
    "playground alerts-wait builder > /dev/null 2>&1 < /dev/null & echo started-no; true",
  ])("%s", async (command) => {
    const reason = await check(input(command))
    expect(reason).toContain("no-keepalive-watcher hook refuses")
    expect(reason).toContain("one-shot")
  })
})

describe("a watcher in a loop's body or condition, or a background list, is refused", () => {
  test.each([
    `while true; do sleep 1; out=$(playground alerts-wait ops); done`,
    `while true; do sleep 1; out="$(playground alerts-wait ops)"; echo "$out"; done`,
    `while true; do echo a; out=$(playground alerts-wait ops); done; echo end`,
    `while true; do out=$(cd /tmp && playground alerts-wait ops); done`,
    `while true; do out=$(cd /tmp; playground alerts-wait ops); echo $out; done`,
    `for i in 1 2; do sleep 1; x=\`playground alerts-wait ops\`; done`,
    `for i in 1 2; do x=$(playground alerts-wait ops); done`,
    `while true; do echo a; (playground alerts-wait ops); done`,
    `while true; do echo a; (cd /tmp; playground alerts-wait ops); done`,
    `while true; do sleep 1; playground alerts-wait ops; done`,
    `while true; do sleep 1; if true; then out=$(playground alerts-wait ops); fi; done`,
    `while true; do out=$(timeout 60 playground alerts-wait ops); done`,
    `while true; do sleep 1; out=$(playground alerts-wait ops | tail -1); done`,
    `while true; do sleep 1; printf '%s' "$(playground alerts-wait ops)" >> /tmp/l; done`,
    `while [ -z "$(playground alerts-wait ops)" ]; do sleep 1; done`,
    `until [ -n "$(playground alerts-wait ops)" ]; do sleep 1; done`,
    `while line=$(playground alerts-wait ops) && [ -n "$line" ]; do echo $line; done`,
    `while sleep 1; line=$(playground alerts-wait ops); do echo $line; done`,
    `while ! playground alerts-wait ops; do sleep 1; done`,
    `while (playground alerts-wait ops); do sleep 1; done`,
    `while line=$(cd /tmp && playground alerts-wait ops); do echo $line; done`,
    `cd /tmp && (playground alerts-wait ops) &`,
    `(cd /tmp; playground alerts-wait ops) &`,
    `{ cd /tmp; playground alerts-wait ops; } &`,
    `(cd /tmp; echo a; playground alerts-wait ops; echo b) & disown`,
    `cd /tmp && playground alerts-wait ops | tee /tmp/a &`,
    `playground alerts-wait ops | grep x | tee /tmp/a &`,
    `playground alerts-wait ops 2>&1 | tee -a /tmp/a.log &`,
    `playground alerts-wait ops && echo a || echo b &`,
    `(playground alerts-wait ops && echo a) &`,
    `((playground alerts-wait ops)) &`,
    `( (playground alerts-wait ops) ) &`,
    `{ playground alerts-wait ops | tee /tmp/a; } &`,
    `(playground alerts-wait ops | tee /tmp/a) &`,
    `playground alerts-wait ops && echo a & echo b`,
    `bash -c 'playground alerts-wait ops | tee /tmp/a &'`,
    `playground alerts-wait ops && { echo a; } &`,
    `playground alerts-wait ops | { cat; } &`,
    `playground alerts-wait ops && (echo a) &`,
    `(crontab -l 2>/dev/null; echo "* * * * * playground alerts-wait ops") | crontab -`,
    `(crontab -l | grep -v x; echo '*/5 * * * * playground alerts-wait ops') | crontab -`,
  ])("%s", async (command) => {
    expect(await check(input(command))).toContain("one-shot")
  })
})

describe("a script a shell or an eval is handed is judged as a line of its own", () => {
  test.each([
    "bash -c 'while true; do sleep 1; out=$(playground alerts-wait ops); done'",
    "bash -c 'while true; do echo a; (playground alerts-wait ops); done'",
    "bash -c 'while line=$(playground alerts-wait ops); do echo $line; done'",
    "bash -c 'while [ -z \"$(playground alerts-wait ops)\" ]; do sleep 1; done'",
    "bash -c '(cd /tmp; playground alerts-wait ops; echo b) & disown'",
    "eval 'while true; do sleep 1; out=$(playground alerts-wait ops); done'",
    "echo 'while true; do sleep 1; out=$(playground alerts-wait ops); done' | bash",
    "bash <<'EOF'\nwhile true; do sleep 1; out=$(playground alerts-wait ops); done\nEOF",
  ])("%s", async (command) => {
    expect(await check(input(command))).toContain("one-shot")
  })
})

describe("a call it cannot read is refused, failing closed", () => {
  test.each(["not json", "{"])("%s", async (raw) => {
    expect(await check(raw)).toContain("cannot read this call's hook input")
  })
})

describe("each manager's plain watcher call runs, with and without --quiet", () => {
  const SEATS = [
    "assistant",
    "builder",
    "dispatcher",
    "dispatcher-2",
    "ops",
    "optimizer",
    "planner",
  ]
  test.each(
    SEATS.flatMap((name) => [
      `playground alerts-wait ${name}`,
      `playground alerts-wait ${name} --quiet 'sweep is late'`,
      `playground alerts-wait ${name} --quiet '^\\[ops-(tick|sweep)\\] (idle|no [a-z]+ & no news)$'`,
    ]),
  )("%s", async (command) => {
    expect(await check(input(command))).toBe(undefined)
  })
})

describe("passes the one-shot, and text that only names the watcher", () => {
  test.each([
    "playground alerts-wait dispatcher",
    "cd /home/me/playground && playground alerts-wait x7mh4d-builder",
    "playground alerts-wait ops && echo done",
    "playground alerts-wait ops > /tmp/ops.log 2>&1",
    "playground alerts-wait ops &> /tmp/ops.log",
    "playground alerts-wait ops |& tee /tmp/ops.log",
    "playground alerts-wait ops | tee /tmp/ops.log",
    "playground alerts-wait ops >&2",
    "while true; do sleep 1; done",
    "nohup bun run dev > /tmp/dev.log &",
    "playground alerts-waiting ops & disown",
    "echo playground alerts-wait ops &",
    "cat > /tmp/body.md <<'EOF'\nNever run playground alerts-wait builder & in a while loop.\nEOF",
    'gh pr comment 1 --body "a lead ran playground alerts-wait builder & then disown, in a while loop"',
    'git commit -m "refuse alerts-wait under nohup or in a for loop" &',
    'for base in /a /b; do f="$base/alerts-wait/dispatcher.pid"; test -f "$f" && cat "$f"; done',
    'for q in "alerts-wait nohup" "glm"; do gh issue list --search "$q"; done',
    "git grep -nE \"alerts-wait[^\\n]*(&[^&]|\\bfor\\b|watch )\" -- ':!scripts' | head",
    "crontab -l | grep alerts-wait",
    'out="$(playground alerts-wait ops)"; echo "$out"',
    'for f in a b; do echo $f; done; echo "$(playground alerts-wait ops)"',
    "for f in a b; do echo $f; done && (playground alerts-wait ops)",
    "playground alerts-wait ops; echo a & echo b",
    "echo a & playground alerts-wait ops",
    'echo "$(playground alerts-wait ops)" && echo ok',
    "playground alerts-wait ops; while true; do sleep 1; done",
    "x=$(playground alerts-wait ops); while read -r l; do echo $l; done < /tmp/a",
    "tmux ls && playground alerts-wait ops",
    "screen -ls; playground alerts-wait ops",
    "watch -n 5 date; playground alerts-wait ops",
    "systemd-run --user --unit=backup tar -cf /tmp/a.tar /tmp/b; playground alerts-wait ops",
    "setsid true; playground alerts-wait ops",
    "tmux list-sessions 2>&1 | grep alerts-wait",
  ])("%s", async (command) => {
    expect(await check(input(command))).toBe(undefined)
  })

  test.each([
    `(playground alerts-wait ops); for f in a b; do echo $f; done`,
    `x=$(playground alerts-wait ops); for f in a b; do echo $f; done`,
    `x=$(playground alerts-wait ops); for f in a b; do echo "$x $f"; done`,
    `x=$(playground alerts-wait ops); while read -r l; do echo $l; done < /tmp/a`,
    `(cd /tmp && playground alerts-wait ops); for f in a b; do echo $f; done`,
    `for f in a b; do echo $f; done; x=$(playground alerts-wait ops)`,
    `for f in a b; do echo $f; done; x=$(playground alerts-wait ops); echo $x`,
    `for f in a b; do echo $f; done; playground alerts-wait ops`,
    `for f in a b; do :; done; (playground alerts-wait ops)`,
    `for x in $(playground alerts-wait ops); do echo $x; done`,
    `while read -r l; do echo $l; done <<< "$(playground alerts-wait ops)"`,
    `while read -r l; do echo $l; done < <(playground alerts-wait ops)`,
    `playground alerts-wait ops && echo a; echo b &`,
    `(playground alerts-wait ops); echo b &`,
    `(playground alerts-wait ops)\necho b &`,
    `{ playground alerts-wait ops; }; echo b &`,
    `playground alerts-wait ops | tee /tmp/a; echo b &`,
    `playground alerts-wait ops | tee /tmp/a\necho b &\nwait`,
    `if playground alerts-wait ops; then echo a & fi`,
    `x=$(playground alerts-wait ops); echo $x &`,
    `x=$(playground alerts-wait ops); (sleep 1; echo b) & wait`,
    `echo "$(playground alerts-wait ops)"; sleep 1 &`,
    `(sleep 1; echo a) & playground alerts-wait ops`,
    `(sleep 1 &) ; (playground alerts-wait ops)`,
    `{ echo 'run playground alerts-wait ops'; } > /tmp/n; crontab -l | crontab -`,
    `(playground alerts-wait ops) && crontab -l`,
    `echo a & (playground alerts-wait ops)`,
    `echo a & x=$(playground alerts-wait ops); echo $x`,
    `(echo a &) && playground alerts-wait ops`,
    `playground alerts-wait ops --quiet '<pattern>'`,
    `playground alerts-wait ops --quiet 'is a retired build folder'`,
    `playground alerts-wait ops --quiet 'a & b'`,
    `playground send ops "loop: while true; do playground alerts-wait ops; done"`,
  ])("%s", async (command) => {
    expect(await check(input(command))).toBe(undefined)
  })

  test("a tool other than Bash, or a Bash call with no command", async () => {
    expect(await check(input("while true; do playground alerts-wait ops; done", "Read"))).toBe(
      undefined,
    )
    expect(await check(input(undefined))).toBe(undefined)
  })
})

describe("a line ending in a pipe or a chain keeps its newline, so a heredoc or a comment ends", () => {
  const TABLE = "cat > /tmp/b.md <<'EOF'\n| a | b |\nEOF\n"
  test.each([
    `${TABLE}playground alerts-wait ops &`,
    `${TABLE}while true; do playground alerts-wait ops; done`,
    `${TABLE}nohup playground alerts-wait ops`,
    "cat > /tmp/b.md <<'EOF'\na &&\nEOF\nplayground alerts-wait ops &",
    "# a |\nplayground alerts-wait ops &",
    "git commit -m \"$(cat <<'EOF'\nfix: x\n\n| a | b |\nEOF\n)\"\nplayground alerts-wait ops &",
    "playground alerts-wait ops &&\n echo x &",
    "playground alerts-wait ops |\n tee /tmp/a &",
  ])("refused: %s", async (command) => {
    expect(await check(input(command))).toContain("one-shot")
  })

  test.each([`${TABLE}playground alerts-wait ops`, `${TABLE}echo ok # alerts-wait`])(
    "runs: %s",
    async (command) => {
      expect(await check(input(command))).toBe(undefined)
    },
  )
})

describe("a lone & is a background wherever it ends, and a split chain or a heredoc keeps its reading", () => {
  const W = "playground alerts-wait ops"
  test.each([
    `${W} & # start the watcher`,
    `${W} > /tmp/l 2>&1 < /dev/null & # bg\necho started`,
    `(${W}) & # bg`,
    `{ ${W}; } & # bg`,
    `${W} && echo x & # bg`,
    `${W} | cat & # bg`,
    `bash -c '${W} & # x'`,
    `${W} & # don't wait`,
    `{\n crontab -l\n echo '* * * * * ${W}'\n} | crontab -`,
    `(\n crontab -l\n echo '* * * * * ${W}'\n) | crontab -`,
    `{ crontab -l\n echo '* * * * * ${W}'\n} | crontab -`,
    `{ crontab -l; { echo '* * * * * ${W}'; }; } | crontab -`,
    `(crontab -l; (echo '* * * * * ${W}')) | crontab -`,
    `${W} && # why\n echo x &`,
    `${W} &&\n # why\n echo x &`,
    `${W} |\n\n cat &`,
    `${W} ||\n\n  # a\n\n true &`,
    `case x in a) ${W} & ;; esac`,
    `case x in a) ${W} &;; b) echo b;; esac`,
    `sleep 1 & "playground" alerts-wait ops & disown`,
    `while true; do sleep 1 & 'playground' alerts-wait ops; done`,
    `sleep 1 & "nohup" ${W}`,
    `cat > /tmp/b.md <<'EOF' &&\ndon't\nEOF\n${W} &`,
    `cat > /tmp/b.md <<'EOF' &&\nit's a line\nmore\nEOF\nnohup ${W}`,
    `cat <<'EOF' |\ndon't\nEOF\ntee /tmp/a; ${W} &`,
    `${W} & wait`,
    `${W} & : ; echo a`,
    `${W} &; echo a`,
    `${W} &|`,
    `if true; then ${W} & fi # x`,
    `for i in 1; do sleep 1 & done; ${W} & # x`,
    `echo "a | # b"\n${W} &`,
    `${W} | (cat) &`,
    `${W} |& (cat) &`,
    `${W} || (cat) &`,
    `${W} <&3 | cat &`,
    `${W} | sed s/a/\\&/ | cat &`,
    `if true; then ${W}; fi &`,
    `case x in x) ${W};; esac &`,
    `${W} | while read -r l; do echo $l; done &`,
    `${W} |& cat &`,
    `echo '@daily ${W}' | crontab -`,
    `/usr/bin/nohup ${W}`,
    `screen -dm /usr/local/bin/${W}`,
    `while true; do eval '${W}'; done`,
  ])("refused: %s", async (command) => {
    expect(await check(input(command))).toContain("one-shot")
  })

  test.each([
    `${W} # & not a background`,
    `echo a & # x\n${W}`,
    `(echo a) & # x\n${W}`,
    `echo a & "echo" b; ${W}`,
    `case x in a) echo a & ;; esac; ${W}`,
    `case x in a) echo a ;& b) ${W} ;; esac`,
    `case x in a) ${W} ;; esac`,
    `echo a && # why\n ${W}`,
    `${W} && # why\n echo x`,
    `${W} |\n\n cat`,
    `${W} |\n # c\n cat\necho b &`,
    `cat > /tmp/b.md <<'EOF' &&\n${W} &\nEOF\necho ok`,
    `cat > /tmp/b.md <<'EOF' &&\ndon't\nEOF\n${W}`,
    `cat <<'EOF' |\n${W} &\nEOF\ntee /tmp/b.md`,
    `n=$((a & 3)); ${W}`,
    `(( n & 1 )) && ${W}`,
    `curl -s "https://x.y/?a=1&b=2" > /tmp/a; ${W}`,
    `sed -i 's/a/& b/' /tmp/a; ${W}`,
    `[[ $a =~ 'x&y' ]]; ${W}`,
    `echo "a | # b"\n${W}`,
    `echo "a |\n# b"\n${W}`,
    `echo "a & b" && ${W}`,
    `x="a & b"; echo "$x"; ${W}`,
    `ls &> /tmp/a; ${W}`,
    `ls >& /tmp/a; ${W} 2>&1`,
    `ls &>> /tmp/a && ${W}`,
    `{\n crontab -l\n echo '* * * * * true'\n} | crontab -; ${W}`,
    `playground send ops "start ${W} & then act"`,
    `gh pr comment 1 --body "run '${W} &' never"`,
    `${W} --quiet 'a & b'`,
    `${W} | cat; (cat) &`,
    `{ ${W} | cat; echo a & }`,
    `{ ${W}; (cat) & }`,
    `${W}; { echo b; } &`,
    `${W}; if true; then echo b; fi &`,
    `${W}; case x in x) echo b;; esac &`,
    `${W}; for i in 1 2; do echo b; done &`,
    `${W}; while true; do echo b; done &`,
    `${W}; until false; do echo b; done &`,
    `${W}; select i in 1 2; do echo b; done &`,
    `${W}; if true; then { echo b; }; fi &`,
    `${W}; if false; then :; else { echo b; }; fi &`,
    `${W}; "fi" &`,
    `select x in $(${W}); do echo $x; done`,
    `${W}; for i in 1; do if true; then echo b; fi; done &`,
    `${W} --quiet nohup`,
  ])("runs: %s", async (command) => {
    expect(await check(input(command))).toBe(undefined)
  })
})
