import { afterEach, describe, expect, test } from "bun:test"

import { site } from "../../../../../packages/config/src/site"
import { attachmentUrl } from "../../../../../web/next/src/lib/attachments"
import {
  cardDraftKey,
  cardKept,
  cardStart,
  DRAFTS_KEY,
  draftSaver,
  followNames,
  keptAttachments,
  keptLine,
  parseDrafts,
  posterEdit,
  putDraft,
  readDrafts,
  takeHanded,
  type Waiting,
  saveDraft,
} from "../../../../../web/next/src/lib/drafts"
import type { OutboxAttachment } from "../../../../../web/next/src/lib/outbox"

// Any session's name works as a key; the dispatcher's is the one the composer serves.
const TO = site.name.toLowerCase()
const PNG = "0b7e5f2a-1c3d-4e5f-8a9b-0c1d2e3f4a5b.png"
const PDF = "1b7e5f2a-1c3d-4e5f-8a9b-0c1d2e3f4a5b.pdf"

const ref = (id: string, kind: OutboxAttachment["kind"]): OutboxAttachment => ({
  id,
  kind,
  name: `${kind}.file`,
  previewUrl: kind === "image" ? attachmentUrl(id) : null,
  size: 10,
})

describe("keptLine", () => {
  const files = [ref(PNG, "image"), ref(PDF, "pdf")]

  test("says what a session with no box still keeps: words, files, both or neither", () => {
    expect(keptLine({ attachments: [], text: "half a thought" })).toBe("Your words are kept:")
    expect(keptLine({ attachments: files.slice(0, 1), text: "look" })).toBe(
      "Your words and your file are kept:",
    )
    expect(keptLine({ attachments: files, text: "look" })).toBe(
      "Your words and your 2 files are kept:",
    )
    expect(keptLine({ attachments: files.slice(0, 1), text: " " })).toBe("Your file is kept.")
    expect(keptLine({ attachments: files, text: "" })).toBe("Your 2 files are kept.")
    expect(keptLine(null)).toBe("")
  })
})

describe("parseDrafts", () => {
  test("reads each session's words and files back", () => {
    const stored = { [TO]: { attachments: [ref(PNG, "image")], text: "half a thought" } }
    expect(parseDrafts(JSON.stringify(stored))).toEqual(stored)
  })

  test("keeps a card edit's base, the poster's words it was typed over, and drops one that is not words (PG-3176)", () => {
    const card = { attachments: [], base: "hi", text: "hi, the ship moves to Friday" }
    expect(parseDrafts(JSON.stringify({ "inbox:id-1": card }))).toEqual({ "inbox:id-1": card })
    expect(parseDrafts(JSON.stringify({ "inbox:id-1": { ...card, base: 7 } }))).toEqual({
      "inbox:id-1": { attachments: [], text: "hi, the ship moves to Friday" },
    })
  })

  test("a missing, broken or foreign value reads as no drafts", () => {
    expect(parseDrafts(null)).toEqual({})
    expect(parseDrafts("{")).toEqual({})
    expect(parseDrafts("[1]")).toEqual({})
    expect(parseDrafts(JSON.stringify({ [TO]: "words" }))).toEqual({})
  })

  test("keeps only files the API would name, and rebuilds a preview from its id", () => {
    const stored = {
      [TO]: {
        attachments: [
          { ...ref(PNG, "image"), previewUrl: "https://elsewhere.example/x.png" },
          { ...ref(PDF, "pdf"), id: "../../etc/passwd" },
          { ...ref(PDF, "pdf"), kind: "exe" },
          ref(PDF, "pdf"),
        ],
        text: "",
      },
    }
    expect(parseDrafts(JSON.stringify(stored))[TO]?.attachments).toEqual([
      ref(PNG, "image"),
      ref(PDF, "pdf"),
    ])
  })

  test("a draft with only spaces and no files is dropped", () => {
    expect(parseDrafts(JSON.stringify({ [TO]: { attachments: [], text: "  \n" } }))).toEqual({})
  })
})

describe("putDraft", () => {
  test("replaces one session's draft and leaves the others", () => {
    const drafts = { a: { attachments: [], text: "one" }, b: { attachments: [], text: "two" } }
    expect(putDraft(drafts, "a", { attachments: [], text: "uno" })).toEqual({
      a: { attachments: [], text: "uno" },
      b: { attachments: [], text: "two" },
    })
  })

  test("an empty draft, as a send leaves, removes the session's", () => {
    const drafts = { a: { attachments: [], text: "one" } }
    expect(putDraft(drafts, "a", { attachments: [], text: "" })).toEqual({})
  })
})

describe("keptAttachments", () => {
  test("drops the files the API says are gone and keeps the rest in order", async () => {
    const refs = [ref(PNG, "image"), ref(PDF, "pdf")]
    expect(await keptAttachments(refs, async (id) => id === PNG)).toEqual([ref(PDF, "pdf")])
  })

  test("a file it cannot ask about stays, so the send says what is missing", async () => {
    const refs = [ref(PNG, "image")]
    expect(await keptAttachments(refs, () => Promise.reject(new Error("offline")))).toEqual(refs)
  })
})

// A stand-in for the browser's localStorage, shared as one origin's tabs share it; restored after each test, with the module's cache emptied.
const real = Object.getOwnPropertyDescriptor(globalThis, "localStorage")
let refuse = false
const useStorage = () => {
  const store = new Map<string, string>()
  refuse = false
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (key: string) => store.get(key) ?? null,
      removeItem: (key: string) => void store.delete(key),
      setItem: (key: string, value: string) => {
        if (refuse) throw new Error("QuotaExceededError")
        store.set(key, value)
      },
    } as Storage,
  })
  return store
}

afterEach(() => {
  refuse = false
  for (const to of Object.keys(readDrafts())) saveDraft(to, { attachments: [], text: "" })
  if (real) Object.defineProperty(globalThis, "localStorage", real)
  else delete (globalThis as { localStorage?: Storage }).localStorage
})

describe("saveDraft", () => {
  test("writes to localStorage, keeps the draft in the tab when storage refuses, and a send clears it", () => {
    const store = useStorage()

    saveDraft(TO, { attachments: [ref(PDF, "pdf")], text: "hello" })
    expect(parseDrafts(store.get(DRAFTS_KEY) ?? null)).toEqual({
      [TO]: { attachments: [ref(PDF, "pdf")], text: "hello" },
    })

    refuse = true
    saveDraft(TO, { attachments: [], text: "hello there" })
    expect(readDrafts()[TO]?.text).toBe("hello there")

    refuse = false
    saveDraft(TO, { attachments: [], text: "" })
    expect(readDrafts()).toEqual({})
    expect(store.has(DRAFTS_KEY)).toBe(false)
  })

  test("writes over what storage holds now, so another tab's draft for another session stays", () => {
    const store = useStorage()
    saveDraft(TO, { attachments: [], text: "mine" })
    store.set(
      DRAFTS_KEY,
      JSON.stringify({
        other: { attachments: [], text: "theirs" },
        [TO]: { attachments: [], text: "mine" },
      }),
    )
    saveDraft(TO, { attachments: [], text: "mine, longer" })
    expect(parseDrafts(store.get(DRAFTS_KEY) ?? null)).toEqual({
      other: { attachments: [], text: "theirs" },
      [TO]: { attachments: [], text: "mine, longer" },
    })
  })
})

describe("draftSaver", () => {
  test("an idle tab re-rendering its empty box never wipes the draft typed in another tab", () => {
    const store = useStorage()
    const idle = draftSaver(TO, undefined)
    const typing = draftSaver(TO, undefined)
    idle({ attachments: [], text: "" })
    typing({ attachments: [], text: "typed in the other tab" })
    idle({ attachments: [], text: "" })
    idle({ attachments: [], text: "" })
    expect(parseDrafts(store.get(DRAFTS_KEY) ?? null)[TO]?.text).toBe("typed in the other tab")
  })

  test("saves this composer's own edits, a send's empty box included", () => {
    const store = useStorage()
    const save = draftSaver(TO, { attachments: [], text: "restored" })
    save({ attachments: [], text: "restored" })
    expect(store.has(DRAFTS_KEY)).toBe(false)
    save({ attachments: [ref(PDF, "pdf")], text: "restored" })
    expect(parseDrafts(store.get(DRAFTS_KEY) ?? null)[TO]?.attachments).toEqual([ref(PDF, "pdf")])
    save({ attachments: [], text: "" })
    expect(store.has(DRAFTS_KEY)).toBe(false)
  })
})

describe("a draft follows its session to a new name (#4690)", () => {
  const live = (name: string, sessionId: string) => ({ name, sessionId })
  const typed = (agent: string, text: string, files = [ref(PDF, "pdf")]) => ({
    agent,
    attachments: files,
    text,
  })

  test("its words and files move, and an agent that takes the old name gets none of them", () => {
    const store = useStorage()
    followNames([live("a-old", "a1")])
    saveDraft("a-old", typed("a1", "half a thought"))
    followNames([live("a-new", "a1"), live("a-old", "a2")])
    expect(readDrafts()).toEqual({ "a-new": typed("a1", "half a thought") })
    expect(parseDrafts(store.get(DRAFTS_KEY) ?? null)).toEqual(readDrafts())
  })

  test("a page opened after the change finds it under the new name on its first board", () => {
    const store = useStorage()
    store.set(DRAFTS_KEY, JSON.stringify({ "b-old": typed("b1", "typed before") }))
    readDrafts()
    saveDraft("another", { attachments: [], text: "x" })
    followNames([live("b-old", "b2"), live("b-new", "b1")])
    expect(readDrafts()["b-new"]).toEqual(typed("b1", "typed before"))
    expect(readDrafts()["b-old"]).toBeUndefined()
  })

  test("two sessions that swap names swap their drafts", () => {
    useStorage()
    followNames([live("c-1", "c1"), live("c-2", "c2")])
    saveDraft("c-1", typed("c1", "for one"))
    saveDraft("c-2", typed("c2", "for two"))
    followNames([live("c-2", "c1"), live("c-1", "c2")])
    expect(readDrafts()).toEqual({ "c-1": typed("c2", "for two"), "c-2": typed("c1", "for one") })
  })

  test("a session started again under its name has a new id and keeps the draft, and so does one no board shows", () => {
    useStorage()
    saveDraft(TO, typed("d1", "to the first"))
    followNames([live(TO, "d2")])
    expect(readDrafts()).toEqual({ [TO]: typed("d1", "to the first") })
    draftSaver(TO, readDrafts()[TO])(typed("d2", "to the first"))
    expect(readDrafts()[TO]?.agent).toBe("d2")
    followNames([])
    expect(readDrafts()[TO]?.text).toBe("to the first")
  })

  test("a draft an older build kept has no id: it loads, stays, and follows once its box has opened", () => {
    const store = useStorage()
    store.set(DRAFTS_KEY, JSON.stringify({ "e-old": { attachments: [], text: "older build" } }))
    saveDraft("another", { attachments: [], text: "x" })
    saveDraft("another", { attachments: [], text: "" })
    followNames([live("e-old", "e1")])
    const kept = readDrafts()["e-old"]
    expect(kept).toEqual({ attachments: [], text: "older build" })
    draftSaver("e-old", kept)({ ...kept!, agent: "e1" })
    followNames([live("e-new", "e1")])
    expect(readDrafts()).toEqual({ "e-new": typed("e1", "older build", []) })
  })

  test("a name that held words gives them after the moved ones, and every file of both, past the cap too", () => {
    useStorage()
    const files = (n: number) =>
      Array.from({ length: n }, (_, i) => ({ ...ref(PDF, "pdf"), name: `${n}-${i}.pdf` }))
    followNames([live("f-old", "f1")])
    saveDraft("f-old", typed("f1", "words of the box", files(4)))
    saveDraft("f-new", typed("gone", "words it held", files(3)))
    followNames([live("f-new", "f1")])
    expect(readDrafts()).toEqual({
      "f-new": typed("f1", "words of the box\nwords it held", [...files(4), ...files(3)]),
    })
  })

  test("files alone move before the words the name held, with no empty line", () => {
    useStorage()
    saveDraft("j-new", typed("gone", "held", []))
    followNames([live("j-old", "j1")])
    saveDraft("j-old", typed("j1", ""))
    followNames([live("j-new", "j1")])
    expect(readDrafts()).toEqual({ "j-new": typed("j1", "held") })
  })

  test("the same move twice, and once more from a tab with an old view, gives the words once", async () => {
    const store = useStorage()
    const other: typeof import("../../../../../web/next/src/lib/drafts") = await import(
      `../../../../../web/next/src/lib/drafts?tab=${"2"}`
    )
    saveDraft("g-new", typed("gone", "held"))
    followNames([live("g-old", "g1")])
    saveDraft("g-old", typed("g1", "typed"))
    expect(other.readDrafts()["g-old"]?.text).toBe("typed")
    const board = [live("g-new", "g1")]
    followNames(board)
    followNames(board)
    expect(readDrafts()["g-new"]?.text).toBe("typed\nheld")
    saveDraft("g-new", { ...readDrafts()["g-new"]!, text: "typed on\nheld" })
    other.followNames(board)
    const now = parseDrafts(store.get(DRAFTS_KEY) ?? null)
    expect(Object.keys(now)).toEqual(["g-new"])
    expect(now["g-new"]?.text).toBe("typed on\nheld")
    expect(now["g-new"]?.attachments).toHaveLength(2)
  })

  test("typing or a send in a tab whose board is old goes to the draft another tab moved, and keeps what joined it there", async () => {
    const other: typeof import("../../../../../web/next/src/lib/drafts") = await import(
      `../../../../../web/next/src/lib/drafts?tab=${"3"}`
    )
    const old = [live("k-old", "k1")]
    const board = [live("k-new", "k1")]
    for (const held of ["", "held"]) {
      const store = useStorage()
      const now = () => parseDrafts(store.get(DRAFTS_KEY) ?? null)["k-new"]?.text ?? ""
      for (const words of ["hello w", ""]) {
        for (const to of Object.keys(readDrafts())) saveDraft(to, { attachments: [], text: "" })
        saveDraft("k-new", typed("gone", held, []))
        followNames(old)
        saveDraft("k-old", typed("k1", "hello", []))
        // stands for the storage event, which the sidebar's rows listen for
        other.saveDraft("another", { attachments: [], text: "x" })
        other.saveDraft("another", { attachments: [], text: "" })
        other.followNames(old)
        const save = other.draftSaver("k-old", typed("k1", "hello", []))
        followNames(board)
        save(typed("k1", words, []))
        const kept = [words, held].filter(Boolean).join("\n")
        expect(now()).toBe(kept)
        other.followNames(board)
        expect(now()).toBe(kept)
        expect(save.take("k-new").text).toBe(kept)
        expect(Object.keys(parseDrafts(store.get(DRAFTS_KEY) ?? null))).toEqual(
          kept ? ["k-new"] : [],
        )
        saveDraft("another", { attachments: [], text: "x" })
      }
    }
  })

  test("a key, a file or a send before the box has shown what the new name held keeps it, and the box then takes it once", () => {
    const more = ref(PNG, "image")
    const box = (text: string, files = [ref(PDF, "pdf")]) => {
      useStorage()
      for (const to of Object.keys(readDrafts())) saveDraft(to, { attachments: [], text: "" })
      followNames([live("l-old", "l1")])
      saveDraft("l-new", typed("gone", "held", [more]))
      const save = draftSaver("l-old", undefined)
      save(typed("l1", text, files))
      followNames([live("l-new", "l1")])
      return save
    }
    const kept = () => readDrafts()["l-new"]
    // no key at all: the box takes its draft as it is stored
    let save = box("mine")
    expect(save.take("l-new")).toEqual(typed("l1", "mine\nheld", [ref(PDF, "pdf"), more]))
    // a key, another key and a file more
    save = box("mine")
    save(typed("l1", "mine!"))
    save(typed("l1", "mine!!", []))
    expect(kept()).toEqual(typed("l1", "mine!!\nheld", [more]))
    expect(save.take("l-new")).toEqual(typed("l1", "mine!!\nheld", [more]))
    save(typed("l1", "mine!!", [more]))
    expect(kept()).toEqual(typed("l1", "mine!!", [more]))
    // a send
    save = box("mine")
    save(typed("l1", "", []))
    expect(kept()).toEqual(typed("l1", "held", [more]))
    expect(save.take("l-new")).toEqual(typed("l1", "held", [more]))
    // an empty box, which moved nothing, and a key in it
    save = box("", [])
    save(typed("l1", "x", []))
    expect(kept()).toEqual(typed("l1", "x\nheld", [more]))
    // a box of blanks holds no words
    save = box("  ")
    save(typed("l1", "  x"))
    expect(kept()?.text).toBe("  x\nheld")
  })

  test("an idle tab takes what another one made of the draft as it is, on the new name's board, and never writes over it", () => {
    // the other tab changed the words in the middle and took the file out, and once attached another
    for (const files of [[], [ref(PNG, "image")]]) {
      useStorage()
      followNames([live("m-old", "m1")])
      saveDraft("m-old", typed("m1", "hello"))
      const idle = draftSaver("m-old", readDrafts()["m-old"])
      const now = typed("m1", "please say hello to them", files)
      saveDraft("m-old", now)
      followNames([live("m-new", "m1")])
      idle(typed("m1", "hello"))
      expect(idle.take("m-new")).toEqual(now)
      // a draw with nothing new in this box writes nothing, and from then on the last tab to type wins, as ever
      saveDraft("m-new", typed("m1", "please say hello to them, again"))
      idle(now)
      expect(readDrafts()["m-new"]?.text).toBe("please say hello to them, again")
      idle(typed("m1", "hello world!"))
      expect(readDrafts()["m-new"]?.text).toBe("hello world!")
      saveDraft("m-new", { attachments: [], text: "" })
    }
  })

  test("an idle tab whose draft was sent in another one takes what the new name held, words and files", () => {
    useStorage()
    followNames([live("p-old", "p1")])
    saveDraft("p-old", typed("p1", "hello"))
    const idle = draftSaver("p-old", readDrafts()["p-old"])
    const held = typed("gone", "held", [ref(PNG, "image")])
    saveDraft("p-new", held)
    saveDraft("p-old", typed("p1", "", []))
    followNames([live("p-new", "p1")])
    idle(typed("p1", "hello"))
    expect(readDrafts()).toEqual({ "p-new": held })
    expect(idle.take("p-new")).toEqual(held)
  })

  test("no draft moves to the primary dispatcher's name, whose open box would write over it, shared or not", () => {
    useStorage()
    const box = { attachments: [], text: "to the dispatcher" }
    followNames([live("q-old", "q1"), live(TO, "q2")], TO)
    saveDraft("q-old", typed("q1", "to a worker"))
    saveDraft(TO, box)
    for (const board of [[live(TO, "q1")], [live(TO, "q2"), live(TO, "q1")]]) {
      followNames(board, TO)
      expect(readDrafts()).toEqual({ "q-old": typed("q1", "to a worker"), [TO]: box })
    }
    followNames([live(TO, "q2"), live("q-new", "q1")], TO)
    expect(readDrafts()).toEqual({ "q-new": typed("q1", "to a worker"), [TO]: box })
  })

  test("a tab back online moves no draft of an ended agent to the name it knew, which another agent has now", async () => {
    const store = useStorage()
    const other: typeof import("../../../../../web/next/src/lib/drafts") = await import(
      `../../../../../web/next/src/lib/drafts?tab=${"4"}`
    )
    followNames([live("r-old", "r1")])
    saveDraft("r-old", typed("r1", "for one"))
    other.followNames([live("r-old", "r1")])
    followNames([live("r-new", "r1"), live("r-old", "r2")])
    saveDraft("r-old", typed("r2", "for two"))
    const both = { "r-new": typed("r1", "for one"), "r-old": typed("r2", "for two") }
    expect(readDrafts()).toEqual(both)
    // stands for the storage event
    other.saveDraft("another", { attachments: [], text: "x" })
    other.saveDraft("another", { attachments: [], text: "" })
    other.followNames([live("r-old", "r2")])
    expect(parseDrafts(store.get(DRAFTS_KEY) ?? null)).toEqual(both)
  })

  test("a box that opens empty writes nothing, so a tab with an old copy of the store deletes no draft", async () => {
    const store = useStorage()
    const other: typeof import("../../../../../web/next/src/lib/drafts") = await import(
      `../../../../../web/next/src/lib/drafts?tab=${"5"}`
    )
    other.readDrafts()
    const drafts = {
      "s-1": typed("s1", "typed in the other tab"),
      "s-2": typed("s2", "to another"),
    }
    for (const [to, draft] of Object.entries(drafts)) saveDraft(to, draft)
    other.draftSaver("s-1", undefined)(typed("s1", "", []))
    expect(parseDrafts(store.get(DRAFTS_KEY) ?? null)).toEqual(drafts)
  })

  test("words another tab changed in the middle are not cut in: the last tab to type wins", () => {
    useStorage()
    followNames([live("o-old", "o1")])
    saveDraft("o-old", typed("o1", "hello"))
    const idle = draftSaver("o-old", readDrafts()["o-old"])
    followNames([live("o-new", "o1")])
    saveDraft("o-new", typed("o1", "a longer text"))
    idle(typed("o1", "hello w"))
    expect(readDrafts()).toEqual({ "o-new": typed("o1", "hello w") })
  })

  test("the primary dispatcher's draft has no id, so it stays under its name whichever session has that", () => {
    useStorage()
    followNames([live(TO, "n1")])
    const save = draftSaver(TO, undefined)
    save({ attachments: [], text: "to the dispatcher" })
    followNames([live("n-new", "n1"), live(TO, "n2")])
    save({ attachments: [], text: "to the dispatcher, more" })
    followNames([live("n-new", "n1"), live("n-other", "n2")])
    expect(readDrafts()).toEqual({ [TO]: { attachments: [], text: "to the dispatcher, more" } })
  })

  test("nothing moves to a name two live sessions share, until one of them has it alone", () => {
    useStorage()
    followNames([live("h-old", "h1"), live("h-new", "h2")])
    saveDraft("h-old", typed("h1", "typed"))
    followNames([live("h-new", "h1"), live("h-new", "h2")])
    expect(Object.keys(readDrafts())).toEqual(["h-old"])
    followNames([live("h-new", "h1")])
    expect(Object.keys(readDrafts())).toEqual(["h-new"])
  })

  test("a box still on the old name saves under the new one, and a send there leaves no sent words behind", () => {
    useStorage()
    followNames([live("i-old", "i1")])
    const save = draftSaver("i-old", undefined)
    save(typed("i1", "half"))
    followNames([live("i-new", "i1")])
    // a board cut short misses the session, whose name stays known
    followNames([])
    save(typed("i1", "half a thought"))
    expect(readDrafts()).toEqual({ "i-new": typed("i1", "half a thought") })
    save(typed("i1", "", []))
    expect(readDrafts()).toEqual({})
    save(typed("i1", "one more"))
    expect(readDrafts()).toEqual({ "i-new": typed("i1", "one more") })
    save(typed("i1", "", []))
    followNames([live("i-new", "i1")])
    expect(readDrafts()).toEqual({})
  })
})

describe("takeHanded", () => {
  const handed = { attachments: [], text: "update available: 3 new changes", to: "dispatcher" }

  // React runs a new composer's effects twice in development, the second before clearDraft lands: Update now clicked on another page put its line in twice.
  test("takes one hand-off once, however often the composer's effect runs on it", () => {
    let box = "a saved draft"
    let taken: typeof handed | null = null
    for (let run = 0; run < 2; run++) {
      const text = takeHanded(box, handed, "dispatcher", taken)
      if (text === null) continue
      box = text
      taken = handed
    }
    expect(box).toBe("a saved draft\nupdate available: 3 new changes")
  })

  test("puts the words after what is typed, or alone in an empty box, and takes none for another session", () => {
    expect(takeHanded("  ", handed, "dispatcher", null)).toBe(handed.text)
    expect(takeHanded("typed", { ...handed, text: "" }, "dispatcher", null)).toBe("typed")
    expect(takeHanded("typed", handed, "builder", null)).toBeNull()
    expect(takeHanded("typed", null, "dispatcher", null)).toBeNull()
  })

  // A card's Reply (#1045) hands its ref alone to Playground's composer, which no other session's box or a thread's takes.
  test("a card's Reply puts re #iN: before the words, swapping another item's ref, in the named session's box alone", () => {
    const reply = { attachments: [], ref: 41, text: "", to: "dispatcher" }
    expect(takeHanded("", reply, "dispatcher", null)).toBe("re #i41: ")
    expect(takeHanded("hold it", reply, "dispatcher", null)).toBe("re #i41: hold it")
    expect(takeHanded("re #i40: hold it", reply, "dispatcher", null)).toBe("re #i41: hold it")
    expect(takeHanded("hold it", reply, "builder", null)).toBeNull()
    expect(takeHanded("re #i41: ", reply, "dispatcher", reply)).toBeNull()
  })
})

// A poster's edit always takes the box, and the owner's words typed over the earlier text wait to be restored (PG-3176).
describe("posterEdit", () => {
  test("the poster's new words take the box, and the owner's own wait to be restored", () => {
    expect(posterEdit("hi, the ship moves to Friday", "hi", "hi there")).toEqual({
      draft: "hi there",
      waiting: { base: "hi", text: "hi, the ship moves to Friday" },
    })
  })

  test("nothing waits when the owner had not changed the box, or had typed the poster's new words", () => {
    expect(posterEdit("hi", "hi", "hi there")).toEqual({ draft: "hi there", waiting: null })
    expect(posterEdit("hi there", "hi", "hi there")).toEqual({ draft: "hi there", waiting: null })
  })
})

// InboxCard's own steps with made-up words: its mount reads the kept copy and starts through cardStart, the card's own call, its effect saves cardKept through one draftSaver, and a live edit runs posterEdit (PG-3176, PG-3230).
describe("a draft card's kept words across a remount", () => {
  const KEY = cardDraftKey("id-made-up")
  const mount = (posted: string) => {
    const kept = readDrafts()[KEY]
    const start = cardStart(kept, posted)
    const save = draftSaver(KEY, kept)
    const effect = (draft: string, at: string, waiting: Waiting | null) =>
      save(cardKept(draft, at, waiting))
    effect(start.draft, posted, start.waiting)
    return { effect, start }
  }

  test("words a live poster edit replaced come back as Restore my edit after a remount, until the next edit", () => {
    useStorage()
    const card = mount("hi")
    card.effect("hi, the ship moves to Friday", "hi", null)
    const live = posterEdit("hi, the ship moves to Friday", "hi", "hi there")
    card.effect(live.draft, "hi there", live.waiting)
    const reloaded = mount("hi there")
    expect(reloaded.start).toEqual({
      draft: "hi there",
      waiting: { base: "hi", text: "hi, the ship moves to Friday" },
    })
    const next = posterEdit(reloaded.start.draft, "hi there", "hi all")
    reloaded.effect(next.draft, "hi all", next.waiting)
    expect(readDrafts()[KEY]).toBeUndefined()
    expect(mount("hi all").start).toEqual({ draft: "hi all", waiting: null })
  })

  test("Restore my edit keeps the restored words over the poster's newer text", () => {
    useStorage()
    saveDraft(KEY, { attachments: [], base: "hi", text: "hi, the ship moves to Friday" })
    const card = mount("hi there")
    card.effect("hi, the ship moves to Friday", "hi there", null)
    expect(mount("hi there").start).toEqual({
      draft: "hi, the ship moves to Friday",
      waiting: null,
    })
  })

  test("a kept copy saved before base existed takes base once the card mounts", () => {
    useStorage()
    saveDraft(KEY, { attachments: [], text: "old words" })
    mount("hi")
    expect(readDrafts()[KEY]).toEqual({ attachments: [], base: "hi", text: "old words" })
  })
})
