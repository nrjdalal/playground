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

describe("a call it cannot read is refused, failing closed", () => {
  test.each(["not json", "{"])("%s", async (raw) => {
    expect(await check(raw)).toContain("cannot read this call's hook input")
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

  test("a tool other than Bash, or a Bash call with no command", async () => {
    expect(await check(input("while true; do playground alerts-wait ops; done", "Read"))).toBe(
      undefined,
    )
    expect(await check(input(undefined))).toBe(undefined)
  })
})
