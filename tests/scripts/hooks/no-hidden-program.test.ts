import { describe, expect, test } from "bun:test"

import { check } from "../../../scripts/hooks/no-hidden-program"

const call = (command: string) =>
  JSON.stringify({
    cwd: "/tmp",
    hook_event_name: "PreToolUse",
    tool_input: { command },
    tool_name: "Bash",
  })

describe("a program name that is not one plain name is refused, naming the fix", () => {
  test("a program held in a variable the line sets names the literal to write", async () => {
    expect(await check(call("H=~/.local/bin/x; $H list"), {})).toContain(
      "Here, write `~/.local/bin/x` in place of `$H`.",
    )
  })

  test("a glob names no rewrite, since no one literal stands for it", async () => {
    const reason = await check(call("g?t status"), {})
    expect(reason).toContain("`g?t` is a pattern")
    expect(reason).not.toContain("Here, write")
  })

  test("a lookup of a program held in a variable names type as its way out", async () => {
    expect(await check(call("for t in git bun; do command -v $t; done"), {})).toContain(
      "To look a program up, name it literally, or test with `type`.",
    )
    expect(await check(call("for t in git bun; do type $t; done"), {})).toBeUndefined()
  })

  test("a numeric range in a call's text names a file as its way out", async () => {
    expect(await check(call("git commit -m 'range <1-2>'"), {})).toContain(
      "pass the file (`git commit -F <file>`)",
    )
    expect(await check(call("git commit -F /tmp/msg.txt"), {})).toBeUndefined()
  })

  test("a call it cannot parse is refused", async () => {
    expect(await check("{", {})).toContain("no-hidden-program hook could not read this call")
  })

  // a script or parallel call that runs a plain program, or that prints and runs nothing (#3622)
  test.each([
    "script -q /dev/null true",
    "parallel echo ::: a",
    "parallel -q echo ::: a",
    "parallel -S host true ::: a",
    "parallel --bibtex",
    "parallel --citation",
    "parallel --help",
    "parallel --number-of-cores",
    "parallel --number-of-cpus",
    "parallel --version",
    "sem -j 2 echo hi",
    "sem --wait",
    "env_parallel echo ::: a",
    "export X=1; parallel echo ::: a",
  ])("%s passes", async (command) => {
    expect(await check(call(command), {})).toBeUndefined()
  })

  test("another tool's call passes", async () => {
    expect(
      await check(JSON.stringify({ tool_input: { file_path: "/tmp/x" }, tool_name: "Read" }), {}),
    ).toBeUndefined()
  })
})
