import { describe, expect, test } from "bun:test"

import { check } from "../../../scripts/hooks/no-keepalive-watcher"

const input = (command: unknown, tool = "Bash") =>
  JSON.stringify({ hook_event_name: "PreToolUse", tool_input: { command }, tool_name: tool })

describe("a reachability watcher in a loop or detached is refused, naming the one-shot", () => {
  test.each([
    "while true; do playground alerts-wait dispatcher; done",
    "while :; do playground alerts-wait ops; sleep 1; done",
    "until playground alerts-wait builder; do sleep 5; done",
    "nohup playground alerts-wait ops > /tmp/ops.log 2>&1 &",
    "setsid playground alerts-wait ops",
    "playground alerts-wait ops & disown",
    'tmux new -d -s watch "playground alerts-wait ops"',
    "screen -dmS watch playground alerts-wait ops",
    'echo "* * * * * playground alerts-wait ops" | crontab -',
    'echo "@reboot playground alerts-wait ops" > /etc/cron.d/watch',
    "systemd-run --user playground alerts-wait ops",
    "bun packages/scripts/src/playground/cli.ts alerts-wait ops & disown",
    "for i in 1 2 3; do playground alerts-wait ops; done",
    "watch -n 5 playground alerts-wait ops",
    "playground alerts-wait ops &",
    "playground alerts-wait ops & echo started",
    "playground alerts-wait ops > /tmp/ops.log 2>&1 &",
    "playground alerts-wait ops &!",
  ])("%s", async (command) => {
    const reason = await check(input(command))
    expect(reason).toContain("no-keepalive-watcher hook refuses")
    expect(reason).toContain("one-shot")
    expect(reason).toContain("--body-file")
  })
})

describe("a call it cannot read is refused, failing closed", () => {
  test.each(["not json", "{"])("%s", async (raw) => {
    expect(await check(raw)).toContain("cannot read this call's hook input")
  })
})

describe("passes the one-shot and every call with no persistent watcher", () => {
  test.each([
    "playground alerts-wait dispatcher",
    "cd /home/me/playground && playground alerts-wait x7mh4d-builder",
    "while true; do sleep 1; done",
    "nohup bun run dev > /tmp/dev.log &",
    "playground alerts-waiting ops; while true; do :; done",
    "playground alerts-wait ops # screenshots go in the scratchpad",
    "git commit -F /tmp/msg.txt",
    "playground alerts-wait ops && echo done",
    "playground alerts-wait ops > /tmp/ops.log 2>&1",
    "playground alerts-wait ops &> /tmp/ops.log",
    "playground alerts-wait ops |& tee /tmp/ops.log",
    "playground alerts-wait ops >&2",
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
