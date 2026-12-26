import { describe, expect, test } from "bun:test"

import { STREAM_SCROLL } from "../../../../../../web/next/src/components/dashboard/chat-scroll"
import {
  BAR_NEAR_PX,
  BAR_ROOM,
  ICON_TAB,
  MENU_TAB,
  PANES,
  SIDE_TOP,
  TAB_BAR,
  asideTabs,
  asideView,
  iconTabName,
  pageIcon,
  pageName,
} from "../../../../../../web/next/src/components/dashboard/dashboard-aside"
import { APP_SQUARE, dashboardApps, shownApps } from "../../../../../../web/next/src/lib/apps"
import { BAR_ITEM, FLOATING_BAR, GLASS } from "../../../../../../web/next/src/lib/floating-bar"

const dispatcher = { name: "dispatcher", role: "dispatcher" as const }
const worker = { name: "k3m9px-worker", role: "worker" as const }
const APPS = ["changelog", "plan", "previews", "usage"] as const
const tabsOn = (pathname: string, selected: typeof dispatcher | typeof worker | null) =>
  asideTabs(asideView(pathname, selected, "dispatcher"), [])

describe("the aside window on every dashboard page", () => {
  test("holds the Inbox and Playground's chat beside Apps, Sessions, Settings, System and a thread", () => {
    for (const path of [
      "/dashboard/apps",
      "/dashboard/apps/changelog",
      "/dashboard/sessions",
      "/dashboard/sessions/abc",
      "/dashboard/settings",
      "/dashboard/system",
      "/dashboard/threads/mws9",
    ]) {
      expect(tabsOn(path, dispatcher)).toEqual(["inbox", "chat", "apps"])
      expect(tabsOn(path, null)).toEqual(["inbox", "chat", "apps"])
    }
  })

  // the bar as DashboardAside builds it, from the default app squares
  test("holds the Inbox, Playground's chat, Changelog, WhatsApp, Pages and Apps, and no parked app or Pull requests", () => {
    const bar = (selected: typeof dispatcher | typeof worker) =>
      asideTabs(
        asideView("/dashboard", selected, "dispatcher"),
        shownApps(dashboardApps(), { hidden: [], order: [] }).map((app) => app.id),
      )
    expect(bar(worker)).toEqual(["inbox", "chat", "changelog", "whatsapp", "pages", "apps"])
    expect(bar(dispatcher)).toEqual(["inbox", "changelog", "whatsapp", "pages", "apps"])
  })

  test("holds the Inbox and Pages on your chat, which is Playground's chat itself, Pull requests off the bar", () => {
    expect(tabsOn("/dashboard", dispatcher)).toEqual(["inbox", "pages", "apps"])
  })

  test("gives the second dispatcher's chat a session view's aside, the Inbox included, Playground's chat beside it (its slots, by role and name)", () => {
    const second = { name: "dispatcher-2", role: "dispatcher" as const }
    expect(asideView("/dashboard", second, "dispatcher")).toBe("agent")
    expect(asideTabs(asideView("/dashboard", second, "dispatcher"), [])).toEqual([
      "inbox",
      "chat",
      "pages",
      "apps",
    ])
  })

  test("holds the Inbox, Playground's chat and Pages on another session's view", () => {
    expect(tabsOn("/dashboard", worker)).toEqual(["inbox", "chat", "pages", "apps"])
  })

  // #i787: "The Apps squares (Linear, Plan, Previews, Usage, Changelog) leave the sidebar and join the aside's floating tab bar, after Inbox and Chat."
  test("takes your shown apps after the Inbox and the chat, in your order, and the Apps manager last", () => {
    expect(asideTabs("page", APPS)).toEqual(["inbox", "chat", ...APPS, "apps"])
    expect(asideTabs("home", ["usage", "plan"])).toEqual([
      "inbox",
      "usage",
      "plan",
      "pages",
      "apps",
    ])
    expect(asideTabs("agent", ["plan"])).toEqual(["inbox", "chat", "plan", "pages", "apps"])
  })

  test("puts each open page or document's tab after the session's tabs and before Apps, the Inbox first as ever", () => {
    const docs = ["doc:file-a1", "doc:page-report-2.html"] as const
    expect(asideTabs("page", APPS, docs)).toEqual(["inbox", "chat", ...APPS, ...docs, "apps"])
    expect(asideTabs("agent", [], docs)).toEqual(["inbox", "chat", "pages", ...docs, "apps"])
    expect(asideTabs("home", [], docs)[0]).toBe("inbox")
  })

  test("names a phone's page tab for its page", () => {
    expect(pageName("/dashboard/apps/plan")).toBe("Apps")
    expect(pageName("/dashboard/system")).toBe("System")
    expect(pageName("/dashboard/threads/mws9")).toBe("Thread")
  })

  // a thread is RiChatThreadLine wherever it shows
  test("gives a thread's page tab the thread icon, and any other page the window", async () => {
    const icons = (await import(
      Bun.resolveSync(
        "@remixicon/react",
        new URL("../../../../../../web/next", import.meta.url).pathname,
      )
    )) as Record<"RiChatThreadLine" | "RiWindowLine", ReturnType<typeof pageIcon>>
    expect(pageIcon("/dashboard/threads/mws9")).toBe(icons.RiChatThreadLine)
    expect(pageIcon("/dashboard/system")).toBe(icons.RiWindowLine)
  })
})

describe("the aside's tabs", () => {
  test("rest as far below the top as a sent message does in the chat, with less margin above the summary tab", () => {
    expect(SIDE_TOP).toBe(`pt-${STREAM_SCROLL.scrollMargin / 4}`)
  })

  test("draw one square each, the Apps squares' own shape by import, so a neighbour never moves when a mark arrives", () => {
    expect(ICON_TAB.split(" ")).toEqual(expect.arrayContaining(APP_SQUARE.split(" ")))
    expect(ICON_TAB.split(" ")).toEqual(
      expect.arrayContaining([
        "border-0",
        "flex-none",
        "data-active:bg-foreground/10",
        "hover:bg-foreground/10",
        "focus-visible:ring-0",
        // the trigger's own focus outline goes too, so a focused square shows the fill alone (a reviewer's finding)
        "focus-visible:outline-none",
      ]),
    )
  })

  test("show the moment their bar does: no square transitions its visibility, which held a mounted one hidden after the bar showed", () => {
    const transitions = ICON_TAB.split(" ").filter((c) => c.startsWith("transition"))
    expect(transitions).toEqual(["transition-[color,background-color,border-color,box-shadow]"])
  })

  test(`sit in the table's floating selection bar's own look, at the bottom and with icons`, () => {
    expect(FLOATING_BAR.split(" ").sort()).toEqual([
      "backdrop-blur-md",
      "bg-popover/60",
      "border",
      "border-border",
      "flex",
      "gap-1",
      "items-center",
      "p-1",
      "pointer-events-auto",
      "rounded-md",
      "shadow-md",
    ])
    expect(TAB_BAR.split(" ")).toEqual(expect.arrayContaining(FLOATING_BAR.split(" ")))
    // the owner on #i949: "one glass, one way to light a control"
    expect(FLOATING_BAR.split(" ")).toEqual(expect.arrayContaining(GLASS.split(" ")))
    expect(ICON_TAB.split(" ")).toEqual(expect.arrayContaining(BAR_ITEM.split(" ")))
    expect(TAB_BAR.split(" ")).toContain("group-data-horizontal/tabs:h-auto")
  })

  test("keep Menu in view while the rest of the bar waits for the socket's first frame, so a dashboard that never connects still opens the sidebar", () => {
    expect(MENU_TAB.split(" ")).toEqual(expect.arrayContaining(["visible", ...ICON_TAB.split(" ")]))
  })

  test("keep one row and scroll sideways when they outgrow the bar's width, so the bar never grows up over a pane", () => {
    expect(TAB_BAR.split(" ")).toEqual(
      expect.arrayContaining(["justify-start", "max-w-full", "overflow-x-auto"]),
    )
    expect(TAB_BAR.split(" ")).not.toContain("flex-wrap")
  })

  // a bar that hides itself, shows on a hover near it, and is see-through rather than black, down to its bottom
  test("show while the pointer is within 96px of the bottom", () => {
    expect(BAR_NEAR_PX).toBe(96)
  })

  test("leave each pane room under its last line for the bar (a 32px square, p-1 and a border) and a 12px gap", () => {
    const room = Number(/^pb-(\d+)$/.exec(BAR_ROOM)?.[1]) * 4
    expect(room).toBeGreaterThanOrEqual(32 + 8 + 2 + 12)
  })

  test("stay above every pane, whose layers (a table's sticky header) stack inside the panes alone", () => {
    expect(PANES.split(" ")).toContain("isolate")
  })

  test("keep the tab's name first, with its marks in words after it", () => {
    expect(iconTabName("Inbox")).toBe("Inbox")
    expect(iconTabName("Inbox", [false, null])).toBe("Inbox")
    expect(iconTabName("Inbox", [false, "new"])).toBe("Inbox · new")
    expect(iconTabName("Inbox", ["3 waiting", false])).toBe("Inbox · 3 waiting")
    expect(iconTabName("Inbox", ["3 waiting", "new"])).toBe("Inbox · 3 waiting · new")
  })
})
