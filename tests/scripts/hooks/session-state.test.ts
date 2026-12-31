import { afterAll, describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { sessionStateDir, sessionStateSchema } from "../../../packages/config/src/session-state"
import { callKey } from "../../../packages/scripts/src/stuck-alert"
import {
  callerRefusal,
  type Proc,
  procOf,
  herdrArgs,
  recordOf,
  run,
  sessionAbove,
  statePath,
} from "../../../scripts/hooks/session-state"

// A config folder for the hook, its data folder named by PLAYGROUND_DATA_DIR, since the config folder never places it.
const envOf = (config: string) => ({
  CLAUDE_CONFIG_DIR: config,
  PLAYGROUND_DATA_DIR: join(config, "playground"),
})

const NOW = new Date("2026-10-18T01:00:00.000Z")
const ID = "d9d2ef1a-a7b9-4ecb-a758-087576d79391"
const base = { cwd: "/w", session_id: ID, transcript_path: "/nowhere.jsonl" }

// Hook inputs as Claude Code 2.1.302 sent them to a probe, trimmed to the fields the hook reads.
const PROMPT = { ...base, hook_event_name: "UserPromptSubmit", prompt: "say hi" }
const STOP = { ...base, hook_event_name: "Stop" }
const permission = (tool: string) => ({
  ...base,
  hook_event_name: "PermissionRequest",
  tool_input: {},
  tool_name: tool,
})
const postTool = (tool: string, more: Record<string, string> = {}) => ({
  ...base,
  hook_event_name: "PostToolUse",
  tool_input: {},
  tool_name: tool,
  tool_use_id: "toolu_1",
  ...more,
})
const notification = (type: string) => ({
  ...base,
  hook_event_name: "Notification",
  message: "Claude needs your permission",
  notification_type: type,
})
const failure = (error: string, text: string, transcript = base.transcript_path) => ({
  ...base,
  error,
  hook_event_name: "StopFailure",
  last_assistant_message: text,
  transcript_path: transcript,
})
const GLM_LIMIT =
  "API Error: Request rejected (429) · [1308][Usage limit reached for 5 hour. Your limit will reset at 2026-10-18 11:11:16][2026101800]"

const scratch = mkdtempSync(join(tmpdir(), "session-state-"))
afterAll(() => rmSync(scratch, { force: true, recursive: true }))

describe("each hook event becomes the state the session is in", () => {
  test.each([
    ["a prompt starts a turn", PROMPT, { state: "working" }],
    ["a stop ends it", STOP, { state: "idle" }],
    [
      "a permission prompt",
      permission("Bash"),
      { reason: "permission", state: "stuck", tool: "Bash" },
    ],
    [
      "a picker",
      permission("AskUserQuestion"),
      { reason: "question", state: "stuck", tool: "AskUserQuestion" },
    ],
    [
      "a plan to approve",
      permission("ExitPlanMode"),
      { reason: "plan", state: "stuck", tool: "ExitPlanMode" },
    ],
    [
      "the permission notice",
      notification("permission_prompt"),
      { reason: "permission", state: "stuck" },
    ],
    [
      "an MCP server's question",
      notification("elicitation_dialog"),
      { reason: "elicitation", state: "stuck" },
    ],
    ["the idle notice", notification("idle_prompt"), { state: "idle" }],
    [
      "a login screen",
      failure("authentication_failed", "Please run /login"),
      { reason: "login", state: "stuck" },
    ],
    [
      "a dropped connection",
      failure("server_error", "API Error: Connection dropped (ECONNRESET)"),
      { reason: "server_error", state: "failed" },
    ],
    [
      "a request rate limit",
      failure(
        "rate_limit",
        "API Error: Request rejected (429) · [1302][Rate limit reached for requests]",
      ),
      { reason: "rate_limit", state: "failed" },
    ],
    [
      "an empty GLM balance, which the zai usage job reads",
      failure(
        "rate_limit",
        "API Error: Request rejected (429) · [1113][Insufficient balance or no resource package. Please recharge.]",
      ),
      { reason: "balance", state: "failed" },
    ],
  ])("%s", async (_, input, expected) => {
    const record = await recordOf(input, NOW)
    expect(record as unknown).toEqual({
      at: NOW.toISOString(),
      event: input.hook_event_name,
      sessionId: ID,
      ...expected,
    })
    expect(sessionStateSchema.parse(record)).toEqual(record!)
  })

  test("a notice the session is not waiting on writes nothing", async () => {
    expect(await recordOf(notification("auth_success"), NOW)).toBeNull()
  })

  test("an input with no session id, or one that is not a plain id, writes nothing", async () => {
    expect(await recordOf({ hook_event_name: "Stop" }, NOW)).toBeNull()
    expect(await recordOf({ ...STOP, session_id: "../x" }, NOW)).toBeNull()
  })
})

describe("a turn that ends on a usage limit records out of usage with its reset", () => {
  test("GLM prints its reset in UTC+8", async () => {
    expect(await recordOf(failure("rate_limit", GLM_LIMIT), NOW)).toMatchObject({
      reason: "rate_limit",
      resetsAt: "2026-10-18T03:11:16.000Z",
      state: "usage-limit",
    })
  })

  test("Claude's reset comes from the limit line in the transcript", async () => {
    const transcript = join(scratch, "claude.jsonl")
    const line = (resetsAt: number) =>
      JSON.stringify({
        error: "rate_limit",
        isApiErrorMessage: true,
        message: {
          content: [
            {
              text: "You've hit your session limit · resets 12:50am (Asia/Calcutta)",
              type: "text",
            },
          ],
        },
        quotaLimits: { rateLimitType: "five_hour", resetsAt, status: "rejected" },
        type: "assistant",
      })
    writeFileSync(
      transcript,
      `${line(1791800000)}\n{"type":"user"}\n${line(1791832800)}\n{"type":"system","subtype":"turn_duration"}\n`,
    )
    expect(
      await recordOf(
        failure(
          "rate_limit",
          "You've hit your session limit · resets 12:50am (Asia/Calcutta)",
          transcript,
        ),
        NOW,
      ),
    ).toMatchObject({ resetsAt: new Date(1791832800 * 1000).toISOString(), state: "usage-limit" })
  })

  test("a limit whose reset cannot be read still records out of usage", async () => {
    const record = await recordOf(
      failure("rate_limit", "You've hit your weekly limit · resets Oct 20"),
      NOW,
    )
    expect(record).toMatchObject({ state: "usage-limit" })
    expect(record?.resetsAt).toBeUndefined()
  })

  test("Claude's short form, with no window named, is a usage limit too", async () => {
    expect(
      await recordOf(failure("rate_limit", "You've hit your limit · resets 3am (UTC)"), NOW),
    ).toMatchObject({ state: "usage-limit" })
  })
})

describe("herdr's own state follows the hook, under dispatcher's own source, as the agent claude herdr can prompt (#1066)", () => {
  const env = { HERDR_BIN_PATH: "/bin/herdr", HERDR_ENV: "1", HERDR_PANE_ID: "w1:p2" }

  test.each([
    ["working", "working"],
    ["idle", "idle"],
    ["stuck", "blocked"],
    ["usage-limit", "blocked"],
    ["failed", "blocked"],
  ] as const)("%s reports %s", (state, herdr) => {
    expect(
      herdrArgs({ at: NOW.toISOString(), event: "Stop", sessionId: ID, state }, env, 7),
    ).toEqual([
      "/bin/herdr",
      "pane",
      "report-agent",
      "w1:p2",
      "--source",
      "custom:playground",
      "--agent",
      "claude",
      "--state",
      herdr,
      "--seq",
      "7",
    ])
  })

  test("an ended session hands the pane back to herdr's own reading", () => {
    expect(herdrArgs(null, env, 8)).toEqual([
      "/bin/herdr",
      "pane",
      "release-agent",
      "w1:p2",
      "--source",
      "custom:playground",
      "--agent",
      "claude",
      "--seq",
      "8",
    ])
  })

  test("an ended session writes no state", async () => {
    const own = envOf(join(scratch, "ended"))
    await run(
      JSON.stringify({
        ...base,
        hook_event_name: "SessionEnd",
        reason: "exit",
      }),
      own,
      NOW,
    )
    expect(await Bun.file(statePath(own, ID)).exists()).toBe(false)
  })

  test("outside herdr it reports nothing", () => {
    const record = {
      at: NOW.toISOString(),
      event: "Stop",
      sessionId: ID,
      state: "idle" as const,
    }
    expect(herdrArgs(record, {}, 7)).toBeNull()
    expect(herdrArgs(record, { ...env, HERDR_ENV: "0" }, 7)).toBeNull()
    expect(herdrArgs(record, { ...env, HERDR_PANE_ID: "" }, 7)).toBeNull()
    expect(herdrArgs(null, {}, 7)).toBeNull()
  })
})

describe("the hook writes one file per session where the Dashboard reads it", () => {
  const config = join(scratch, "config")
  const env = envOf(config)

  test("its path is the shared module's folder", () => {
    expect(statePath(env, ID)).toBe(join(sessionStateDir(join(config, "playground")), `${ID}.json`))
  })

  test("each event replaces the session's file, leaving no temp file", async () => {
    await run(JSON.stringify(PROMPT), env, NOW)
    await run(JSON.stringify(permission("Bash")), env, NOW)
    const record = sessionStateSchema.parse(await Bun.file(statePath(env, ID)).json())
    expect(record).toMatchObject({ state: "stuck", tool: "Bash" })
    expect(readdirSync(sessionStateDir(join(config, "playground")))).toEqual([`${ID}.json`])
  })

  test("the permission notice after a PermissionRequest keeps the prompt's tool", async () => {
    const own = envOf(join(scratch, "notice"))
    await run(JSON.stringify(permission("AskUserQuestion")), own, NOW)
    await run(JSON.stringify(notification("permission_prompt")), own, NOW)
    expect(await Bun.file(statePath(own, ID)).json()).toMatchObject({
      event: "PermissionRequest",
      reason: "question",
      tool: "AskUserQuestion",
    })
  })

  test("the idle notice after a turn that ended on a usage limit keeps the limit", async () => {
    const own = envOf(join(scratch, "limit-idle"))
    await run(JSON.stringify(failure("rate_limit", GLM_LIMIT)), own, NOW)
    await run(JSON.stringify(notification("idle_prompt")), own, NOW)
    expect(await Bun.file(statePath(own, ID)).json()).toMatchObject({
      resetsAt: "2026-10-18T03:11:16.000Z",
      state: "usage-limit",
    })
  })

  test("the idle notice after a stop records idle", async () => {
    const own = envOf(join(scratch, "stop-idle"))
    await run(JSON.stringify(STOP), own, NOW)
    await run(JSON.stringify(notification("idle_prompt")), own, NOW)
    expect(await Bun.file(statePath(own, ID)).json()).toMatchObject({
      event: "Notification",
      state: "idle",
    })
  })

  test("the permission notice alone still records the session as stuck", async () => {
    const own = envOf(join(scratch, "notice-alone"))
    await run(JSON.stringify(PROMPT), own, NOW)
    await run(JSON.stringify(notification("permission_prompt")), own, NOW)
    expect(await Bun.file(statePath(own, ID)).json()).toMatchObject({
      event: "Notification",
      reason: "permission",
      state: "stuck",
    })
  })

  test("an input that does not read writes nothing and does not throw", async () => {
    const empty = envOf(join(scratch, "empty"))
    await run("not json", empty, NOW)
    expect(await Bun.file(statePath(empty, ID)).exists()).toBe(false)
  })
})

describe("a tool that ran ends the prompt it waited on", () => {
  const steps = async (name: string, ...inputs: object[]) => {
    const own = envOf(join(scratch, name))
    for (const input of inputs) await run(JSON.stringify(input), own, NOW)
    const file = Bun.file(statePath(own, ID))
    return (await file.exists()) ? ((await file.json()) as Record<string, unknown>) : null
  }

  test("an answered picker reads working", async () => {
    expect(
      await steps("answered", permission("AskUserQuestion"), postTool("AskUserQuestion")),
    ).toMatchObject({
      event: "PostToolUse",
      state: "working",
      tool: "AskUserQuestion",
    })
  })

  test("an approved permission reads working, and its notice 6s later keeps it", async () => {
    expect(
      await steps(
        "approved",
        permission("Bash"),
        postTool("Bash"),
        notification("permission_prompt"),
      ),
    ).toMatchObject({ event: "PostToolUse", state: "working" })
  })

  test("a tool with no prompt waiting writes nothing", async () => {
    expect(await steps("no-prompt", postTool("Read"))).toBeNull()
    expect(await steps("after-prompt", PROMPT, postTool("Read"))).toMatchObject({
      event: "UserPromptSubmit",
    })
  })

  test("another tool, or a subagent's, keeps the prompt", async () => {
    expect(await steps("other-tool", permission("Bash"), postTool("Read"))).toMatchObject({
      state: "stuck",
      tool: "Bash",
    })
    expect(
      await steps("subagent", permission("Bash"), postTool("Bash", { agent_id: "a1" })),
    ).toMatchObject({ state: "stuck", tool: "Bash" })
    expect(
      await steps(
        "own-subagent",
        permission("Bash"),
        { ...permission("Bash"), agent_id: "a1" },
        postTool("Bash", { agent_id: "a1" }),
      ),
    ).toMatchObject({ agentId: "a1", state: "working" })
  })

  test("a tool after a Stop a Stop hook continued reads working, once; a subagent's keeps idle", async () => {
    expect(await steps("continued", PROMPT, STOP, postTool("Bash"))).toMatchObject({
      event: "PostToolUse",
      state: "working",
    })
    expect(
      await steps("background", PROMPT, STOP, postTool("Bash", { agent_id: "a1" })),
    ).toMatchObject({ event: "Stop", state: "idle" })
    const own = envOf(join(scratch, "continued-once"))
    for (const input of [PROMPT, STOP, postTool("Bash")]) await run(JSON.stringify(input), own, NOW)
    await run(JSON.stringify(postTool("Read")), own, new Date(NOW.getTime() + 5000))
    expect(await Bun.file(statePath(own, ID)).json()).toMatchObject({
      at: NOW.toISOString(),
      tool: "Bash",
    })
  })

  test("a main-agent tool after a turn that failed reads working; a login and a subagent's tool keep it", async () => {
    expect(
      await steps("login", failure("authentication_failed", "Please run /login"), postTool("Read")),
    ).toMatchObject({ reason: "login", state: "stuck" })
    expect(await steps("limit", failure("rate_limit", GLM_LIMIT), postTool("Read"))).toMatchObject({
      event: "PostToolUse",
      state: "working",
    })
    expect(
      await steps("failed", failure("server_error", "API Error: 500"), postTool("Read")),
    ).toMatchObject({ state: "working" })
    expect(
      await steps(
        "limit-subagent",
        failure("rate_limit", GLM_LIMIT),
        postTool("Read", { agent_id: "a1" }),
      ),
    ).toMatchObject({ state: "usage-limit" })
  })

  test("an approved tool that fails, or a denied one, ends its prompt too", async () => {
    expect(
      await steps("tool-failed", permission("Bash"), {
        ...postTool("Bash"),
        hook_event_name: "PostToolUseFailure",
      }),
    ).toMatchObject({ event: "PostToolUseFailure", state: "working" })
    expect(
      await steps(
        "denied",
        permission("Bash"),
        { ...postTool("Bash"), hook_event_name: "PermissionDenied" },
        notification("permission_prompt"),
      ),
    ).toMatchObject({ event: "PermissionDenied", state: "working" })
  })

  test("an MCP prompt raised after a tool ran still records stuck", async () => {
    expect(
      await steps(
        "elicitation",
        permission("Bash"),
        postTool("Bash"),
        notification("elicitation_dialog"),
      ),
    ).toMatchObject({ reason: "elicitation", state: "stuck" })
  })
})

describe("a stuck or failed record tells the session's manager at once (PG-2184)", () => {
  const setup = (name: string) => {
    const config = mkdtempSync(join(scratch, "alert-"))
    mkdirSync(join(config, "sessions"))
    mkdirSync(join(config, "playground"))
    const live = [
      [name, ID],
      ["m4n7pq-builder", "b0b0b0b0-0000-4000-8000-000000000000"],
    ]
    for (const [i, [who, sessionId]] of live.entries())
      writeFileSync(
        join(config, "sessions", `${i}.json`),
        JSON.stringify({ name: who, pid: process.pid, sessionId }),
      )
    const agents = [
      { kind: "builder", name: "m4n7pq-builder", status: "working" },
      { kind: "worker", name: "k3m9px-worker", status: "working", task: "PG-1: fix it" },
    ]
    writeFileSync(join(config, "playground", "roster.json"), JSON.stringify({ agents }))
    // the builder's alerts-wait runs, so its alert stays one line; stuck-alert's tests hold the Ops line a manager with none gets
    mkdirSync(join(config, "playground", "ops", "outbox", "alerts-wait"), { recursive: true })
    writeFileSync(
      join(config, "playground", "ops", "outbox", "alerts-wait", "m4n7pq-builder.pid"),
      String(process.pid),
    )
    const transcript = join(config, "t.jsonl")
    writeFileSync(
      transcript,
      `${JSON.stringify({
        message: { content: [{ text: "Clearing the build.", type: "text" }] },
        type: "assistant",
      })}\n`,
    )
    const outbox = join(config, "playground", "ops", "outbox", "ops-stuck-alert.jsonl")
    const sent = async () =>
      (
        await Bun.file(outbox)
          .text()
          .catch(() => "")
      )
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line) as { job: string; text: string; to: string })
    return { env: envOf(config), sent, transcript }
  }

  test("a worker's permission prompt queues one line to its manager alone, with the command and its last words", async () => {
    const { env, sent, transcript } = setup("k3m9px-worker")
    const input = {
      ...permission("Bash"),
      tool_input: { command: "rm -rf build" },
      transcript_path: transcript,
    }
    await run(JSON.stringify(input), env, NOW)
    await run(JSON.stringify(notification("permission_prompt")), env, NOW)
    const lines = await sent()
    expect(lines.map(({ job, to }) => [job, to])).toEqual([["stuck-alert", "m4n7pq-builder"]])
    expect(lines[0]!.text).toContain("rm -rf build")
    expect(lines[0]!.text).toContain("Clearing the build.")
    expect(lines[0]!.text).toContain("PG-1: fix it")
    expect(lines[0]!.text).toContain(
      `playground picker k3m9px-worker allow ${callKey({ command: "rm -rf build" })}.`,
    )
  })

  test("a call with no command, file or URL (an MCP tool's) shows its whole input beside the key", async () => {
    const { env, sent, transcript } = setup("k3m9px-worker")
    const tool_input = { channel: "C0123", text: "hello" }
    await run(
      JSON.stringify({
        ...permission("mcp__slack__post"),
        tool_input,
        transcript_path: transcript,
      }),
      env,
      NOW,
    )
    const [line] = await sent()
    expect(line!.text).toContain(`:\n${JSON.stringify(tool_input)}\n`)
    expect(line!.text).toContain(`allow ${callKey(tool_input)}.`)
  })

  test("a failed turn alerts too; a working or idle one does not", async () => {
    const { env, sent } = setup("k3m9px-worker")
    await run(JSON.stringify(PROMPT), env, NOW)
    await run(JSON.stringify(STOP), env, NOW)
    expect(await sent()).toEqual([])
    await run(JSON.stringify(failure("server_error", "API Error: 500")), env, NOW)
    expect((await sent()).map(({ to }) => to)).toEqual(["m4n7pq-builder"])
  })

  test("dispatcher's own prompt and a session outside the factory queue nothing", async () => {
    for (const name of ["dispatcher", "notes"]) {
      const { env, sent } = setup(name)
      await run(JSON.stringify(permission("Bash")), env, NOW)
      expect(await sent()).toEqual([])
    }
  })
})

describe("a permission prompt in the dispatcher's session is refused the moment it opens (PG-4802)", () => {
  const hook = join(import.meta.dir, "..", "..", "..", "scripts", "hooks", "session-state.ts")
  // What the hook, run as Claude Code runs it, prints for an input: its whole answer.
  const answer = async (input: object | string, role?: string, name?: string) => {
    const config = mkdtempSync(join(scratch, "refuse-"))
    if (name) {
      mkdirSync(join(config, "sessions"))
      writeFileSync(
        join(config, "sessions", "0.json"),
        JSON.stringify({ name, pid: process.pid, sessionId: ID }),
      )
    }
    const child = Bun.spawn([process.execPath, "--no-env-file", hook], {
      env: {
        ...envOf(config),
        HOME: config,
        PATH: process.env.PATH,
        ...(role === undefined ? {} : { PLAYGROUND_ROLE: role }),
      },
      stderr: "pipe",
      stdin: new Response(typeof input === "string" ? input : JSON.stringify(input)),
      stdout: "pipe",
    })
    const [out, code] = [await new Response(child.stdout).text(), await child.exited]
    const file = Bun.file(statePath(envOf(config), ID))
    return { code, out, record: (await file.exists()) ? await file.json() : null }
  }
  const call = (command: string, more: object = {}) => ({
    ...permission("Bash"),
    permission_mode: "bypassPermissions",
    permission_suggestions: [],
    tool_input: { command },
    ...more,
  })
  const decision = (out: string) =>
    (JSON.parse(out) as { hookSpecificOutput: { decision: { message: string } } })
      .hookSpecificOutput.decision
  const FLAG = "for x in ${(f)F}; do echo $x; done"

  test("the dispatcher's is denied in Claude Code's own shape, and the record stays", async () => {
    const { code, out, record } = await answer(call(FLAG), "dispatcher")
    expect(code).toBe(0)
    expect(JSON.parse(out)).toEqual({
      hookSpecificOutput: {
        decision: { behavior: "deny", message: expect.any(String) },
        hookEventName: "PermissionRequest",
      },
    })
    expect(record).toMatchObject({ reason: "permission", state: "stuck", tool: "Bash" })
  })

  test("a command Claude Code cannot read is told so, with the plain form, and to ask the owner of a removal", async () => {
    const { message } = decision((await answer(call(FLAG), "dispatcher")).out)
    expect(message).toContain("Claude Code could not read this command")
    expect(message).toContain('echo "$F" | while read -r f; do ...; done')
    expect(message).toContain(
      "If it deletes something, do not send it again in any form: say what you wanted to delete and why, to the owner.",
    )
  })

  test.each([
    ["a removal it read", call("rm -rf ~/x/*/")],
    ["a command with no form we know", call("cat <<'E'\nx\nE")],
    ["another tool's", { ...permission("WebFetch"), tool_input: { url: "https://x.test" } }],
  ])("%s is told only that it would have waited", async (_name, input) => {
    const { message } = decision((await answer(input, "dispatcher")).out)
    // a simpler shape means nothing for another tool, and would read as a way round its question
    expect(message.includes("simpler shape")).toBe(input.tool_name === "Bash")
    expect(message).toContain("would have waited for an answer")
    expect(message).not.toContain("could not read")
    expect(message).toContain("do not send it again in any form")
  })

  test("a command too deep to read, and another tool that holds the form, are told only that they would have waited", async () => {
    for (const input of [
      call(`echo \${(f)F} ${"$(".repeat(50_000)}`),
      { ...permission("WebFetch"), tool_input: { command: FLAG } },
    ])
      expect(decision((await answer(input, "dispatcher")).out).message).toStartWith(
        "This call would have waited",
      )
  })

  test("a session is the dispatcher's by its registry name too", async () => {
    expect((await answer(call(FLAG), undefined, "dispatcher")).out).toContain('"behavior":"deny"')
    expect((await answer(call(FLAG), undefined, "k3m9px-worker")).out).toBe("")
  })

  test("a subagent's in the dispatcher's session is denied too", async () => {
    const { out } = await answer(call(FLAG, { agent_id: "a1" }), "dispatcher")
    expect(out).toContain('"behavior":"deny"')
  })

  test("a picker and a plan keep waiting for the owner", async () => {
    for (const tool of ["AskUserQuestion", "ExitPlanMode"])
      expect((await answer(permission(tool), "dispatcher")).out).toBe("")
  })

  test("another session's prompt keeps waiting for its manager", async () => {
    for (const role of ["lead", "worker", "reviewer", "tester", "runner", "probe", undefined])
      expect((await answer(call(FLAG), role)).out).toBe("")
  })

  test("no input makes it answer anything but a denial", async () => {
    const inputs = [
      ...["allow", "yes", "", "ls", FLAG, "rm -rf /"].map((command) => call(command)),
      call("ls", { permission_suggestions: [{ behavior: "allow", type: "addRules" }] }),
      call("ls", { decision: { behavior: "allow" } }),
      { ...permission("Bash"), tool_input: null },
      { ...permission("Bash"), tool_name: undefined },
      { ...permission("Bash"), session_id: "../x" },
      ...["Notification", "PermissionDenied", "PostToolUse", "PreToolUse", "Stop"].map((event) => ({
        ...call(FLAG),
        hook_event_name: event,
      })),
      "not json",
      "null",
    ]
    for (const input of inputs) {
      const { code, out } = await answer(input, "dispatcher")
      expect(code).toBe(0)
      if (out) expect(JSON.parse(out).hookSpecificOutput.decision.behavior).toBe("deny")
      const asked = typeof input === "object" && input.hook_event_name === "PermissionRequest"
      expect(out !== "").toBe(asked)
    }
  }, 30_000)
})

describe("the shell-pane launcher checks its environment against the claude process it runs under", () => {
  // A config folder whose Claude Code registry names `pid` as session ID's claude process.
  const registry = (name: string, pid: number, entry: object = { pid, sessionId: ID }) => {
    const config = join(scratch, name)
    mkdirSync(join(config, "sessions"), { recursive: true })
    writeFileSync(join(config, "sessions", `${pid}.json`), JSON.stringify(entry))
    return config
  }
  // A launcher, 100, two shells below its claude process, 300, as a Bash call puts it; claude was started with `role` and the config folder named, or with `env` alone when given.
  const procsOf =
    (config: string, role?: string, claude = "/opt/claude/bin/claude", env?: Proc["env"]) =>
    (pid: number): Proc | undefined =>
      ({
        100: { comm: "/bin/zsh", env: {}, ppid: 200 },
        200: { comm: "bash", env: {}, ppid: 300 },
        300: {
          comm: claude,
          env: env ?? {
            CLAUDE_CONFIG_DIR: config,
            ...(role === undefined ? {} : { PLAYGROUND_ROLE: role }),
          },
          ppid: 1,
        },
      })[pid]
  const caller = (
    config: string,
    role: string | undefined,
    extra: Record<string, string | undefined>,
  ) => callerRefusal({ CLAUDE_CODE_SESSION_ID: ID, ...extra }, 100, procsOf(config, role))

  test("the hook's record holds no role, since the check reads claude's own", async () => {
    const env = envOf(join(scratch, "no-role"))
    await run(JSON.stringify(PROMPT), { ...env, PLAYGROUND_ROLE: "worker" }, NOW)
    expect(await Bun.file(statePath(env, ID)).json()).not.toHaveProperty("role")
  })

  test("a caller whose session id and role match its claude process's passes", async () => {
    const config = registry("caller-match", 300)
    expect(await caller(config, "worker", { PLAYGROUND_ROLE: "worker" })).toBeUndefined()
    expect(await caller(config, undefined, { PLAYGROUND_ROLE: undefined })).toBeUndefined()
  })

  test("a caller that names another role, or drops its own, is refused", async () => {
    const config = registry("caller-role", 300)
    expect(await caller(config, "worker", { PLAYGROUND_ROLE: "lead" })).toContain(
      "PLAYGROUND_ROLE (lead) is not the role its claude process was started with (worker)",
    )
    expect(await caller(config, "worker", { PLAYGROUND_ROLE: undefined })).toContain(
      "PLAYGROUND_ROLE (unset) is not the role its claude process was started with (worker)",
    )
  })

  test("a prefix that moves the config, data or home folder still reads the claude process above", async () => {
    const config = registry("caller-moved", 300)
    const moved = {
      CLAUDE_CONFIG_DIR: "/nowhere",
      HOME: "/nowhere",
      PLAYGROUND_DATA_DIR: "/nowhere",
    }
    expect(await sessionAbove(100, procsOf(config, "worker"))).toEqual({
      pid: 300,
      role: "worker",
      sessionId: ID,
    })
    expect(await caller(config, "worker", { ...moved, PLAYGROUND_ROLE: "worker" })).toBeUndefined()
    expect(await caller(config, "worker", { ...moved, PLAYGROUND_ROLE: undefined })).toContain(
      "PLAYGROUND_ROLE (unset)",
    )
  })

  test("a claude process started with HOME alone reads its registry from its own HOME's .claude, not the launcher's", async () => {
    registry(join("claude-home", ".claude"), 300)
    const procs = procsOf("", "worker", undefined, {
      HOME: join(scratch, "claude-home"),
      PLAYGROUND_ROLE: "worker",
    })
    expect((await sessionAbove(100, procs))?.sessionId).toBe(ID)
    expect(
      await callerRefusal(
        { CLAUDE_CODE_SESSION_ID: ID, HOME: "/nowhere", PLAYGROUND_ROLE: "worker" },
        100,
        procs,
      ),
    ).toBeUndefined()
  })

  test("a claude process whose environment reads back empty, or names no config or home folder, names no session id and is refused", async () => {
    const empty = procsOf("", undefined, undefined, {})
    expect(await sessionAbove(100, empty)).toEqual({ pid: 300, role: "" })
    expect(await callerRefusal({ CLAUDE_CODE_SESSION_ID: ID }, 100, empty)).toContain(
      "registry names no session for the claude process above it (300)",
    )
    const homeless = procsOf("", "worker", undefined, { PLAYGROUND_ROLE: "worker" })
    expect(
      await callerRefusal({ CLAUDE_CODE_SESSION_ID: ID, PLAYGROUND_ROLE: "worker" }, 100, homeless),
    ).toContain("registry names no session for the claude process above it (300)")
  })

  test("a caller that names another session id, or none, is refused", async () => {
    const config = registry("caller-id", 300)
    expect(
      await caller(config, "worker", {
        CLAUDE_CODE_SESSION_ID: "s-other",
        PLAYGROUND_ROLE: "worker",
      }),
    ).toContain(`CLAUDE_CODE_SESSION_ID (s-other) is not the session it runs under (${ID})`)
    expect(
      await caller(config, "worker", {
        CLAUDE_CODE_SESSION_ID: undefined,
        PLAYGROUND_ROLE: "worker",
      }),
    ).toContain("CLAUDE_CODE_SESSION_ID (unset)")
  })

  test("a registry entry for a process that is not claude names no session", async () => {
    const config = registry("caller-not-claude", 200)
    const procs = procsOf(config, "worker", "/usr/bin/python3")
    expect(await sessionAbove(100, procs)).toBeUndefined()
    expect(
      await callerRefusal({ CLAUDE_CODE_SESSION_ID: ID, PLAYGROUND_ROLE: "worker" }, 100, procs),
    ).toContain("no Claude Code session runs above it")
  })

  test("a claude process the registry has no entry for, or one whose pid is another's, names no session id", async () => {
    expect(
      await caller(registry("caller-unregistered", 999), "worker", { PLAYGROUND_ROLE: "worker" }),
    ).toContain("registry names no session for the claude process above it (300)")
    const misnamed = registry("caller-misnamed", 300, { pid: 7, sessionId: ID })
    expect((await sessionAbove(100, procsOf(misnamed, "worker")))?.sessionId).toBeUndefined()
  })

  test("procOf reads this process's parent and executable", () => {
    const self = procOf(process.pid)
    expect(self?.ppid).toBe(process.ppid)
    expect(self?.comm).toContain("bun")
    expect(procOf(2 ** 22 + 1)).toBeUndefined()
  })

  // The launcher as a session runs it: under a stand-in claude process (this test's bun, linked as claude) started with `role` and a scratch config folder, or with a HOME of its own alone when `homeOnly`, whose registry it writes for itself; its herdr, a stand-in that logs each call and fails, is the first thing a passed check reaches.
  async function launch(
    name: string,
    role: string,
    launcherEnv: Record<string, string | undefined>,
    homeOnly = false,
  ) {
    const root = join(scratch, name)
    const config = join(root, "config")
    const home = join(root, "home")
    const claudeHome = join(root, "claude-home")
    const sessions = homeOnly ? join(claudeHome, ".claude", "sessions") : join(config, "sessions")
    mkdirSync(sessions, { recursive: true })
    mkdirSync(join(home, ".playground", "bin"), { recursive: true })
    const claude = join(root, "bin", "claude")
    mkdirSync(join(root, "bin"))
    symlinkSync(process.execPath, claude)
    const wrapper = join(root, "claude.ts")
    writeFileSync(
      wrapper,
      [
        `import { writeFileSync } from "node:fs"`,
        `writeFileSync(${JSON.stringify(sessions)} + "/" + process.pid + ".json", JSON.stringify({ pid: process.pid, sessionId: ${JSON.stringify(ID)} }))`,
        `const [env, ...cmd] = process.argv.slice(2)`,
        `const child = Bun.spawn(cmd, { env: JSON.parse(env!), stderr: "inherit", stdout: "inherit" })`,
        `process.exit(await child.exited)`,
      ].join("\n"),
    )
    const log = join(home, "herdr.log")
    writeFileSync(
      join(home, ".playground", "bin", "herdr"),
      `#!/bin/sh\necho "$@" >> '${log}'\necho '{"error":{"message":"stand-in herdr"}}'\nexit 1\n`,
      { mode: 0o755 },
    )
    const env = {
      ...envOf(config),
      CLAUDE_CODE_SESSION_ID: ID,
      HOME: home,
      PATH: process.env.PATH,
      ...launcherEnv,
    }
    const shellPane = join(import.meta.dir, "..", "..", "..", "scripts", "shell-pane.ts")
    const launcher = Bun.spawn(
      [
        claude,
        "run",
        "--no-env-file",
        wrapper,
        JSON.stringify(env),
        process.execPath,
        "run",
        "--no-env-file",
        shellPane,
        "run",
        "w1:p1",
        "echo hi",
      ],
      {
        env: {
          ...(homeOnly ? { HOME: claudeHome } : { CLAUDE_CONFIG_DIR: config, HOME: home }),
          PATH: process.env.PATH,
          PLAYGROUND_ROLE: role,
        },
        stderr: "pipe",
        stdout: "pipe",
      },
    )
    const [err, code] = await Promise.all([new Response(launcher.stderr).text(), launcher.exited])
    const calls = (await Bun.file(log).exists()) ? await Bun.file(log).text() : ""
    return { calls, code, config, err }
  }

  test("a session that rewrote its record's role to none and drops its own is still refused, and calls no herdr", async () => {
    const config = join(scratch, "launch-rewrote", "config")
    const record = statePath(envOf(config), ID)
    mkdirSync(join(record, ".."), { recursive: true })
    writeFileSync(
      record,
      JSON.stringify({
        at: NOW.toISOString(),
        event: "UserPromptSubmit",
        role: "",
        sessionId: ID,
        state: "working",
      }),
    )
    const { calls, code, err } = await launch("launch-rewrote", "worker", {
      PLAYGROUND_ROLE: undefined,
    })
    expect(code).toBe(1)
    expect(err).toContain(
      "PLAYGROUND_ROLE (unset) is not the role its claude process was started with (worker)",
    )
    expect(calls).toBe("")
  })

  test("a launcher whose role differs from its claude process's refuses and calls no herdr", async () => {
    const { calls, code, err } = await launch("launch-refused", "worker", {
      PLAYGROUND_ROLE: "lead",
    })
    expect(code).toBe(1)
    expect(err).toContain("PLAYGROUND_ROLE (lead) is not the role")
    expect(calls).toBe("")
  })

  test("a launcher whose session id differs from its claude process's refuses and calls no herdr", async () => {
    const { calls, code, err } = await launch("launch-other-id", "worker", {
      CLAUDE_CODE_SESSION_ID: "s-other",
      PLAYGROUND_ROLE: "worker",
    })
    expect(code).toBe(1)
    expect(err).toContain("CLAUDE_CODE_SESSION_ID (s-other) is not the session it runs under")
    expect(calls).toBe("")
  })

  test("a launcher whose prefix moved the config folder still reads its claude process, and goes on to herdr", async () => {
    const { calls, err } = await launch("launch-moved", "worker", {
      CLAUDE_CONFIG_DIR: join(scratch, "launch-moved", "elsewhere"),
      PLAYGROUND_ROLE: "worker",
    })
    expect(err).toContain("herdr pane get: stand-in herdr")
    expect(calls).toBe("pane get w1:p1\n")
  })

  test("a launcher whose environment matches its claude process's goes on to herdr as before", async () => {
    const { calls, code, err } = await launch("launch-passed", "worker", {
      PLAYGROUND_ROLE: "worker",
    })
    expect(code).toBe(1)
    expect(err).toContain("herdr pane get: stand-in herdr")
    expect(calls).toBe("pane get w1:p1\n")
  })

  test("a launcher under a claude process started with HOME alone reads the registry from claude's HOME, not its own, and goes on to herdr", async () => {
    const { calls, err } = await launch(
      "launch-home-only",
      "worker",
      { PLAYGROUND_ROLE: "worker" },
      true,
    )
    expect(err).toContain("herdr pane get: stand-in herdr")
    expect(calls).toBe("pane get w1:p1\n")
  })
})
