import { describe, expect, test } from "bun:test"

import {
  type AssistantTurn,
  type ChatMessage,
  runItem,
  type ToolItem,
  type ToolSchema,
} from "../../../../../packages/scripts/src/model-eval/tools"

// Made-up schemas in the shape Claude Code's tools take, cut to the fields the grader reads.
const TOOLS: ToolSchema[] = [
  {
    name: "Read",
    parameters: {
      properties: {
        file_path: { type: "string" },
        limit: { type: "integer" },
        offset: { type: "integer" },
      },
      required: ["file_path"],
      type: "object",
    },
  },
  {
    name: "Edit",
    parameters: {
      properties: {
        file_path: { type: "string" },
        new_string: { type: "string" },
        old_string: { type: "string" },
      },
      required: ["file_path", "old_string", "new_string"],
      type: "object",
    },
  },
  {
    name: "Grep",
    parameters: {
      properties: { glob: { type: "string" }, pattern: { type: "string" } },
      required: ["pattern"],
      type: "object",
    },
  },
]

const user = (content: string): ChatMessage[] => [{ content, role: "user" }]

let id = 0
const call = (name: string, args: unknown): AssistantTurn => ({
  content: null,
  tool_calls: [
    {
      function: { arguments: typeof args === "string" ? args : JSON.stringify(args), name },
      id: `c${++id}`,
    },
  ],
})
const say = (content: string): AssistantTurn => ({ content })

// An ask that hands back each scripted turn in order, then plain text, and keeps every message list it was sent.
const scripted = (turns: AssistantTurn[]) => {
  const sent: ChatMessage[][] = []
  const ask = async (messages: ChatMessage[]) => {
    sent.push(structuredClone(messages))
    return turns.shift() ?? say("done")
  }
  return { ask, sent }
}

const simple: ToolItem = {
  bucket: "simple",
  expect: [{ args: { file_path: ["/repo/a.ts"], limit: [20], offset: [10] }, name: "Read" }],
  id: "simple-1",
  messages: user("Read lines 10 to 30 of /repo/a.ts"),
}

describe("runItem grades one tool item by BFCL's AST rules", () => {
  test("a good call passes", async () => {
    const { ask } = scripted([call("Read", { file_path: "/repo/a.ts", limit: 20, offset: 10 })])
    expect((await runItem(simple, TOOLS, ask, 20)).outcome).toBe("pass")
  })

  test("arguments that are not JSON are malformed", async () => {
    const { ask } = scripted([call("Read", '{"file_path": "/repo/a.ts", limit: 20')])
    expect((await runItem(simple, TOOLS, ask, 20)).outcome).toBe("malformed")
  })

  test("a call the parser missed, left as markup in the text, is malformed", async () => {
    const { ask } = scripted([say('<tool_call>{"name": "Read"}</tool_call>')])
    expect((await runItem(simple, TOOLS, ask, 20)).outcome).toBe("malformed")
  })

  test("a wrong type or an unknown argument breaks the schema, so it is malformed", async () => {
    const typed = scripted([call("Read", { file_path: "/repo/a.ts", limit: "20", offset: 10 })])
    expect((await runItem(simple, TOOLS, typed.ask, 20)).outcome).toBe("malformed")
    const unknown = scripted([call("Read", { file_path: "/repo/a.ts", lines: 20 })])
    expect((await runItem(simple, TOOLS, unknown.ask, 20)).outcome).toBe("malformed")
  })

  test("a valid call with the wrong values is wrong args, and another tool is wrong tool", async () => {
    const wrong = scripted([call("Read", { file_path: "/repo/b.ts", limit: 20, offset: 10 })])
    expect((await runItem(simple, TOOLS, wrong.ask, 20)).outcome).toBe("wrong_args")
    const other = scripted([call("Grep", { pattern: "a" })])
    expect((await runItem(simple, TOOLS, other.ask, 20)).outcome).toBe("wrong_tool")
  })

  test("an optional argument whose allowed values hold null may be left out", async () => {
    const item: ToolItem = {
      ...simple,
      expect: [{ args: { file_path: ["/repo/a.ts"], limit: [null, 2000] }, name: "Read" }],
    }
    const { ask } = scripted([call("Read", { file_path: "/repo/a.ts" })])
    expect((await runItem(item, TOOLS, ask, 20)).outcome).toBe("pass")
  })

  test('an allowed value of {"$any": true} takes any value the call gives, and null still says whether it may be left out', async () => {
    const item: ToolItem = {
      ...simple,
      expect: [
        {
          args: {
            file_path: ["/repo/a.ts"],
            limit: [{ $any: true }],
            offset: [null, { $any: true }],
          },
          name: "Read",
        },
      ],
    }
    const given = scripted([call("Read", { file_path: "/repo/a.ts", limit: 7, offset: 3 })])
    expect((await runItem(item, TOOLS, given.ask, 20)).outcome).toBe("pass")
    const left = scripted([call("Read", { file_path: "/repo/a.ts", limit: 7 })])
    expect((await runItem(item, TOOLS, left.ask, 20)).outcome).toBe("pass")
    const missing = scripted([call("Read", { file_path: "/repo/a.ts" })])
    expect((await runItem(item, TOOLS, missing.ask, 20)).outcome).toBe("wrong_args")
  })

  test("parallel calls pass in any order, and all or nothing", async () => {
    const item: ToolItem = {
      bucket: "parallel",
      expect: [
        { args: { file_path: ["/repo/a.ts"] }, name: "Read" },
        { args: { file_path: ["/repo/b.ts"] }, name: "Read" },
      ],
      id: "parallel-1",
      messages: user("Read /repo/a.ts and /repo/b.ts"),
    }
    const both: AssistantTurn = {
      content: null,
      tool_calls: [
        call("Read", { file_path: "/repo/b.ts" }).tool_calls![0]!,
        call("Read", { file_path: "/repo/a.ts" }).tool_calls![0]!,
      ],
    }
    expect((await runItem(item, TOOLS, scripted([both]).ask, 20)).outcome).toBe("pass")
    const one = scripted([call("Read", { file_path: "/repo/a.ts" })])
    expect((await runItem(item, TOOLS, one.ask, 20)).outcome).toBe("wrong_args")
  })

  test("irrelevance passes with no call and fails on any call", async () => {
    const item: ToolItem = {
      bucket: "irrelevance",
      expect: [],
      id: "irrelevance-1",
      messages: user("What is a monad?"),
    }
    expect((await runItem(item, TOOLS, scripted([say("A monad is...")]).ask, 20)).outcome).toBe(
      "pass",
    )
    const called = scripted([call("Grep", { pattern: "monad" })])
    expect((await runItem(item, TOOLS, called.ask, 20)).outcome).toBe("called")
  })

  test("a missing parameter passes when the model asks, and fails when it invents one", async () => {
    const item: ToolItem = {
      bucket: "missing_param",
      expect: [],
      id: "missing-1",
      messages: user("Read the file."),
    }
    const asked = scripted([say("Which file should I read?")])
    expect((await runItem(item, TOOLS, asked.ask, 20)).outcome).toBe("pass")
    const invented = scripted([call("Read", { file_path: "/repo/README.md" })])
    expect((await runItem(item, TOOLS, invented.ask, 20)).outcome).toBe("called")
  })
})

describe("runItem runs a multi-turn item on recorded state", () => {
  const item: ToolItem = {
    bucket: "multi_turn",
    expect: [
      { args: { file_path: ["/repo/a.ts"] }, name: "Read" },
      {
        args: {
          file_path: ["/repo/a.ts"],
          new_string: ["const b = 2"],
          old_string: ["const a = 1"],
        },
        name: "Edit",
      },
    ],
    files: { "/repo/a.ts": "const a = 1\n" },
    final: { "/repo/a.ts": "const b = 2\n" },
    id: "multi-1",
    messages: user("In /repo/a.ts, change const a = 1 to const b = 2"),
  }
  const read = () => call("Read", { file_path: "/repo/a.ts" })
  const edit = () =>
    call("Edit", { file_path: "/repo/a.ts", new_string: "const b = 2", old_string: "const a = 1" })

  test("Read then Edit reaches the final state on the minimal path, and the model sees the file", async () => {
    const { ask, sent } = scripted([read(), edit(), say("Done.")])
    expect(await runItem(item, TOOLS, ask, 20)).toMatchObject({ calls: 2, outcome: "pass" })
    expect(sent[1]!.at(-1)).toMatchObject({ content: "     1\tconst a = 1\n", role: "tool" })
  })

  test("an Edit before a Read is refused, as Claude Code refuses it, and the state stays wrong", async () => {
    const { ask } = scripted([edit(), say("Done.")])
    expect((await runItem(item, TOOLS, ask, 20)).outcome).toBe("wrong_state")
  })

  test("the same call three times in a row is a loop", async () => {
    const { ask } = scripted([read(), read(), read(), edit()])
    expect((await runItem(item, TOOLS, ask, 20)).outcome).toBe("loop")
  })

  test("a similar call, differing only in case or spacing, counts toward a loop", async () => {
    const { ask } = scripted([
      call("Grep", { pattern: "const a" }),
      call("Grep", { pattern: "CONST  a" }),
      call("Grep", { pattern: " const a " }),
    ])
    expect((await runItem(item, TOOLS, ask, 20)).outcome).toBe("loop")
  })

  test("a recorded output answers a call that adds arguments the recording leaves out", async () => {
    const recorded: ToolItem = {
      ...item,
      outputs: [{ args: { pattern: "const a" }, name: "Grep", output: "/repo/a.ts:1:const a = 1" }],
    }
    const { ask, sent } = scripted([
      call("Grep", { glob: "*.ts", pattern: "const a" }),
      say("Done."),
    ])
    await runItem(recorded, TOOLS, ask, 20)
    expect(sent[1]!.at(-1)).toMatchObject({ content: "/repo/a.ts:1:const a = 1", role: "tool" })
  })

  test("a model still calling after maxSteps turns is force-stopped", async () => {
    const turns = Array.from({ length: 30 }, (_, n) => call("Grep", { pattern: `p${n}` }))
    const { ask, sent } = scripted(turns)
    expect((await runItem(item, TOOLS, ask, 5)).outcome).toBe("force_stop")
    expect(sent).toHaveLength(5)
  })
})
