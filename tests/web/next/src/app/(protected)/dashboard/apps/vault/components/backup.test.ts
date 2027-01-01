import { describe, expect, test } from "bun:test"
import { join } from "node:path"

import {
  Saved,
  ShownKey,
  standing,
  Standing,
  TypedKey,
} from "../../../../../../../../../../web/next/src/app/(protected)/dashboard/apps/vault/components/backup"

const web = join(import.meta.dir, "../../../../../../../../../../web/next")
const BACKUP = "src/app/(protected)/dashboard/apps/vault/components/backup.tsx"
const { createElement } = (await import(Bun.resolveSync("react", web))) as {
  createElement: (type: unknown, props?: unknown, ...children: unknown[]) => unknown
}
const { renderToStaticMarkup } = (await import(Bun.resolveSync("react-dom/server", web))) as {
  renderToStaticMarkup: (node: unknown) => string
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
const render = (view: object) =>
  renderToStaticMarkup(
    createElement(Standing, {
      failed: null,
      onCheck: () => {},
      onMake: () => {},
      view: { computer: "made-up-computer", copy: null, ...names, ...view },
    }),
  )
const button = (html: string, word: string) =>
  html.match(new RegExp(`<button[^>]*>(?:(?!</button>).)*${word}</button>`))?.[0] ?? ""

describe("the Vault's backup", () => {
  test("is left out of analytics whole, and neither a press beside it nor Escape loses a key that is shown once", async () => {
    const source = await Bun.file(join(web, BACKUP)).text()
    expect(source).toMatch(/<DialogContent className="ph-no-capture /)
    expect(source).toContain('const keeps = step.at === "shown" || step.at === "typing"')
    expect(source).toContain("disablePointerDismissal={keeps}")
    expect(source).toContain('!next && !(keeps && reason === "escape-key") && onClose()')
  })

  test("takes a saved copy into its line before it reads again, and reads again after a refusal", async () => {
    const source = await Bun.file(join(web, BACKUP)).text()
    expect(source).toMatch(
      /justSaved\(step.recipient, new Date\(\)\)\s*queryClient.setQueryData<LockedCopyView>\(LOCKED_COPY_KEY, saved\)\s*reread\(\)/,
    )
    expect(source).toMatch(/onRefused=\{reread\}/)
    expect(source).toMatch(/setRefused\(\(error as Error\).message\)[^;]*?\.code\) onRefused\(\)/)
  })

  test("with none yet, names what is left out above its one button", () => {
    const html = render({})
    expect(html).toMatch(
      /Not backed up yet\..*Not in the backup.*made-up-tracker \(taylor\).*Make my recovery key/,
    )
    expect(html).toContain("can read every item, in old backups too")
    expect(html).toMatch(/<ul aria-label="Not in the backup" tabindex="0"/i)
    expect(button(html, "Make my recovery key")).not.toContain('disabled=""')
    expect(html).not.toContain("Check my recovery key")
  })

  test("says why no copy can be made, with its button off", () => {
    const html = render({ off: "made-up/repo is public" })
    expect(html).toContain("No new backup now: made-up/repo is public")
    // a settings file or a state that does not read can hide a copy that is there
    expect(html).not.toContain("Not backed up yet")
    expect(button(html, "Make my recovery key")).toContain('disabled=""')
  })

  test("with a copy, the key can be checked again", () => {
    const html = render({ copy })
    expect(html).toContain(">Check my recovery key<")
    expect(html).toContain(">New recovery key<")
  })

  test("a copy another computer keeps has no key to check here", () => {
    const html = render({ copy: { mine: false } })
    expect(html).toContain("Another computer keeps the backup now")
    expect(html).not.toContain("Check my recovery key")
  })

  test("a key that worked says so, what happens next, and ends", () => {
    const done = (props: object) =>
      renderToStaticMarkup(createElement(Saved, { onDone: () => {}, ...props }))
    const first = done({ replaced: false })
    expect(first).toMatch(
      /The backup is saved on this computer.*with the next\s+settings sync.*>Done</,
    )
    expect(first).not.toContain("old recovery key")
    expect(done({ replaced: true })).toContain("Keep your old recovery key until then.")
  })

  test("the typed key is masked with no password field or form a browser would offer to save", () => {
    const html = renderToStaticMarkup(
      createElement(TypedKey, {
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
    expect(html).toContain("The key&#x27;s file")
    expect(html).toContain("Choose the file")
  })

  test("the key is dots until Show, to copy or to download, with a check after it", () => {
    const html = renderToStaticMarkup(
      createElement(ShownKey, {
        computer: "made-up-computer",
        onSaved: () => {},
        value: "AGE-SECRET-KEY-PQ-1QQQQPPPPZZ",
      }),
    )
    expect(html).toContain("<span>••••</span><span>••••</span><span>••</span>")
    expect(html).not.toMatch(/QQQQ|PPPP|ZZ/)
    expect(html).toMatch(/Download<\/button>.*Copy<\/button>.*Show<\/button>.*I have it, check it/)
    expect(html).not.toContain("Check the key with this file")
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
      "Another computer keeps the backup now, and this one cannot read",
    ],
    [
      "to be taken over",
      { mine: false },
      'Keep the old key until the line at Vault\'s foot says "Backed up".',
    ],
  ])("%s", (_, change, words) => {
    expect(standing({ ...copy, ...change } as Parameters<typeof standing>[0], now)).toContain(words)
  })
})
