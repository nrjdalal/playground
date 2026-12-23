import { describe, expect, test } from "bun:test"

import {
  approvedWords,
  stillApproved,
} from "../../../../../../api/hono/src/lib/dashboard/approved-words"

const file = (id: string, byte: string) => ({
  id,
  kind: "image",
  name: "after.png",
  sha256: byte.repeat(64),
})
const card = (...attachments: object[]) => ({
  preview: { attachments, text: "one", type: "ask" },
  title: "Merge #12?",
})
const one = card(file("a.png", "a"), file("b.png", "b"))

describe("approvedWords tells a card's files apart by their bytes (#4512)", () => {
  test("the same files copied again under new ids read the same", () => {
    const copied = card(file("c.png", "a"), file("d.png", "b"))
    expect(approvedWords(copied)).toBe(approvedWords(one))
    expect(stillApproved(copied, approvedWords(one))).toBe(true)
  })

  test("changed bytes, or the files in another order, read differently", () => {
    const words = approvedWords(one)
    expect(stillApproved(card(file("a.png", "a"), file("b.png", "c")), words)).toBe(false)
    expect(stillApproved(card(file("b.png", "b"), file("a.png", "a")), words)).toBe(false)
  })

  // the fingerprint an earlier version gave this card, when it told files apart by their ids
  test("a yes kept by ids still counts while the card holds those ids", () => {
    const old = "ddfd23cb3af561b19b48e1a9ee3999d129712832b09a3ca7eec73ffc4ab14aec"
    expect(stillApproved(card(file("a.png", "a")), old)).toBe(true)
    expect(stillApproved(card(file("a.png", "b")), old)).toBe(false)
    expect(stillApproved(card(file("z.png", "a")), old)).toBe(false)
  })

  test("a file kept before it carried its bytes' hash is told apart by its id", () => {
    const bare = (id: string) => card({ id, kind: "image", name: "after.png" })
    expect(approvedWords(bare("a.png"))).not.toBe(approvedWords(bare("b.png")))
  })
})
