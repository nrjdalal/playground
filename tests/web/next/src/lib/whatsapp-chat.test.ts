import { describe, expect, test } from "bun:test"

import {
  type Bubble,
  bubblesOf,
  dayLabel,
  previewOf,
  runsOf,
  sizeLabel,
} from "../../../../../web/next/src/lib/whatsapp-chat"

type ChatLine = Parameters<typeof bubblesOf>[0][number]

let tick = 0
const at = () => new Date(Date.UTC(2026, 0, 1, 10, 0, tick++)).toISOString()

const text = (id: string, words: string, from: ChatLine["from"] = "playground"): ChatLine => ({
  at: at(),
  from,
  id,
  kind: "text",
  text: words,
})

const poll = (id: string): ChatLine => ({
  at: at(),
  from: "playground",
  id,
  kind: "poll",
  name: "#i901 ship it?",
  selectableCount: 1,
  values: ["yes", "no"],
})

const update = (line: Record<string, unknown>): ChatLine =>
  ({ at: at(), from: "playground", id: `u${tick}`, ...line }) as ChatLine

const only = (lines: ChatLine[]): Bubble => {
  const { bubbles } = bubblesOf(lines)
  expect(bubbles).toHaveLength(1)
  return bubbles[0]!
}

describe("bubblesOf", () => {
  test("each message is one bubble, oldest first, whatever order the lines came in", () => {
    const first = text("a", "first")
    const second = text("b", "second", "owner")
    const { bubbles } = bubblesOf([second, first])
    expect(bubbles.map((bubble) => [bubble.id, bubble.from])).toEqual([
      ["a", "playground"],
      ["b", "owner"],
    ])
    expect(bubbles[0]!.body).toEqual({ kind: "text", text: "first" })
  })

  test("an edit by the sender replaces the words and marks it edited; anyone else's is left out", () => {
    const bubble = only([
      text("a", "old"),
      update({ from: "owner", kind: "edit", of: "a", text: "not theirs" }),
      update({ kind: "edit", of: "a", text: "new" }),
    ])
    expect(bubble.body).toEqual({ kind: "text", text: "new" })
    expect(bubble.edited).toBe(true)
  })

  test("a delete by the sender leaves the bubble as deleted, with no reactions", () => {
    const bubble = only([
      text("a", "gone"),
      update({ from: "owner", kind: "react", of: "a", text: "👍" }),
      update({ kind: "delete", of: "a" }),
    ])
    expect(bubble.body).toEqual({ kind: "deleted" })
    expect(bubble.reactions).toEqual([])
  })

  test("each sender keeps one reaction, their latest, and an empty one takes theirs off", () => {
    const lines = [
      text("a", "hi", "owner"),
      update({ from: "owner", kind: "react", of: "a", text: "👍" }),
      update({ kind: "react", of: "a", text: "✅" }),
      update({ from: "owner", kind: "react", of: "a", text: "🎉" }),
    ]
    expect(only(lines).reactions).toEqual(["🎉", "✅"])
    expect(only([...lines, update({ kind: "react", of: "a", text: "" })]).reactions).toEqual(["🎉"])
  })

  test("a poll counts each voter's latest pick, marks the owner's, and leaves out a value it does not offer", () => {
    const bubble = only([
      poll("p"),
      update({ from: "owner", kind: "vote", of: "p", values: ["no"] }),
      update({ from: "owner", kind: "vote", of: "p", values: ["yes", "maybe"] }),
      update({ kind: "vote", of: "p", values: ["yes"] }),
    ])
    expect(bubble.body).toEqual({
      kind: "poll",
      name: "#i901 ship it?",
      options: [
        { mine: true, value: "yes", votes: 2 },
        { mine: false, value: "no", votes: 0 },
      ],
      selectableCount: 1,
    })
  })

  test("Playground's bubble takes the owner's best receipt, and a bubble with none reads none", () => {
    const sent = text("a", "a card")
    const receipt = (status: string) => update({ from: "owner", kind: "receipt", of: "a", status })
    expect(only([sent]).receipt).toBeNull()
    expect(only([sent, receipt("delivered")]).receipt).toBe("delivered")
    expect(only([sent, receipt("read"), receipt("delivered")]).receipt).toBe("read")
    expect(only([sent, update({ kind: "receipt", of: "a", status: "read" })]).receipt).toBeNull()
    const mine = text("b", "mine", "owner")
    expect(only([mine]).receipt).toBeNull()
    expect(
      only([mine, update({ from: "owner", kind: "receipt", of: "b", status: "read" })]).receipt,
    ).toBeNull()
  })

  test("the pinned bubble is the latest pin still on", () => {
    const lines = [text("a", "one"), text("b", "two")]
    const pin = (of: string, on: boolean) => update({ kind: "pin", of, on })
    expect(bubblesOf(lines).pinned).toBeNull()
    expect(bubblesOf([...lines, pin("a", true)]).pinned?.id).toBe("a")
    expect(bubblesOf([...lines, pin("a", true), pin("b", true)]).pinned?.id).toBe("b")
    expect(bubblesOf([...lines, pin("a", true), pin("b", true), pin("b", false)]).pinned?.id).toBe(
      "a",
    )
    const pinned = [...lines, pin("a", true), pin("b", true)]
    expect(bubblesOf([...pinned, update({ kind: "delete", of: "b" })]).pinned?.id).toBe("a")
  })

  test("a pin stamped after its message was deleted leaves the pin bar empty", () => {
    const lines = [text("a", "one"), update({ kind: "delete", of: "a" })]
    expect(bubblesOf([...lines, update({ kind: "pin", of: "a", on: true })]).pinned).toBeNull()
  })

  test("an update stamped before its message still folds in, whatever the clock says", () => {
    const sent = text("a", "a card")
    const early = update({
      at: "2025-12-31T00:00:00.000Z",
      from: "owner",
      kind: "receipt",
      of: "a",
      status: "read",
    })
    expect(only([sent, early]).receipt).toBe("read")
  })

  test("an edit to a file's caption replaces the caption", () => {
    const file = {
      at: at(),
      caption: "before",
      file: { kind: "image", name: "shot.png", size: 2048 },
      from: "playground",
      id: "f",
      kind: "file",
    } as ChatLine
    const bubble = only([file, update({ kind: "edit", of: "f", text: "after" })])
    expect(bubble.body).toMatchObject({ caption: "after", kind: "file" })
    expect(bubble.edited).toBe(true)
  })

  test("a quote names who sent the message it quotes, when the chat still holds it", () => {
    const { bubbles } = bubblesOf([
      text("a", "status"),
      { ...text("b", "push it", "owner"), quote: { id: "a", text: "status" } } as ChatLine,
      { ...text("c", "and this", "owner"), quote: { id: "gone", text: "old" } } as ChatLine,
    ])
    expect(bubbles[1]!.body).toEqual({
      kind: "text",
      quote: { from: "playground", id: "a", text: "status" },
      text: "push it",
    })
    expect(bubbles[2]!.body).toEqual({
      kind: "text",
      quote: { id: "gone", text: "old" },
      text: "and this",
    })
  })

  test("an update for a message the chat does not hold is left out", () => {
    const { bubbles, pinned } = bubblesOf([
      update({ kind: "edit", of: "x", text: "?" }),
      update({ kind: "pin", of: "x", on: true }),
    ])
    expect(bubbles).toEqual([])
    expect(pinned).toBeNull()
  })

  test("a file and a location keep their own fields", () => {
    const file = {
      at: at(),
      caption: "before and after",
      file: { kind: "image", name: "shot.png", size: 2048 },
      from: "playground",
      id: "f",
      kind: "file",
    } as const
    expect(only([file]).body).toEqual({
      caption: "before and after",
      file: { kind: "image", name: "shot.png", size: 2048 },
      kind: "file",
    })
  })
})

describe("runsOf", () => {
  test("WhatsApp's markers style the words between them", () => {
    expect(runsOf("*bold* and _it_ and ~gone~")).toEqual([
      { children: ["bold"], style: "bold" },
      " and ",
      { children: ["it"], style: "italic" },
      " and ",
      { children: ["gone"], style: "strike" },
    ])
  })

  test("markers nest", () => {
    expect(runsOf("*_both_*")).toEqual([
      { children: [{ children: ["both"], style: "italic" }], style: "bold" },
    ])
  })

  test("code keeps its markers as typed", () => {
    expect(runsOf("run `a*b*c` now")).toEqual([
      "run ",
      { children: ["a*b*c"], style: "code" },
      " now",
    ])
    expect(runsOf("```x *y*```")).toEqual([{ children: ["x *y*"], style: "mono" }])
  })

  test("a marker inside a word, before a space or across a line stays plain", () => {
    expect(runsOf("a*b*c")).toEqual(["a*b*c"])
    expect(runsOf("2 * 3 * 4")).toEqual(["2 * 3 * 4"])
    expect(runsOf("*one\ntwo*")).toEqual(["*one\ntwo*"])
    expect(runsOf("*open")).toEqual(["*open"])
  })

  test("a marker after punctuation still opens, and before it still closes", () => {
    expect(runsOf("(*yes*).")).toEqual(["(", { children: ["yes"], style: "bold" }, ")."])
  })

  test("a marker beside an emoji opens and closes as beside any symbol", () => {
    const yes: ReturnType<typeof runsOf>[number] = { children: ["yes"], style: "bold" }
    expect(runsOf("✅*yes*✅")).toEqual(["✅", yes, "✅"])
    expect(runsOf("😀*yes*😀")).toEqual(["😀", yes, "😀"])
    expect(runsOf("❤️*yes*")).toEqual(["❤️", yes])
  })
})

describe("previewOf", () => {
  test("a message's first line as plain words, its markers dropped", () => {
    expect(previewOf(only([text("a", "*ship* the _fix_?\nmore below")]))).toBe("ship the fix?")
  })

  test("a poll by its question, a file by its caption or name, a location by its name", () => {
    expect(previewOf(only([poll("p")]))).toBe("#i901 ship it?")
    const file = (caption?: string) =>
      ({
        at: at(),
        caption,
        file: { kind: "pdf", name: "plan.pdf", size: 1 },
        from: "playground",
        id: "f",
        kind: "file",
      }) as ChatLine
    expect(previewOf(only([file()]))).toBe("plan.pdf")
    expect(previewOf(only([file("the plan")]))).toBe("the plan")
    const place = { at: at(), from: "owner", id: "l", kind: "location", latitude: 1, longitude: 2 }
    expect(previewOf(only([place as ChatLine]))).toBe("Location")
  })

  test("a deleted message reads as deleted", () => {
    expect(previewOf(only([text("a", "x"), update({ kind: "delete", of: "a" })]))).toBe(
      "This message was deleted",
    )
  })
})

describe("dayLabel", () => {
  const now = new Date(2026, 0, 3, 12)
  test("names today and yesterday, and any other day by its date", () => {
    expect(dayLabel(new Date(2026, 0, 3, 1).toISOString(), now, "en-US")).toBe("Today")
    expect(dayLabel(new Date(2026, 0, 2, 23).toISOString(), now, "en-US")).toBe("Yesterday")
    expect(dayLabel(new Date(2026, 0, 1, 9).toISOString(), now, "en-US")).toBe("January 1")
    expect(dayLabel(new Date(2025, 11, 30, 9).toISOString(), now, "en-US")).toBe(
      "December 30, 2025",
    )
  })
})

describe("sizeLabel", () => {
  test("bytes, then kB, then MB with one decimal", () => {
    expect(sizeLabel(512)).toBe("512 B")
    expect(sizeLabel(184_320)).toBe("180 kB")
    expect(sizeLabel(2_621_440)).toBe("2.5 MB")
  })
})
