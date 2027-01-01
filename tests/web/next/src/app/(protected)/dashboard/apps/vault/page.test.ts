import { describe, expect, test } from "bun:test"
import { join } from "node:path"

import { hueOf } from "../../../../../../../../../web/next/src/app/(protected)/dashboard/apps/vault/components/mark"
import { OpenItem } from "../../../../../../../../../web/next/src/app/(protected)/dashboard/apps/vault/components/open-item"
import Page from "../../../../../../../../../web/next/src/app/(protected)/dashboard/apps/vault/page"
import { AppPane } from "../../../../../../../../../web/next/src/components/apps/app-pane"
import { DashboardContext } from "../../../../../../../../../web/next/src/components/dashboard/dashboard"
import { LOCKED_COPY_KEY } from "../../../../../../../../../web/next/src/lib/locked-copy"
import { makeQueryClient } from "../../../../../../../../../web/next/src/lib/query"
import { VAULT_KEY, type VaultItem } from "../../../../../../../../../web/next/src/lib/vault"

const web = join(import.meta.dir, "../../../../../../../../../web/next")
const { createElement } = (await import(Bun.resolveSync("react", web))) as {
  createElement: (type: unknown, props?: unknown, ...children: unknown[]) => unknown
}
const { renderToStaticMarkup } = (await import(Bun.resolveSync("react-dom/server", web))) as {
  renderToStaticMarkup: (node: unknown) => string
}
const { QueryClientProvider } = (await import(Bun.resolveSync("@tanstack/react-query", web))) as {
  QueryClientProvider: unknown
}

const made = (name: string, change: Partial<VaultItem> = {}): VaultItem => {
  const service = `playground-${name.toLowerCase().replaceAll(" ", "-")}`
  return {
    account: "taylor",
    changedAt: "2026-12-31T10:00:00Z",
    folder: "Harbour Notes",
    kind: "key",
    login: "",
    name,
    notes: "",
    service,
    values: [{ label: "Key", service }],
    website: "",
    ...change,
  }
}
const login = made("Lumen", {
  kind: "login",
  login: "lumen@harbour.example",
  notes: "The database.",
  website: "https://lumen.example/",
})
const key = made("Lumen database", {
  values: [
    { label: "Production", service: "playground-lumen-database-production" },
    { label: "Preview", service: null },
  ],
})
const items = [key, login, made("Atlas maps", { folder: "Shared" })]

const draw = ({ allowed = true, off = null as string | null, view = createElement(Page) } = {}) => {
  const client = makeQueryClient() as unknown as {
    setQueryData: (key: readonly unknown[], data: unknown) => void
  }
  client.setQueryData(VAULT_KEY, { items: off ? [] : items, off })
  const copy = { computer: "made-up", copy: null, off: null, stays: [], travels: [] }
  client.setQueryData(LOCKED_COPY_KEY, copy)
  return renderToStaticMarkup(
    createElement(
      QueryClientProvider,
      { client },
      createElement(DashboardContext, { value: { allowed } }, view),
    ),
  )
}
const open = (item: VaultItem) =>
  renderToStaticMarkup(
    createElement(OpenItem, {
      item,
      items,
      onBack: () => {},
      onEdit: () => {},
      onOpen: () => {},
    }),
  )

describe.each([
  ["its own page", () => createElement(Page)],
  ["the pane beside a page", () => createElement(AppPane, { id: "vault" })],
])("the Vault on %s", (_, view) => {
  test("has its folders, kinds and items, and its backup at the foot", () => {
    const html = draw({ view: view() })
    expect(html).toMatch(
      /<h1[^>]*>Vault<\/h1>.*>Logins<.*>API keys<.*>Notes<.*All items<.*Harbour Notes<.*Shared<.*Not backed up yet/,
    )
    expect(html).toContain("lumen@harbour.example")
  })

  test("is left out of analytics whole", () => {
    expect(draw({ view: view() })).toMatch(/<div class="ph-no-capture [^>]*>(?:(?!<h1).)*<h1/)
  })
})

describe("the Vault", () => {
  test("keeps each window and menu it opens out of analytics too, since they are drawn outside it", async () => {
    const folder = join(web, "src/app/(protected)/dashboard/apps/vault/components")
    let drawn = 0
    for await (const path of new Bun.Glob("*.tsx").scan({ absolute: true, cwd: folder })) {
      const source = await Bun.file(path).text()
      for (const [tag] of source.matchAll(
        /<(?:AlertDialog|Dialog|DropdownMenu|Popover|Sheet|Select)Content\b[^>]*>/g,
      )) {
        drawn++
        expect(tag).toMatch(/className="ph-no-capture /)
      }
    }
    expect(drawn).toBe(3)
  })

  test("has no button for what it cannot do yet", () => {
    expect(draw()).not.toMatch(/>(New|Add|Import)</)
    expect(open(key)).not.toMatch(/>(New|Add|Import)</)
  })

  test("says why there is no list", () => {
    expect(draw({ off: "no list on a made-up Mac" })).toContain("no list on a made-up Mac")
  })

  test("is the owner's alone", () => {
    const html = draw({ allowed: false })
    expect(html).toContain("Vault is yours alone")
    expect(html).not.toContain("Lumen")
  })
})

describe("an open item", () => {
  test("has dots for each value until Show, and not set for an environment with none", () => {
    const html = open(key)
    expect(html).toMatch(/Production<.*••••••••••••.*Show Production.*Copy Production/)
    expect(html).toMatch(/Preview<\/div>(?:(?!<button).)*Not set/)
    expect(html).not.toContain("Show Preview")
  })

  test("opens its website in a tab of its own, with no word of this page", () => {
    const html = open(login)
    expect(html).toMatch(/<a [^>]*href="https:\/\/lumen.example\/"/)
    expect(html).toMatch(/<a [^>]*rel="noopener noreferrer"/)
    expect(html).toContain(">lumen.example<")
  })

  test("leads from a login to its keys and back", () => {
    expect(open(login)).toMatch(/>API keys<.*Lumen database<\/button>/)
    expect(open(key)).toMatch(/>Login<.*>Lumen<\/button>/)
  })

  test("shares one colour between a login and its keys", () => {
    expect(hueOf(login.name)).toBe(hueOf(key.name))
  })
})
