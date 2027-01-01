import { describe, expect, test } from "bun:test"
import { join } from "node:path"

import { UsageView } from "../../../../../../../../../../web/next/src/app/(protected)/dashboard/apps/usage/components/usage-view"
import { DashboardContext } from "../../../../../../../../../../web/next/src/components/dashboard/dashboard"
import { makeQueryClient } from "../../../../../../../../../../web/next/src/lib/query"
import { USAGE_QUERY_KEY } from "../../../../../../../../../../web/next/src/lib/usage"
import { accountUsage, weekOnly } from "../../../../../../lib/system.test"

const web = join(import.meta.dir, "../../../../../../../../../../web/next")
const { createElement } = (await import(Bun.resolveSync("react", web))) as {
  createElement: (type: unknown, props?: unknown, ...children: unknown[]) => unknown
}
const { renderToStaticMarkup } = (await import(Bun.resolveSync("react-dom/server", web))) as {
  renderToStaticMarkup: (node: unknown) => string
}
const { QueryClientProvider } = (await import(Bun.resolveSync("@tanstack/react-query", web))) as {
  QueryClientProvider: unknown
}

type Account = ReturnType<typeof accountUsage> | ReturnType<typeof weekOnly>

const draw = (accounts: Account[], first: Account) => {
  const client = makeQueryClient()
  const windows = { ...first.usage, sevenDay: { ...first.usage.sevenDay, forecast: null } }
  client.setQueryData(USAGE_QUERY_KEY, { accounts, problems: [], sessions: [], windows, zai: null })
  return renderToStaticMarkup(
    createElement(
      QueryClientProvider,
      { client },
      createElement(DashboardContext, { value: { allowed: true } }, createElement(UsageView)),
    ),
  )
}

const ada = accountUsage("ada@example.com", 50, 40)
const bo = weekOnly("bo@example.com", 30)

// The table under this name: its column heads and how many rows it holds, since a static render draws no virtual row.
const tableOf = (html: string, label: string) => {
  const table = html.split(`aria-label="${label}"`)[1]!.split("</table>")[0]!
  return {
    heads: [...table.matchAll(/<th [^>]*><div[^>]*>([^<]*)<\/div>/g)].map(([, head]) => head),
    rows: Number(/aria-rowcount="(\d+)"/.exec(table)![1]) - 1,
  }
}

describe("the Usage app's 5-hour window", () => {
  test("a pool where no account has one shows no 5-hour column, row or room left", () => {
    const html = draw([bo, weekOnly("cy@example.com", 20)], bo)
    expect(tableOf(html, "Each account")).toEqual({ heads: ["Account", "Week", "Read"], rows: 2 })
    expect(tableOf(html, "Each window").rows).toBe(1)
    expect(html).not.toContain("5-hour")
  })

  test("a mixed pool keeps the column with a row for every account", () => {
    const html = draw([ada, bo], ada)
    expect(tableOf(html, "Each account")).toEqual({
      heads: ["Account", "5-hour", "Week", "Read"],
      rows: 2,
    })
    expect(tableOf(html, "Each window").rows).toBe(2)
  })

  test("the windows table is one account's, so its 5-hour row goes with that account's window", () => {
    expect(tableOf(draw([ada, bo], bo), "Each window").rows).toBe(1)
    expect(tableOf(draw([bo], bo), "Each window").rows).toBe(1)
    expect(tableOf(draw([ada], ada), "Each window").rows).toBe(2)
  })

  test("a 5-hour window not read yet keeps its row", () => {
    const unread = { ...ada, usage: { ...ada.usage, fiveHour: null } }
    expect(
      tableOf(draw([unread as unknown as Account], unread as unknown as Account), "Each window")
        .rows,
    ).toBe(2)
  })
})
