import { describe, expect, test } from "bun:test"
import { join } from "node:path"

import {
  COMPOSER_ID,
  composerId,
  sendsOnEnter,
} from "../../../../../../web/next/src/components/dashboard/composer"

// React resolves from the web app's own packages, which this directory cannot see; the calls the test makes are typed here rather than through a path into node_modules.
type Node = unknown
type CreateElement = (type: unknown, props?: unknown, ...children: Node[]) => Node
const web = join(import.meta.dir, "../../../../../../web/next")
const { createElement } = (await import(Bun.resolveSync("react", web))) as {
  createElement: CreateElement
}
const { renderToStaticMarkup } = (await import(Bun.resolveSync("react-dom/server", web))) as {
  renderToStaticMarkup: (node: Node) => string
}

type Form = {
  getFieldValue: (name: "text") => string
  mount: () => void
  reset: (values?: { text: string }, opts?: { keepDefaultValues?: boolean }) => void
  update: (options: { defaultValues: { text: string } }) => void
}
const { FormApi } = (await import(Bun.resolveSync("@tanstack/react-form", web))) as {
  FormApi: new (options: { defaultValues: { text: string } }) => Form
}

const enter = (keys: Partial<Parameters<typeof sendsOnEnter>[0]> = {}) => ({
  ctrlKey: false,
  isComposing: false,
  key: "Enter",
  keyCode: 13,
  metaKey: false,
  shiftKey: false,
  ...keys,
})

describe("sendsOnEnter", () => {
  test("Enter sends and Shift+Enter adds a line", () => {
    expect(sendsOnEnter(enter())).toBe(true)
    expect(sendsOnEnter(enter({ shiftKey: true }))).toBe(false)
    expect(sendsOnEnter(enter({ key: "a", keyCode: 65 }))).toBe(false)
  })

  test("the Enter that commits an IME candidate sends nothing, Safari's keyCode 229 included", () => {
    expect(sendsOnEnter(enter({ isComposing: true }))).toBe(false)
    expect(sendsOnEnter(enter({ keyCode: 229 }))).toBe(false)
  })

  test("on a touch keyboard Enter adds a line, and Cmd or Ctrl+Enter still sends", () => {
    expect(sendsOnEnter(enter(), true)).toBe(false)
    expect(sendsOnEnter(enter({ metaKey: true }), true)).toBe(true)
    expect(sendsOnEnter(enter({ ctrlKey: true }), true)).toBe(true)
  })
})

// The composer's form starts from a restored draft as its defaults: a plain reset would put the draft back, and so would new defaults on the next render, so a send resets to empty while keeping the defaults it was made with.
describe("a send's reset", () => {
  test("empties the box and stays empty when the next render passes the same defaults", () => {
    const defaultValues = { text: "restored draft" }
    const form = new FormApi({ defaultValues })
    form.mount()
    form.reset({ text: "" }, { keepDefaultValues: true })
    form.update({ defaultValues })
    expect(form.getFieldValue("text")).toBe("")
  })
})

describe("the composer's sources", () => {
  const read = (path: string) => Bun.file(join(web, "src/components", path)).text()

  test("its words are 14 (text-sm) from md up, never 12", async () => {
    const composer = await read("dashboard/composer.tsx")
    const box = composer.match(/<InputGroupTextarea[\s\S]*?\/>/)?.[0] ?? ""
    expect(box).toContain("id={id}")
    expect(box).not.toContain("text-xs")
    const { InputGroupTextarea } =
      await import("../../../../../../web/next/src/components/ui/input-group")
    const html = renderToStaticMarkup(
      createElement(InputGroupTextarea, { readOnly: true, value: "" }),
    )
    expect(html).toContain("md:text-sm")
    expect(html).not.toContain("text-xs")
  })
})

// Two boxes share a page once the aside holds Playground's chat beside a session's own, so each takes its own id, Playground's the bare one.
describe("composerId", () => {
  const dispatcher = { name: "dispatcher", role: "dispatcher" as const }
  test("Playground's own box keeps the bare id", () => {
    expect(composerId(dispatcher, "dispatcher")).toBe(COMPOSER_ID)
  })
  test("another session's box and the second dispatcher's take their name after it", () => {
    expect(composerId({ name: "worker-a", role: "worker" as const }, "dispatcher")).toBe(
      "composer-worker-a",
    )
    expect(composerId({ name: "dispatcher-2", role: "dispatcher" as const }, "dispatcher")).toBe(
      "composer-dispatcher-2",
    )
  })
  test("a thread's box takes its thread after the name, Playground's included", () => {
    expect(composerId(dispatcher, "dispatcher", "j5y2")).toBe("composer-dispatcher-j5y2")
  })
})
