import { afterAll, describe, expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { hint } from "../../../scripts/hooks/zsh-ref-hint"

const HOOKS = join(import.meta.dir, "..", "..", "..", "scripts", "hooks")
const HOME = mkdtempSync(join(tmpdir(), "zsh-ref-hint-"))
afterAll(() => rmSync(HOME, { force: true, recursive: true }))

const ZSH = { HOME, PATH: process.env.PATH, PLAYGROUND_ROLE: "worker", SHELL: "/bin/zsh" }
const call = (command: string, extra: Record<string, unknown> = {}) =>
  JSON.stringify({
    cwd: HOME,
    hook_event_name: "PreToolUse",
    tool_input: { command },
    tool_name: "Bash",
    ...extra,
  })

describe("a git ref zsh would change gets a hint", () => {
  test.each([
    ["a bare ref and path", "git show $H:hooks/x"],
    ["a diff's ref", "git diff $A:src/b"],
    ["a letter that only changes the next one", "git show $H:web/x"],
    ["the whole ref in double quotes", 'git show "$SHA:tests/x.ts"'],
    ["a ref behind git's own options", 'git -C "$W" --no-pager show $H:hooks/x'],
    ["a ref in a command substitution", 'X=$(git show "$H:hooks/x")'],
    ["a ref in a later command", "cd /tmp && git cat-file -p $H:tests/x"],
    ["a push's ref", "git push origin $H:refs/heads/x"],
  ])("%s", async (_, command) => {
    const text = (await hint(call(command), ZSH)) ?? ""
    expect(text).toContain("${NAME}:path")
    expect(text).toContain("zsh")
  })
})

describe("every other call gets none", () => {
  test.each([
    ["braces", "git show ${H}:hooks/x"],
    ["braces in double quotes", 'git show "${H}:hooks/x"'],
    ["a quote closed before the colon", 'git show "$H":x'],
    ["a ref with no variable", "git show HEAD:hooks/x"],
    ["single quotes", "git grep '$H:hooks/x'"],
    ["an escaped dollar", "git show \\$H:hooks/x"],
    ["no letter after the colon", "git show $H:./x"],
    ["d, which zsh leaves alone", 'git show "$H:docs/x"'],
    ["p, which zsh leaves alone", "git show $H:packages/x"],
    ["f before a letter zsh leaves alone", "git show $H:folder/x"],
    ["a path after --", "git diff -- $H:src/b"],
    ["a program other than git", "echo $H:hooks/x"],
    ["text that only names the call", "echo 'git show $H:hooks/x'"],
    ["a script another shell runs", "bash -c 'git show $H:hooks/x'"],
  ])("%s", async (_, command) => {
    expect(await hint(call(command), ZSH)).toBeUndefined()
  })

  test("a session whose shell is not zsh, which reads the ref as written", async () => {
    const command = call("git show $H:hooks/x")
    expect(await hint(command, { ...ZSH, SHELL: "/bin/bash" })).toBeUndefined()
    expect(await hint(command, { ...ZSH, SHELL: undefined })).toContain("${NAME}:path")
  })

  test("a session with no factory role", async () => {
    const own = { ...ZSH, PLAYGROUND_ROLE: undefined }
    expect(await hint(call("git show $H:hooks/x"), own)).toBeUndefined()
  })

  test("a Codex call", async () => {
    expect(await hint(call("git show $H:hooks/x", { turn_id: "t" }), ZSH)).toBeUndefined()
  })

  test("input it cannot read, or an error inside it", async () => {
    expect(await hint("git show $H:hooks/x", ZSH)).toBeUndefined()
    const throws = new Proxy(ZSH, {
      get: () => {
        throw new Error("boom")
      },
    })
    expect(await hint(call("git show $H:hooks/x"), throws)).toBeUndefined()
  })
})

describe("the guards process hands it on and lets the call run", () => {
  const run = async (command: string) => {
    const child = Bun.spawn([process.execPath, "--no-env-file", join(HOOKS, "guards.ts")], {
      env: ZSH,
      stderr: "pipe",
      stdin: new Blob([call(command)]),
      stdout: "pipe",
    })
    const [stdout, stderr, code] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ])
    return { code, stderr, stdout }
  }

  test("as PreToolUse context alone, with no decision", async () => {
    const { code, stderr, stdout } = await run("git show $H:hooks/x")
    expect({ code, stderr }).toEqual({ code: 0, stderr: "" })
    const said = JSON.parse(stdout) as { hookSpecificOutput: Record<string, string> }
    expect(Object.keys(said)).toEqual(["hookSpecificOutput"])
    expect(Object.keys(said.hookSpecificOutput).sort()).toEqual([
      "additionalContext",
      "hookEventName",
    ])
    expect(said.hookSpecificOutput.hookEventName).toBe("PreToolUse")
    expect(said.hookSpecificOutput.additionalContext).toContain("${NAME}:path")
  })

  test("prints nothing on a plain call", async () => {
    expect(await run("git show HEAD:hooks/x")).toEqual({ code: 0, stderr: "", stdout: "" })
  })

  test("leaves a guard's refusal as it was", async () => {
    const { code, stderr, stdout } = await run("git show $H:hooks/x; git stash")
    expect({ code, stdout }).toEqual({ code: 2, stdout: "" })
    expect(stderr).toContain("no-stash hook")
  })
})
