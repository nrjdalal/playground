import { describe, expect, test } from "bun:test"
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"

import { check, REREAD, WAITER } from "../../../scripts/hooks/after-compact"

const input = JSON.stringify({
  hook_event_name: "SessionStart",
  session_id: "s-1",
  source: "compact",
})

describe("after a compaction, a factory session gets what to reread", () => {
  test.each(["worker", "reviewer", "tester", "runner", "probe"])(
    "a %s gets the instruction as SessionStart context",
    async (role) => {
      const out = await check(input, { PLAYGROUND_ROLE: role })
      expect(JSON.parse(out ?? "null")).toEqual({
        hookSpecificOutput: { additionalContext: REREAD, hookEventName: "SessionStart" },
      })
    },
  )

  test.each(["dispatcher", "lead"])(
    "a %s also checks its alerts-wait task, since a manager with none heard a stuck alert minutes late",
    async (role) => {
      const out = await check(input, { PLAYGROUND_ROLE: role })
      expect(JSON.parse(out ?? "null")).toEqual({
        hookSpecificOutput: {
          additionalContext: `${REREAD} ${WAITER}`,
          hookEventName: "SessionStart",
        },
      })
      expect(WAITER).toContain("playground alerts-wait <your name>")
    },
  )

  test("the instruction names everything the context rule rereads", () => {
    expect(REREAD).toContain("playbook skill again with the Skill tool")
    expect(REREAD).toContain("roster entry")
    expect(REREAD).toContain("Inbox")
    expect(REREAD).toContain("PRs")
    expect(REREAD).toContain(".agents/decisions.md")
  })

  describe("a session whose skill copies are older than the current ones", () => {
    const CHECKOUT = join(import.meta.dir, "../../..")

    // A scratch data folder and session folder, the skill folder the real resolver writes for them now, and an older copy of the same set.
    const setUp = async () => {
      const root = mkdtempSync(join(tmpdir(), "after-compact-"))
      const data = join(root, "data")
      const repo = join(root, "repo")
      mkdirSync(data)
      mkdirSync(repo)
      const resolver = join(CHECKOUT, "packages/scripts/src/playground/orgs.ts")
      const run = Bun.spawn(
        [process.execPath, "--no-env-file", resolver, "resolve", "--repo", repo],
        { env: { ...process.env, PLAYGROUND_DATA_DIR: data }, stdout: "pipe" },
      )
      const now = join((await new Response(run.stdout).text()).trim(), "skills")
      expect(await run.exited).toBe(0)
      const old = join(data, "orgs", "home", "0000000000000000", "skills")
      cpSync(now, old, { recursive: true })
      const said = async (skills: string, more: Record<string, string> = {}, limit?: number) => {
        const env = {
          ...process.env,
          CLAUDE_PROJECT_DIR: repo,
          PLAYGROUND_DATA_DIR: data,
          PLAYGROUND_ROLE: "worker",
          PLAYGROUND_SKILLS: skills,
          ...more,
        }
        const out = JSON.parse((await check(input, env, limit)) ?? "null")
        return out.hookSpecificOutput.additionalContext as string
      }
      return { data, now, old, repo, said }
    }
    const age = (skills: string) => writeFileSync(join(skills, "playbook", "SKILL.md"), "older")

    test("is told each changed skill, a script's change and a new skill included, and where it is now", async () => {
      const { now, old, said } = await setUp()
      age(old)
      rmSync(join(old, "pr-board", "scripts"), { recursive: true })
      rmSync(join(old, "to-inbox"), { recursive: true })
      const text = await said(old)
      expect(text).toStartWith(`${REREAD} `)
      expect(text).toContain("your copies: playbook, pr-board, to-inbox.")
      expect(text).toContain(`under ${now},`)
      expect(text).toEndWith("Your next resume loads them all.")
    })

    test("gets no word more when its folder is the current one, or an older one with the same skills", async () => {
      const { now, old, said } = await setUp()
      expect(await said(now)).toBe(REREAD)
      expect(await said(old)).toBe(REREAD)
    })

    test("is not told of a new skill its own folder lists, since the resolver leaves that one out by design", async () => {
      const { old, repo, said } = await setUp()
      rmSync(join(old, "to-inbox"), { recursive: true })
      expect(await said(old)).toContain("your copies: to-inbox.")
      mkdirSync(join(repo, ".claude", "skills", "to-inbox"), { recursive: true })
      expect(await said(old)).toBe(REREAD)
    })

    test("is not told of a skill gone from the current set, which has no folder to read", async () => {
      const { old, said } = await setUp()
      mkdirSync(join(old, "gone-skill"))
      expect(await said(old)).toBe(REREAD)
      age(old)
      expect(await said(old)).toContain("your copies: playbook.")
    })

    test("is pointed at the copy a new start gets, made from the checkout the hook runs in, never at its own folder's unmerged skill", async () => {
      const { now, old, repo, said } = await setUp()
      const skill = "extensions/core/skills/playbook"
      mkdirSync(join(repo, skill), { recursive: true })
      writeFileSync(join(repo, skill, "SKILL.md"), "unmerged")
      expect(await said(now)).toBe(REREAD)
      age(old)
      expect(await said(old)).toContain(`under ${now},`)
      expect(readFileSync(join(now, "playbook", "SKILL.md"), "utf8")).toBe(
        readFileSync(join(CHECKOUT, skill, "SKILL.md"), "utf8"),
      )
    })

    test("is told nothing when its folder now resolves to another set than it started with", async () => {
      const { data, old, said } = await setUp()
      const other = join(data, "orgs", "acme", "0000000000000000", "skills")
      cpSync(old, other, { recursive: true })
      age(other)
      expect(await said(other)).toBe(REREAD)
    })

    // the nightly clean takes a copy written over 7 days ago that no process was started with
    test("dates the copy it is pointed at as used now, so the nightly clean keeps it", async () => {
      const { now, old, said } = await setUp()
      const copy = dirname(now)
      const month = new Date(Date.now() - 30 * 86_400_000)
      utimesSync(copy, month, month)
      age(old)
      await said(old)
      expect(Date.now() - statSync(copy).mtimeMs).toBeLessThan(86_400_000)
    })

    test("still gets what to reread when the resolver fails or runs past its limit, or its own copy is gone", async () => {
      const { old, said } = await setUp()
      age(old)
      const file = join(old, "playbook", "SKILL.md")
      expect(await said(old, { PLAYGROUND_DATA_DIR: file })).toBe(REREAD)
      expect(await said(old, {}, 1)).toBe(REREAD)
      expect(await said(join(old, "gone"))).toBe(REREAD)
    })
  })

  test("a session outside the factory, Merritt's own, gets nothing", async () => {
    expect(await check(input, {})).toBeUndefined()
  })

  test("input that does not read, or a registry that cannot be read, fails open to nothing", async () => {
    expect(await check("not json", {})).toBeUndefined()
    expect(await check(input, { CLAUDE_CONFIG_DIR: "/nonexistent-dir-for-test" })).toBeUndefined()
  })
})
