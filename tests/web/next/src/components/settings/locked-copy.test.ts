import { describe, expect, test } from "bun:test"
import { join } from "node:path"

import {
  LockedCopy,
  ShownKey,
  standing,
  TypedKey,
} from "../../../../../../web/next/src/components/settings/locked-copy"
import { LOCKED_COPY_KEY } from "../../../../../../web/next/src/lib/locked-copy"

const web = join(import.meta.dir, "../../../../../../web/next")
const { createElement } = (await import(Bun.resolveSync("react", web))) as {
  createElement: (type: unknown, props?: unknown, ...children: unknown[]) => unknown
}
const { renderToStaticMarkup } = (await import(Bun.resolveSync("react-dom/server", web))) as {
  renderToStaticMarkup: (node: unknown) => string
}
const { QueryClient, QueryClientProvider } = (await import(
  Bun.resolveSync("@tanstack/react-query", web)
)) as {
  QueryClient: new () => { setQueryData: (key: readonly unknown[], data: unknown) => void }
  QueryClientProvider: unknown
}

const copy = {
  at: "2026-12-31T10:00:00Z",
  mine: true,
  movedTo: null,
  provedAt: "2026-12-31T09:00:00Z",
  recipient: "age1pq1madeup",
  sent: true,
  stale: false,
}
const names = {
  off: null,
  stays: ["made-up-tracker (taylor)"],
  travels: ["playground-made-up (taylor)"],
}
const render = (view: object) => {
  const client = new QueryClient()
  client.setQueryData(LOCKED_COPY_KEY, { copy: null, ...names, ...view })
  return renderToStaticMarkup(
    createElement(QueryClientProvider, { client }, createElement(LockedCopy)),
  )
}
const button = (html: string, word: string) =>
  html.match(new RegExp(`<button[^>]*>(?:(?!</button>).)*${word}</button>`))?.[0] ?? ""

describe("Settings > Locked copy", () => {
  test("is left out of analytics whole", () => {
    expect(render({})).toMatch(/^<section[^>]*class="ph-no-capture /)
  })

  test("takes a saved copy into its line before it reads again, and reads again after a refusal", async () => {
    const source = await Bun.file(join(web, "src/components/settings/locked-copy.tsx")).text()
    expect(source).toMatch(
      /justSaved\(step.recipient, new Date\(\)\)\s*queryClient.setQueryData<LockedCopyView>\(LOCKED_COPY_KEY, saved\)\s*reread\(\)/,
    )
    expect(source).toMatch(/onRefused=\{reread\}/)
    expect(source).toMatch(/setRefused\(\(error as Error\).message\)[^;]*?\.code\) onRefused\(\)/)
  })

  test("names what goes in and what stays out above its button", () => {
    const html = render({})
    expect(html).toMatch(
      /Goes in the copy.*playground-made-up \(taylor\).*No second copy.*made-up-tracker \(taylor\).*Make my recovery key/,
    )
    expect(html).toContain("can read every secret, in old copies too")
    expect(button(html, "Make my recovery key")).not.toContain('disabled=""')
    expect(html).not.toContain("Check my key")
  })

  test("says why no copy can be made, with its button off", () => {
    const html = render({ off: "made-up/repo is public" })
    expect(html).toContain("No new copy now: made-up/repo is public")
    expect(button(html, "Make my recovery key")).toContain('disabled=""')
  })

  test("with a copy, the key can be checked again", () => {
    const html = render({ copy })
    expect(html).toContain(">In the copy<")
    expect(html).toContain(">Check my key<")
    expect(html).toContain(">Make a new recovery key<")
  })

  test("a copy another computer keeps names what this one holds as not copied", () => {
    const html = render({ copy: { mine: false } })
    expect(html).toMatch(/Not copied from this computer.*playground-made-up \(taylor\)/)
    expect(html).not.toContain("In the copy")
    expect(html).not.toContain("Check my key")
  })

  test("the typed key is masked with no password field or form a browser would offer to save", () => {
    const html = renderToStaticMarkup(
      createElement(TypedKey, {
        onCancel: () => {},
        onRefused: () => {},
        onSaved: () => {},
        recipient: "made-up",
      }),
    )
    expect(html).toContain("[-webkit-text-security:disc]")
    expect(html).toContain('type="text"')
    expect(html).toContain('autoComplete="off"')
    expect(html).toContain('spellCheck="false"')
    expect(html).not.toContain("<form")
    expect(html).toContain("Type or paste it back")
  })

  test("the key is dots until Show, to copy or to download, with two places to keep it in", () => {
    const html = renderToStaticMarkup(
      createElement(ShownKey, {
        onCancel: () => {},
        computer: "made-up-computer",
        onSaved: () => {},
        value: "AGE-SECRET-KEY-PQ-1QQQQPPPPZZ",
      }),
    )
    expect(html).toContain("<span>••••</span><span>••••</span><span>••</span>")
    expect(html).not.toMatch(/QQQQ|PPPP|ZZ/)
    expect(html).toContain("Press Show before you write it on paper, or download it")
    expect(html).toMatch(/Show<\/button>.*Copy<\/button>.*Download<\/button>/)
    expect(html).not.toContain("Move this file")
    expect(html).not.toContain("on the clipboard")
  })
})

describe("how the last copy stands", () => {
  const now = new Date("2026-12-31T12:00:00Z")
  test.each([
    ["sent", {}, "Last copy 2 hr. ago, in your repo. Recovery key checked 3 hr. ago."],
    ["not sent", { sent: false }, "saved here, not sent yet."],
    ["older than the store", { stale: true }, "Your secrets or settings changed after it."],
    [
      "for another repo",
      { movedTo: "made-up/elsewhere" },
      "Your settings now go to made-up/elsewhere",
    ],
    [
      "kept elsewhere",
      { mine: false },
      "Another computer keeps the copy now, and this one cannot read",
    ],
    [
      "to be taken over",
      { mine: false },
      'once this line says "in your repo": keep the old key until then.',
    ],
  ])("%s", (_, change, words) => {
    expect(standing({ ...copy, ...change } as Parameters<typeof standing>[0], now)).toContain(words)
  })
})
