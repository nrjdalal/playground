import { describe, expect, test } from "bun:test"

import { promptKey, refusalOf } from "../../../../../packages/scripts/src/playground/prompt"
import { alertText, callKey, callOf } from "../../../../../packages/scripts/src/stuck-alert"

const RULE = "─".repeat(60)
const DASHES = "╌".repeat(60)
// A hook's confirmation prompt in the shape Claude Code draws it: a full rule, the command between two dashed rules, the hook's reason and plugin lines, then its question; a prompt taller than the pane is clipped to its last rows, with no marker row.
const hookPrompt = (command: string) =>
  [
    `⏺ Bash(${command.split("\n")[0]})`,
    RULE,
    " Bash command",
    "",
    DASHES,
    ...command.split("\n").map((line) => ` │ ${line}`),
    DASHES,
    "",
    " Hook tool.check requires confirmation for this command:",
    " made-up-guard asks before a call that writes under a made-up folder,",
    " since that folder is kept for made-up notes.",
    " (plugin: made-up-plugin)",
    "",
    " Do you want to proceed?",
    " ❯ 1. Yes",
    "   2. No",
    "",
    " Esc to cancel",
  ].join("\n")
// What `herdr pane read --source visible` returns: the pane's last rows alone, 24 of them as a manager's pane showed on 13 Nov.
const visible = (screen: string, rows = 24) => screen.split("\n").slice(-rows).join("\n")
// A transcript whose calls all wait on their result: a Bash command by its text, any other tool as [name, input].
const waiting = (...calls: (string | [string, Record<string, unknown>])[]) =>
  calls
    .map((call, i) => {
      const [name, input] = typeof call === "string" ? ["Bash", { command: call }] : call
      return JSON.stringify({
        message: { content: [{ id: `t${i}`, input, name, type: "tool_use" }] },
        type: "assistant",
      })
    })
    .join("\n")
const SHORT = "echo made-up > /tmp/made-up/note.txt"
const LONG = [
  "cat > /tmp/made-up/notes.md <<'EOF'",
  ...Array.from({ length: 50 }, (_, i) => `made-up line ${i + 1}`),
  "EOF",
].join("\n")

describe("a hook's confirmation prompt", () => {
  test("a short command's prompt is its waiting call's", () => {
    const screen = visible(hookPrompt(SHORT))
    expect(refusalOf("k3m9px-worker", screen, waiting(SHORT), callKey({ command: SHORT }))).toBe("")
    expect(promptKey(screen, waiting(SHORT))).toBe(callKey({ command: SHORT }))
  })

  test("a long command's prompt, its top rule above the visible screen, is its waiting call's", () => {
    const screen = visible(hookPrompt(LONG))
    expect(screen).not.toContain(RULE)
    expect(refusalOf("k3m9px-worker", screen, waiting(LONG), callKey({ command: LONG }))).toBe("")
    expect(promptKey(screen, waiting(SHORT, LONG))).toBe(callKey({ command: LONG }))
  })

  test("a long command's cut prompt is not another waiting call's", () => {
    const screen = visible(hookPrompt(LONG))
    expect(
      refusalOf("k3m9px-worker", screen, waiting(SHORT, LONG), callKey({ command: SHORT })),
    ).toBe(
      "k3m9px-worker's prompt is not for the call with key " +
        `${callKey({ command: SHORT })}; nothing was pressed`,
    )
  })

  test("a long command's cut prompt is not a waiting Write's whose file name it shows", () => {
    const command = `${LONG}\nwc -l /tmp/made-up/notes.md`
    const write = { content: "made-up", file_path: "/tmp/made-up/notes.md" }
    const screen = visible(hookPrompt(command))
    expect(
      refusalOf("k3m9px-worker", screen, waiting(command, ["Write", write]), callKey(write)),
    ).toBe(
      `k3m9px-worker's prompt is not for the call with key ${callKey(write)}; nothing was pressed`,
    )
  })

  test("a long command's cut prompt may be a waiting parent's or another command's with the same last rows", () => {
    const screen = visible(hookPrompt(LONG))
    const parent: [string, Record<string, unknown>] = ["Agent", { prompt: "Made-up notes" }]
    for (const other of [parent, LONG.replace("notes.md", "other.md")])
      expect(
        refusalOf("k3m9px-worker", screen, waiting(other, LONG), callKey({ command: LONG })),
      ).toContain("k3m9px-worker's prompt may be another waiting call's")
  })

  test("a screen with no prompt still gets no key", () => {
    const screen = visible(LONG)
    expect(refusalOf("k3m9px-worker", screen, waiting(LONG), callKey({ command: LONG }))).toBe(
      "k3m9px-worker's pane shows no permission prompt; nothing was pressed",
    )
    expect(promptKey(screen, waiting(LONG))).toBeNull()
  })

  test("a question with no rule and no dashed rule above it is no prompt", () => {
    const screen = [SHORT, " Do you want to proceed?", " ❯ 1. Yes", "   2. No"].join("\n")
    expect(refusalOf("k3m9px-worker", screen, waiting(SHORT), callKey({ command: SHORT }))).toBe(
      "k3m9px-worker's pane shows no permission prompt; nothing was pressed",
    )
  })
})

// The alert file as the hook writes it, one line for each call of the session's that raised a prompt.
const NAME = "k3m9px-worker"
const alerted = (
  input: Record<string, unknown>,
  { at = "2026-12-24T16:25:54Z", last = "", name = NAME, tool = "Bash" } = {},
) =>
  JSON.stringify({
    at,
    job: "stuck-alert",
    text: alertText({
      detail: callOf(input),
      key: callKey(input),
      last,
      name,
      reason: "permission",
      state: "stuck",
      task: "a made-up task",
      tool,
    }),
    to: "m4n7pq-builder",
  })
// A line the session wrote, with its time.
const said = (timestamp: string) =>
  JSON.stringify({ message: { content: [] }, timestamp, type: "assistant" })
// A call that ran, with its result's time, after an older line.
const ran = (command: string, timestamp: string) =>
  [
    said("2026-12-24T16:00:00Z"),
    waiting(command).replace('"t0"', '"r0"'),
    JSON.stringify({
      message: { content: [{ tool_use_id: "r0", type: "tool_result" }] },
      timestamp,
      type: "user",
    }),
  ].join("\n")
const LATE = `${NAME} has no call waiting with key ${callKey({ command: SHORT })}; nothing was pressed. Its transcript may get the call late, so try again in a few seconds`

describe("a call its transcript does not hold yet (#4587)", () => {
  const key = callKey({ command: SHORT })
  const screen = visible(hookPrompt(SHORT))

  test("its alert's command answers the prompt that shows it whole, whatever else the transcript holds", () => {
    for (const transcript of ["", ran("ls", "2026-12-24T16:26:43Z")])
      expect(refusalOf(NAME, screen, transcript, key, alerted({ command: SHORT }))).toBe("")
    // a command that reads as JSON by itself is still a command
    for (const command of ["true", "42"])
      expect(
        refusalOf(
          NAME,
          visible(hookPrompt(command)),
          "",
          callKey({ command }),
          alerted({ command }),
        ),
      ).toBe("")
    const lines = "cat > /tmp/made-up/a.txt <<'EOF'\nmade-up\nEOF"
    expect(
      refusalOf(
        NAME,
        visible(hookPrompt(lines)),
        "",
        callKey({ command: lines }),
        alerted(
          { command: lines, description: "Write a made-up note" },
          { last: `I ran playground picker ${NAME} allow 00000000. Next` },
        ),
      ),
    ).toBe("")
  })

  test("a call found nowhere is refused, and the refusal says to try again", () => {
    for (const log of [
      "",
      alerted({ command: "ls" }),
      alerted({ command: SHORT }, { name: "x7c2vb-worker" }),
    ])
      expect(refusalOf(NAME, screen, "", key, log)).toBe(LATE)
  })

  test("an alert that does not read, or whose words are not the call its key names, gives no call", () => {
    const good = alerted({ command: SHORT })
    for (const log of [
      good.slice(0, -9),
      "null",
      "[]",
      '{"text":7}',
      good.replaceAll(key, "0badc0de"),
      good.replace("made-up > /tmp", "other > /tmp"),
    ]) {
      expect(refusalOf(NAME, screen, "", key, log)).toBe(LATE)
      // a line that does not read hides no other
      expect(refusalOf(NAME, screen, "", key, `${log}\n${good}`)).toBe("")
    }
  })

  test("a prompt that does not show the alerted command whole gets no key", () => {
    const longer = visible(hookPrompt(`${SHORT} && ls`))
    expect(refusalOf(NAME, longer, "", key, alerted({ command: SHORT }))).toContain(
      "is not for the call with key",
    )
    // cut at the pane's top, and one with no dashed rules: each is a match for a call in the transcript alone
    const plain = [RULE, " Bash command", ` ${SHORT}`, " Do you want to proceed?", " ❯ 1. Yes"]
    for (const [shown, command] of [
      [visible(hookPrompt(LONG)), LONG],
      [plain.join("\n"), SHORT],
    ] as const) {
      const its = callKey({ command })
      expect(refusalOf(NAME, shown, waiting(command), its)).toBe("")
      expect(refusalOf(NAME, shown, "", its, alerted({ command }))).toBe(LATE.replace(key, its))
    }
  })

  test("a file edit's, a file read's or a web address's prompt gets no key from an alert alone", () => {
    const write = { content: "made-up", file_path: "/tmp/made-up/notes.md" }
    const read = { file_path: "/tmp/made-up/notes.md" }
    const fetched = { url: "https://made-up.example/notes" }
    for (const [tool, input] of [
      ["Write", write],
      ["Read", read],
      ["WebFetch", fetched],
    ] as const) {
      const shown = visible(hookPrompt("url" in input ? input.url : input.file_path))
      const its = callKey(input)
      expect(refusalOf(NAME, shown, "", its, alerted(input, { tool }))).toBe(LATE.replace(key, its))
    }
  })

  test("a call with a field beside its command answers to its own key alone, and another tool's to none", () => {
    const whole = { command: SHORT, extra: true }
    const its = callKey(whole)
    expect(refusalOf(NAME, screen, "", its, alerted(whole))).toBe("")
    expect(refusalOf(NAME, screen, "", key, alerted(whole))).toBe(LATE)
    expect(refusalOf(NAME, screen, "", its, alerted(whole, { tool: "Monitor" }))).toBe(
      LATE.replace(key, its),
    )
  })

  test("the frame of a prompt starts at the pane's first column", () => {
    const rows = { dashes: "╌".repeat(5), rule: "─".repeat(5) }
    for (const other of [
      `${SHORT}\n${rows.dashes}\ntouch /tmp/made-up/b`,
      `touch /tmp/made-up/b\n${rows.rule}\n${rows.dashes}\n${SHORT}`,
    ]) {
      // with the bar before each row of the command, and with an indent alone
      for (const row of [" │ ", " "]) {
        const shown = visible(hookPrompt(other).replaceAll(" │ ", row), 40)
        const its = callKey({ command: other })
        const mine = alerted({ command: SHORT })
        for (const [transcript, log] of [
          ["", mine],
          ["", `${mine}\n${alerted({ command: other })}`],
          [waiting(SHORT), ""],
          [waiting(SHORT, other), ""],
        ] as const)
          expect(refusalOf(NAME, shown, transcript, key, log)).toContain("is not for the call")
        expect(refusalOf(NAME, shown, "", its, alerted({ command: other }))).toBe("")
        expect(refusalOf(NAME, shown, waiting(other), its)).toBe("")
      }
    }
  })

  test("a call that ended after its alert gets no key, and one asked again after its end does", () => {
    const log = alerted({ command: SHORT })
    expect(refusalOf(NAME, screen, ran(SHORT, "2026-12-24T16:26:43Z"), key, log)).toBe(LATE)
    expect(refusalOf(NAME, screen, ran(SHORT, "2026-12-24T16:20:00Z"), key, log)).toBe("")
    // a result with no time ends it too
    const undated = ran(SHORT, "2026-12-24T16:20:00Z").replace(
      ',"timestamp":"2026-12-24T16:20:00Z"',
      "",
    )
    expect(refusalOf(NAME, screen, undated, key, log)).toBe(LATE)
  })

  test("another waiting call the screen cannot judge stops the press", () => {
    const mcp = waiting(["mcp__slack__post", { channel: "C1" }])
    expect(refusalOf(NAME, screen, mcp, key, alerted({ command: SHORT }))).toContain(
      "may be another waiting call's",
    )
  })

  test("another alerted command of the session that could own the prompt stops the press, until it ends", () => {
    const [a, b] = ["touch made up", "touch madeup"]
    const its = callKey({ command: a })
    const shown = visible(hookPrompt(a))
    const log = [alerted({ command: a }), alerted({ command: b })].join("\n")
    for (const transcript of ["", waiting(a)]) {
      expect(refusalOf(NAME, shown, transcript, its, log)).toContain(
        "may be another waiting call's",
      )
      expect(promptKey(shown, transcript, NAME, log)).toBeNull()
    }
    const ended = [ran(b, "2026-12-24T16:26:43Z"), waiting(a)].join("\n")
    expect(refusalOf(NAME, shown, ended, its, log)).toBe("")
    expect(promptKey(shown, ended, NAME, log)).toBe(its)
    // an alert older than every line read may have ended before them; one line as old keeps it
    const newer = [said("2026-12-25T09:00:00Z"), waiting(a)].join("\n")
    expect(refusalOf(NAME, shown, newer, its, log)).toBe("")
    const older = [newer, said("2026-12-24T16:00:00Z")].join("\n")
    expect(refusalOf(NAME, shown, older, its, log)).toContain("may be another waiting call's")
    // so does one of any tool, and one with a field beside its command
    for (const other of [
      alerted({ command: a, extra: true }),
      alerted({ command: a, extra: true }, { tool: "Monitor" }),
      alerted({ command: b }, { tool: "Monitor" }),
      alerted({ command: b }, { tool: "" }),
    ])
      for (const [transcript, log] of [
        ["", `${alerted({ command: a })}\n${other}`],
        [waiting(a), other],
      ] as const)
        expect(refusalOf(NAME, shown, transcript, its, log)).toContain(
          "may be another waiting call's",
        )
    // another session's alert owns no prompt here
    const theirs = alerted({ command: b }, { name: "x7c2vb-worker" })
    expect(refusalOf(NAME, shown, waiting(a), its, theirs)).toBe("")
  })
})
