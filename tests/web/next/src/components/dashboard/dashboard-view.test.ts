import { describe, expect, test } from "bun:test"
import { join } from "node:path"

import {
  checklistOf,
  homeOf,
  noChat,
} from "../../../../../../web/next/src/components/dashboard/dashboard-view"

describe("homeOf", () => {
  test("a fresh Mac with no session yet, or none the feed can read, sees first run's steps, not the sessions line", () => {
    for (const live of ["Live", "Lost"] as const) {
      expect(homeOf({ boardRead: true, checksFailed: false, live, view: "steps" })).toBe("steps")
      expect(homeOf({ boardRead: true, checksFailed: false, live, view: "checks" })).toBe("checks")
    }
  })

  test("draws the neutral frame until the board and the checks are read", () => {
    expect(
      homeOf({ boardRead: false, checksFailed: false, live: "Connecting", view: "steps" }),
    ).toBe("frame")
    expect(homeOf({ boardRead: true, checksFailed: false, live: "Live", view: "frame" })).toBe(
      "frame",
    )
  })

  test("a failed checks read says so, and a reconnecting feed holds the steps but never the checks", () => {
    expect(homeOf({ boardRead: true, checksFailed: true, live: "Live", view: "frame" })).toBe(
      "error",
    )
    expect(
      homeOf({ boardRead: true, checksFailed: false, live: "Reconnecting", view: "steps" }),
    ).toBe("reconnecting")
    expect(
      homeOf({ boardRead: true, checksFailed: false, live: "Reconnecting", view: "checks" }),
    ).toBe("checks")
  })
})

// #1682: while a restore brings the factory back, the home says so with no Start, until the restore is done.
describe("homeOf while a restore runs", () => {
  test("shows the restore in place of the steps, for as long as the restore is owed", () => {
    for (const live of ["Live", "Lost"] as const) {
      expect(
        homeOf({ boardRead: true, checksFailed: false, live, restoring: true, view: "steps" }),
      ).toBe("restoring")
      expect(
        homeOf({ boardRead: true, checksFailed: false, live, restoring: false, view: "steps" }),
      ).toBe("steps")
    }
  })

  test("the frame, a failed read, the checks and a reconnecting feed still come first", () => {
    const at = { boardRead: true, checksFailed: false, live: "Live", restoring: true } as const
    expect(homeOf({ ...at, boardRead: false, view: "steps" })).toBe("frame")
    expect(homeOf({ ...at, checksFailed: true, view: "steps" })).toBe("error")
    expect(homeOf({ ...at, view: "checks" })).toBe("checks")
    expect(homeOf({ ...at, view: "frame" })).toBe("frame")
    expect(homeOf({ ...at, live: "Reconnecting", view: "steps" })).toBe("reconnecting")
  })
})

describe("the home on the tunnel's address", () => {
  const at = { boardRead: true, checksFailed: false, far: true, live: "Live" } as const

  test("says the dispatcher is not running with no check read, after the board, the feed and a restore", () => {
    expect(homeOf({ ...at, view: "frame" })).toBe("far")
    expect(homeOf({ ...at, boardRead: false, view: "frame" })).toBe("frame")
    expect(homeOf({ ...at, live: "Reconnecting", view: "frame" })).toBe("reconnecting")
    expect(homeOf({ ...at, restoring: true, view: "frame" })).toBe("restoring")
  })

  test("says where to start it, naming no kind of machine", () => {
    expect(noChat("Live", "Boss", false, true)).toEqual({
      title: "Boss is not running",
      why: "Start it on the Dashboard's own machine. Boss's chat opens here once it is running.",
    })
  })

  // A static render runs no request and knows no address, so the wiring is read from the source
  const web = join(import.meta.dir, "../../../../../../web/next/src/components")
  const read = (file: string) => Bun.file(join(web, file)).text()

  test("the page is told of the address and draws its words there", async () => {
    const view = await read("dashboard/dashboard-view.tsx")
    expect(view).toMatch(/homeOf\(\{[^}]*\bfar: config\.tunnel,/)
    expect(view).toMatch(/noChat\([^)]*, config\.tunnel\)/)
    expect(view).toMatch(
      /home === "far"[^?]*\? \(\s*<NoChat title=\{empty\.title\} why=\{empty\.why\} \/>/,
    )
  })

  test("no page asks for the checks there, nor Settings for the harness cards, which the API refuses", async () => {
    const files = [...new Bun.Glob("**/*.tsx").scanSync(web)].toSorted()
    const sources = await Promise.all(files.map(read))
    const readers = files.flatMap((file, i) =>
      file !== "first-run/checks.tsx" && /\bread(?:Live)?Checks\b/.test(sources[i]!)
        ? [
            {
              asks: sources[i]!.match(/enabled: ([^,]*),\s+query(?:Fn: read|Key: LIVE)/)?.[1],
              file,
            },
          ]
        : [],
    )
    expect(readers).toEqual([
      { asks: "allowed && !selected && !config.tunnel", file: "dashboard/dashboard-view.tsx" },
      {
        asks: "!config.tunnel && signedIn === false && refused !== LINK_ONLY",
        file: "first-run/first-run.tsx",
      },
      { asks: "!config.tunnel", file: "settings/mac-checks.tsx" },
      { asks: "!config.tunnel", file: "settings/templates.tsx" },
    ])
    expect(await read("settings/harness.tsx")).toMatch(
      /enabled: !config\.tunnel,\s+queryFn: readHarnesses,/,
    )
  })

  test("a link to Settings' Templates lands without the checks, which never settle there", async () => {
    expect(await read("settings/templates.tsx")).toContain("(config.tunnel || !checks.isPending)")
  })
})

describe("noChat", () => {
  test("while a restore runs it says the factory is coming back, never that the dispatcher is not running", () => {
    const copy = noChat("Live", "Boss", true)
    expect(copy.title).toBe("The factory is coming back")
    expect(copy.why).toBe(
      "Your sessions are coming back after a restart. Boss's chat opens here once it is running.",
    )
    expect(`${copy.title} ${copy.why}`).not.toContain("not running")
  })

  test("with the feed reconnecting it says so in the sidebar's words, not that the dispatcher is not running", () => {
    const copy = noChat("Reconnecting", "Boss")
    expect(copy.title).toBe("Live feed reconnecting")
    expect(copy.title).not.toContain("not running")
    expect(copy.why).not.toContain("not running")
  })

  test("with the feed live it says the dispatcher is not running", () => {
    expect(noChat("Live", "Boss")).toEqual({
      title: "Boss is not running",
      why: "Boss's chat opens here once it is running.",
    })
  })
})

// The two dispatchers and every worker read by name, not by model.
describe("a chat's heading", () => {
  test("names the session as its row and composer do, a dispatcher by its label", async () => {
    const view = await Bun.file(
      new URL(
        "../../../../../../web/next/src/components/dashboard/dashboard-view.tsx",
        import.meta.url,
      ),
    ).text()
    expect(view).toContain('<h1 className="sr-only">{chatLabel(selected, dispatcher)}</h1>')
    expect(view).not.toContain("agentLabel(selected.name)")
  })

  // #4686: every live session's view gets the composer, keyed by its name, as its draft is
  test("a view draws the composer, or why it has none (noBoxWhy) with the words typed there", async () => {
    const view = await Bun.file(
      new URL(
        "../../../../../../web/next/src/components/dashboard/dashboard-view.tsx",
        import.meta.url,
      ),
    ).text()
    // #4690: the key is the session's id, so a new name keeps the box, and the primary dispatcher's its name, so one started again keeps it
    expect(view).toMatch(
      /\{noBox === null \? \(\s*\/\/[^\n]*\s*<Composer\s+key=\{isPrimary\(selected, dispatcher\) \? selected\.name : selected\.sessionId\}\s+worker=\{selected\}\s+\/>\s*\) : \(\s*<NoBox name=\{selected\.name\} why=\{noBox\} \/>/,
    )
    expect(view).toContain("const noBox = noBoxWhy(selected, workers, ended)")
    expect(view).toContain("noBox={noBox !== null}")
    expect(view).toContain("const draft = useDraft(name)")
    expect(view).toContain("line={`${why} ${keptLine(draft)}`.trim()}")
    expect(view).toMatch(/\{draft\?\.text\.trim\(\) && \([\s\S]*?\{draft\.text\}/)
  })

  // The hooks need a browser and the dashboard's context, so their wiring is read from the source.
  test("the page hands each board, its cut-short mark and the ended view to what decides on them", async () => {
    const read = (file: string) =>
      Bun.file(new URL(`../../../../../../web/next/src/${file}`, import.meta.url)).text()
    const [page, lib, drafts, stream] = await Promise.all([
      read("components/dashboard/dashboard.tsx"),
      read("lib/dashboard.ts"),
      read("lib/drafts.ts"),
      read("components/dashboard/worker-stream.tsx"),
    ])
    expect(page).toMatch(
      /shownAfter\(lastShown, \{\s*dispatcher,\s*partial,\s*requested: onDashboard \? requested : null,\s*workers: allowed \? workers : null,\s*\}\)\s*if \(shown !== lastShown\) setLastShown\(shown\)/,
    )
    expect(page).toContain(
      "pickView((requested && shown.views.get(requested)) || null, primary, dispatcher)",
    )
    expect(page).toContain(
      "const isLive = (id: string | null) => workers?.some((w) => w.sessionId === id) ?? false",
    )
    expect(page).toContain("useEntries(primaryId, subscribe, generation, isLive(primaryId))")
    expect(page).toContain("useEntries(otherId, subscribe, generation, isLive(otherId))")
    expect(page).toContain("useBuildReload(outbox.messages, ended)")
    expect(page.match(/^ {6}ended,$/gm)).toHaveLength(2)
    expect(lib).toContain("setPartial(frame.partial)")
    expect(lib).toMatch(/generation,\s*partial,\s*problem,/)
    expect(lib).toContain("setHistory((current) => openHistory(current, last, sessionId, live))")
    expect(lib).toContain("if (!live) return unsubscribe")
    expect(lib).toContain(
      "if (history.sessionId && history.list.length) kept.current.set(history.sessionId, history)",
    )
    expect(lib).toContain("if (last) kept.current.set(id, withSteps(last, entries))")
    expect(lib).toContain(
      "setHistory((current) => (current.sessionId === id ? withSteps(current, entries) : current))",
    )
    expect(drafts).toContain("() => readDrafts()[to] ?? null,")
    // Edit hands a failed message's words to a box, so a view with none leaves them in the message
    expect(stream).toMatch(
      /\{failed && !config\.hosted && !noBox \? \(\s*<FooterAction\s*Icon=\{RiEditLine\}/,
    )
    expect(stream).toMatch(/message=\{message\}\s*noBox=\{noBox\}/)
  })
})

// The page needs the dashboard's context to render, so its loading state is read from the source.
test("the first load's spinner centres in the chat's own frame, so it never moves when the chat arrives (the owner: \"keep it at center of chat with input for initial loading too\")", async () => {
  const source = await Bun.file(
    join(import.meta.dir, "../../../../../../web/next/src/components/dashboard/dashboard-view.tsx"),
  ).text()
  expect(source).toMatch(
    /<div className="relative mt-12 mb-26\.5 flex-1 sm:mb-24\.5 md:mb-23\.5">\s*<CenterSpinner \/>/,
  )
})

// The home's onboarding while no dispatcher runs: GitHub, Settings, the harness pick and, for Claude Code, the Claude account, each ticked once done, then Start; only the first undone row's button is active.
describe("checklistOf", () => {
  const done = (list: ReturnType<typeof checklistOf>) =>
    list.rows.filter((row) => row.done).map((row) => row.step)
  const pick = "claude-code" as const

  test.each([
    [{ claude: false, github: false, harness: false, login: false }, [], "github", false],
    [{ claude: false, github: true, harness: false, login: false }, ["github"], "settings", false],
    [
      { claude: false, github: true, harness: false, login: true },
      ["github", "settings"],
      "harness",
      false,
    ],
    [
      { claude: false, github: true, harness: true, login: true },
      ["github", "settings", "harness"],
      "account",
      false,
    ],
    [
      { claude: true, github: true, harness: true, login: true },
      ["github", "settings", "harness", "account"],
      "start",
      true,
    ],
    [
      { claude: true, github: false, harness: true, login: true },
      ["settings", "harness", "account"],
      "github",
      false,
    ],
    [
      { claude: true, github: true, harness: false, login: true },
      ["github", "settings", "account"],
      "harness",
      false,
    ],
    [
      { claude: true, github: true, harness: true, login: false },
      ["github", "harness", "account"],
      "settings",
      false,
    ],
  ] as const)("%o ticks %o, activates %s, shows Start: %s", (facts, ticked, active, start) => {
    const list = checklistOf({ ...facts, pick })
    expect(list.rows.map((row) => row.step)).toEqual(["github", "settings", "harness", "account"])
    expect(done(list)).toEqual([...ticked])
    expect(list.active).toBe(active)
    expect(list.start).toBe(start)
  })

  test("a Codex pick drops the Claude account row, so Start shows once its card is ready (#1835)", () => {
    const list = checklistOf({ github: true, harness: true, login: true, pick: "codex" })
    expect(list.rows.map((row) => row.step)).toEqual(["github", "settings", "harness"])
    expect(list).toMatchObject({ active: "start", known: true, start: true })
    expect(checklistOf({ github: true, harness: false, login: true, pick: "codex" }).active).toBe(
      "harness",
    )
  })

  test("until every fact is read, the pick included, it is not known: nothing ticked, no button live, no Start", () => {
    for (const facts of [
      {},
      { github: true },
      { github: true, login: false },
      { claude: true, github: true, harness: true, login: true },
      { claude: true, github: true, login: true, pick },
      { claude: false, harness: true, login: false, pick },
    ]) {
      const list = checklistOf(facts)
      expect(list).toMatchObject({ active: null, known: false, start: false })
      expect(done(list)).toEqual([])
    }
  })

  test("once every fact is read it is known", () => {
    expect(
      checklistOf({ claude: false, github: false, harness: false, login: false, pick }).known,
    ).toBe(true)
    expect(
      checklistOf({ claude: true, github: true, harness: true, login: true, pick }).known,
    ).toBe(true)
  })
})
