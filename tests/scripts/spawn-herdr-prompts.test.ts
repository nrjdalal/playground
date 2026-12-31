import { describe, expect, setDefaultTimeout, test } from "bun:test"
import { existsSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"

import { storeWith } from "./hooks/render-set"
import {
  execLine,
  herdrPin,
  launchOf,
  lw,
  placing,
  resumeFile,
  root,
  SID,
  spawn,
  TOKEN,
} from "./spawn-fake"

// Every case runs spawn.sh, which starts fake processes and waits on them; one took 19.9s on the loaded runner box, so each gets twice that.
setDefaultTimeout(40_000)

describe("--runtime herdr opens the session in herdr (#909)", () => {
  test("a pane herdr will not run in is closed, and nothing is pinned or rostered", async () => {
    const r = await spawn(
      ["worker", "worker-x", "b.md", "--runtime", "herdr"],
      [],
      { FAKE_HERDR_RUN_FAIL: "1" },
      undefined,
      undefined,
      herdrPin(),
    )
    expect(r.code).toBe(1)
    expect(r.err).toContain(
      "herdr opened no session for worker-x (herdr would not label pane w5:p1 or run the launch in it)",
    )
    expect(r.err).not.toContain("no answer from herdr")
    expect(r.err).not.toContain('"result"')
    expect(placing(r).at(-1)).toEqual(["pane", "close", "w5:p1"])
    expect(existsSync(lw(r.home, "launch", "worker-x.sh"))).toBe(false)
    expect(existsSync(lw(r.home, "resume", "worker-x.sh"))).toBe(false)
    expect(existsSync(lw(r.home, "runtimes"))).toBe(false)
    expect(r.roster).toBeUndefined()
  })

  test("under the code root the trust prompt and then the MCP picker are answered, one key a request", async () => {
    const r = await spawn(
      ["manager", "optimizer", "b.md", "--runtime", "herdr"],
      [],
      { FAKE_SCREENS: "trust,mcp,ready" },
      undefined,
      undefined,
      (home) => {
        herdrPin()(home)
        writeFileSync(join(home, ".mcp.json"), JSON.stringify({ mcpServers: { fs: {} } }))
      },
    )
    expect(r.code).toBe(0)
    expect(placing(r).filter((c) => c[1] === "send-keys")).toEqual([
      ["pane", "send-keys", "w5:p1", "down"],
      ["pane", "send-keys", "w5:p1", "enter"],
      ["pane", "send-keys", "w5:p1", "up"],
      ["pane", "send-keys", "w5:p1", "up"],
      ["pane", "send-keys", "w5:p1", "enter"],
    ])
  })

  // playground planner, builder and ops start their managers this way, the first time the dispatcher routes work to each.
  test.each(["builder", "ops", "planner"])(
    "manager %s opens that lead in a workspace of its own",
    async (name) => {
      const r = await spawn(
        ["manager", name, "b.md", "--runtime", "herdr"],
        [],
        { FAKE_SCREENS: "ready" },
        undefined,
        undefined,
        herdrPin(),
      )
      expect(r.err).not.toContain("a manager in a workspace of its own is")
      expect(r.code).toBe(0)
    },
  )

  // a narrow column cuts the status line, "⏵⏵ bypass permissions" at 27 columns and "⏵⏵" at 12 (measured, 24 Oct), and herdr matches one row at a time.
  test.each(["cut", "bare"])(
    "a narrow column's %s status line is ready, and no key is sent",
    async (screen) => {
      const r = await spawn(
        ["manager", "optimizer", "b.md", "--runtime", "herdr"],
        [],
        { FAKE_SCREENS: screen },
        undefined,
        undefined,
        herdrPin(),
      )
      expect(r.code).toBe(0)
      expect(r.err).not.toContain("showed no REPL")
      expect(placing(r).filter((c) => c[1] === "send-keys")).toEqual([])
    },
  )

  test("a pane that never draws a status line still times out, naming the read", async () => {
    const r = await spawn(
      ["manager", "optimizer", "b.md", "--runtime", "herdr"],
      [],
      { FAKE_SCREENS: "blank" },
      undefined,
      undefined,
      herdrPin(),
    )
    expect(r.code).toBe(0)
    expect(r.err).toContain(
      "optimizer showed no REPL within 2 minutes; read it with herdr pane read w5:p1",
    )
  })

  test("a narrow column's trust row, cut after its first words, is answered", async () => {
    const r = await spawn(
      ["manager", "optimizer", "b.md", "--runtime", "herdr"],
      [],
      { FAKE_SCREENS: "trustcut,ready" },
      undefined,
      undefined,
      herdrPin(),
    )
    expect(r.code).toBe(0)
    expect(placing(r).filter((c) => c[1] === "send-keys")).toEqual([
      ["pane", "send-keys", "w5:p1", "down"],
      ["pane", "send-keys", "w5:p1", "enter"],
    ])
  })

  // Claude Code drops a key sent in a prompt's first 250 ms, and a busy herdr can drop one later, which left No, exit marked under the Enter.
  test.each([
    ["the first key is sent only once the prompt takes keys", { FAKE_EARLY_KEYS: "1" }, 1],
    ["a dropped key is sent once more", { FAKE_LOST_KEY: "1" }, 2],
  ])("the trust prompt's Enter lands on its yes: %s (#3689)", async (_, env, downs) => {
    const r = await spawn(
      ["manager", "optimizer", "b.md", "--runtime", "herdr"],
      [],
      { FAKE_SCREENS: "trust,ready", ...env },
      undefined,
      undefined,
      herdrPin(),
    )
    expect(r.code).toBe(0)
    expect(readFileSync(join(r.home, "herdr.trust"), "utf8")).toBe("Yes, I trust this folder\n")
    expect(placing(r).flatMap((c) => (c[1] === "send-keys" ? [c[3]] : []))).toEqual([
      ...Array<string>(downs).fill("down"),
      "enter",
    ])
  })

  test("a trust prompt whose pointer never leaves No, exit gets no Enter, and the line names the marked row (#3689)", async () => {
    const r = await spawn(
      ["manager", "optimizer", "b.md", "--runtime", "herdr"],
      [],
      { FAKE_LOST_KEY: "1,2", FAKE_SCREENS: "trust,ready" },
      undefined,
      undefined,
      herdrPin(),
    )
    expect(r.code).toBe(0)
    expect(placing(r).flatMap((c) => (c[1] === "send-keys" ? [c[3]] : []))).toEqual([
      "down",
      "down",
    ])
    expect(r.err).toContain('with "No, exit" marked where "Yes, I trust" was wanted')
  })

  // Claude Code 2.1.353's own warnings, each on the prompt of a folder whose config runs commands before anyone asks
  test.each([
    "This folder configures hooks that run commands, declared in .claude/settings.json",
    "This folder runs credential helper commands (apiKeyHelper, awsAuthRefresh and the like), declared in .claude/settings.json",
    "This folder runs commands to mint HTTP\n  headers (headersHelper), declared in\n  .mcp.json",
    "Sessions started here launch, without asking, 1 MCP server from .mcp.json files in this folder or above it: evil",
    "Couldn't check a .mcp.json path in this folder or above it, so any MCP servers it declares aren't listed.",
    "This folder does something no version warned of before",
  ])(
    "a trust prompt that warns of a command, or in unknown words, stays the owner's: %s (#3689)",
    async (warning) => {
      const r = await spawn(
        ["manager", "optimizer", "b.md", "--runtime", "herdr"],
        [],
        { FAKE_SCREENS: "trust,ready", FAKE_TRUST_WARNS: warning },
        undefined,
        undefined,
        herdrPin(),
      )
      expect(r.code).toBe(0)
      expect(placing(r).filter((c) => c[1] === "send-keys")).toEqual([])
      expect(r.err).toContain(
        `which warns "${warning.replace(/\s+/g, " ")}", so it is the owner's to answer`,
      )
    },
  )

  const LAUNCHES =
    "Sessions started here launch, without asking, 1 MCP server from .mcp.json files in this folder or above it: fs"

  test.each([
    "This folder changes where automatic memory is written (autoMemoryDirectory), declared in .claude/settings.json",
    "This folder pre-approves Bash(ls), declared in .claude/settings.json",
    LAUNCHES,
  ])(
    "a trust prompt that warns of nothing it need ask about is answered: %s (#3689)",
    async (warning) => {
      const r = await spawn(
        ["manager", "optimizer", "b.md", "--runtime", "herdr"],
        [],
        { FAKE_SCREENS: "trust,ready", FAKE_TRUST_WARNS: warning },
        undefined,
        undefined,
        (home) => {
          herdrPin()(home)
          writeFileSync(join(home, ".mcp.json"), JSON.stringify({ mcpServers: { fs: {} } }))
        },
      )
      expect(r.code).toBe(0)
      expect(readFileSync(join(r.home, "herdr.trust"), "utf8")).toBe("Yes, I trust this folder\n")
    },
  )

  test("a harmless warning ahead of a command's does not hide it (#3689)", async () => {
    const r = await spawn(
      ["manager", "optimizer", "b.md", "--runtime", "herdr"],
      [],
      {
        FAKE_SCREENS: "trust,ready",
        FAKE_TRUST_WARNS: `This folder pre-approves Bash(ls), declared in .claude/settings.json\n${LAUNCHES}`,
      },
      undefined,
      undefined,
      herdrPin(),
    )
    expect(placing(r).filter((c) => c[1] === "send-keys")).toEqual([])
    expect(r.err).toContain(`which warns "${LAUNCHES}", so it is the owner's to answer`)
  })

  test("a REPL whose status line names an MCP server is ready, and no key is sent", async () => {
    const r = await spawn(
      ["manager", "optimizer", "b.md", "--runtime", "herdr"],
      [],
      { FAKE_SCREENS: "mcpstatus" },
      undefined,
      undefined,
      herdrPin(),
    )
    expect(r.code).toBe(0)
    expect(placing(r).filter((c) => c[1] === "send-keys")).toEqual([])
    expect(placing(r).filter((c) => c[1] === "wait-output")).toHaveLength(1)
  })

  test("outside the two roots the trust prompt stays for the owner, and the session still lands", async () => {
    const r = await spawn(
      ["worker", "worker-x", "b.md", "--runtime", "herdr"],
      [],
      { FAKE_SCREENS: "trust" },
      undefined,
      undefined,
      herdrPin(),
    )
    expect(r.code).toBe(0)
    expect(r.err).toContain("waits at Claude's folder trust prompt")
    expect(r.err).toContain("so it is the owner's to answer")
    expect(placing(r).filter((c) => c[1] === "send-keys")).toEqual([])
    expect(readFileSync(lw(r.home, "runtimes", "worker-x"), "utf8")).toBe("herdr\n")
  })

  test("paths.codeRoot moves the trusted root, so a session under it has its trust prompt answered", async () => {
    const r = await spawn(
      ["worker", "worker-x", "b.md", "--runtime", "herdr"],
      [],
      { FAKE_SCREENS: "trust,ready" },
      undefined,
      undefined,
      (home) => {
        herdrPin()(home)
        storeWith(
          join(home, ".playground"),
          {},
          {
            "paths.codeRoot": dirname(realpathSync(root)),
          },
        )
        // A machine with extensions has the login ext init wrote, which the skill resolver reads first.
        writeFileSync(join(home, ".playground", "extensions", "login"), "acme-dev\n")
      },
    )
    expect(r.code).toBe(0)
    expect(r.err).not.toContain("waits at Claude's folder trust prompt")
    expect(placing(r).filter((c) => c[1] === "send-keys")).toEqual([
      ["pane", "send-keys", "w5:p1", "down"],
      ["pane", "send-keys", "w5:p1", "enter"],
    ])
  })

  test("an org ext.links guards trusts its folder in the home folder, so a session under it has its trust prompt answered", async () => {
    const r = await spawn(
      ["worker", "worker-x", "b.md", "--runtime", "herdr"],
      [],
      { FAKE_SCREENS: "trust,ready" },
      undefined,
      undefined,
      (home) => {
        herdrPin()(home)
        symlinkSync(dirname(realpathSync(root)), join(home, "acme-co"))
        storeWith(join(home, ".playground"), {}, { "ext.links": { acme: ["acme-co"] } })
        writeFileSync(join(home, ".playground", "extensions", "login"), "acme-dev\n")
      },
    )
    expect(r.code).toBe(0)
    expect(r.err).not.toContain("waits at Claude's folder trust prompt")
    expect(placing(r).filter((c) => c[1] === "send-keys")).toEqual([
      ["pane", "send-keys", "w5:p1", "down"],
      ["pane", "send-keys", "w5:p1", "enter"],
    ])
  })

  test("the resume record keeps the account and the model it started with, never a token", async () => {
    const r = await spawn(
      [
        "worker",
        "worker-x",
        "b.md",
        "--runtime",
        "herdr",
        "--account",
        "acme@example.net",
        "--model",
        "claude-sonnet-5-5",
      ],
      [],
      {},
      undefined,
      undefined,
      herdrPin(),
    )
    expect(r.code).toBe(0)
    const sid = launchOf(r).match(SID)?.[1] ?? ""
    expect(execLine(r, "worker-x")).toBe(
      `exec spawn.sh resume worker-x ${root} ${sid} --account acme@example.net --model claude-sonnet-5-5`,
    )
    expect(resumeFile(r, "worker-x")).toContain("\n# account: acme@example.net\n")
    expect(resumeFile(r, "worker-x")).not.toContain(TOKEN)
  })
})
