import { describe, expect, test } from "bun:test"
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs"
import { dirname, join, relative, resolve } from "node:path"

import {
  activeAccountOnly,
  hostedPagesOnly,
  localPagesOnly,
} from "../../../../../web/next/src/lib/local-pages"

const layout = "web/next/src/app/(protected)/layout.tsx"
const SRC = resolve("web/next/src")
const YARD = join(SRC, "app/(yard)")

const notFoundOf = (call: () => void) => {
  try {
    call()
  } catch (error) {
    return (error as { digest?: string }).digest ?? null
  }
  return null
}

// a .ts file parsed as tsx reads an arrow generic as JSX, so each takes its own loader
const transpilers = {
  ts: new Bun.Transpiler({ loader: "ts" }),
  tsx: new Bun.Transpiler({ loader: "tsx" }),
}
const resolveFile = (base: string) =>
  [base, ...[".ts", ".tsx", "/index.ts", "/index.tsx"].map((ext) => base + ext)].find(
    (file) => existsSync(file) && statSync(file).isFile(),
  )

// Every web file the given ones reach through runtime imports (type-only ones are erased).
const reach = (entries: string[]) => {
  const files = new Set<string>()
  const queue = [...entries]
  while (queue.length) {
    const file = queue.pop()!
    if (files.has(file)) continue
    files.add(file)
    const transpiler = transpilers[file.endsWith(".tsx") ? "tsx" : "ts"]
    for (const { path } of transpiler.scanImports(readFileSync(file, "utf8"))) {
      const local = path.startsWith("@/")
        ? join(SRC, path.slice(2))
        : path.startsWith(".")
          ? resolve(dirname(file), path)
          : null
      const found = local && resolveFile(local)
      if (found && /\.tsx?$/.test(found)) queue.push(found)
    }
  }
  return [...files].map((file) => relative(SRC, file))
}

const filesUnder = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? filesUnder(join(dir, entry.name)) : [join(dir, entry.name)],
  )

describe("the dashboard's local pages on the hosted build", () => {
  test("a hosted build answers every visit below the owner rung with the app's 404, a banned owner and a signed-out one included", () => {
    for (const user of [
      null,
      { role: "member" },
      { role: "admin" },
      { banned: true, role: "owner" },
    ])
      expect(notFoundOf(() => localPagesOnly(true, user))).toStartWith(
        "NEXT_HTTP_ERROR_FALLBACK;404",
      )
  })

  test("a hosted build serves them to the owner, through the relay", () => {
    expect(notFoundOf(() => localPagesOnly(true, { role: "owner" }))).toBeNull()
  })

  test("a local stack serves them", () => {
    expect(() => localPagesOnly(false, null)).not.toThrow()
  })

  test("their layout refuses before it reads anything but the hosted session", async () => {
    const source = await Bun.file(layout).text()
    const body = source.slice(source.indexOf("export default async function Layout"))
    expect(
      body
        .split("\n")
        .slice(2, 5)
        .map((line) => line.trim()),
    ).toEqual([
      "const hosted = config.hosted ? await readSession() : null",
      "if (hosted === UNAVAILABLE) return <ApiRetry />",
      "localPagesOnly(config.hosted, hosted?.user ?? null)",
    ])
  })

  test("the hosted build draws the dashboard only while the Mac holds the relay", async () => {
    const source = await Bun.file(layout).text()
    expect(source).toContain("return config.hosted ? <RelayGate>{shell}</RelayGate> : shell")
  })
})

describe("signed-in routes and pages follow the account's state", () => {
  test("a page answers an account that is not active with the app's 404, whatever its rung", () => {
    for (const role of ["owner", "admin", "member", "user", null]) {
      expect(notFoundOf(() => activeAccountOnly({ banned: true, role }))).toStartWith(
        "NEXT_HTTP_ERROR_FALLBACK;404",
      )
      expect(notFoundOf(() => activeAccountOnly({ banned: false, role }))).toBeNull()
    }
  })

  test("the layout asks right after it has a session, before it draws or restores anything", async () => {
    const source = await Bun.file(layout).text()
    expect(source).toContain(
      `if (!session?.user) return <FirstRun gate="normal" />\n  activeAccountOnly(session.user)\n`,
    )
  })

  test("every Log out loads the home page fresh", () => {
    const places = filesUnder(SRC).filter((file) =>
      readFileSync(file, "utf8").includes("authClient.signOut()"),
    )
    expect(places.length).toBeGreaterThan(0)
    for (const file of places)
      expect(readFileSync(file, "utf8")).toMatch(
        /authClient\.signOut\(\)\s+window\.location\.assign\("\/"\)/,
      )
  })
})

describe("Yard's pages, hosted alone", () => {
  test("a local stack answers them with the app's 404, and the hosted build serves them", () => {
    expect(notFoundOf(() => hostedPagesOnly(false))).toStartWith("NEXT_HTTP_ERROR_FALLBACK;404")
    expect(notFoundOf(() => hostedPagesOnly(true))).toBeNull()
  })

  test("their layout refuses before anything else", async () => {
    const source = await Bun.file(join(YARD, "yard/layout.tsx")).text()
    const body = source.slice(source.indexOf("export default function YardLayout"))
    expect(body.split("\n")[1]?.trim()).toBe("hostedPagesOnly(config.hosted)")
  })

  test("the app's layout sends a signed-out visit home and a user without an invite to the invite page, before it draws the shell", async () => {
    const source = await Bun.file(join(YARD, "yard/(app)/layout.tsx")).text()
    const body = source.slice(source.indexOf("export default async function YardAppLayout"))
    const shell = body.indexOf("<SidebarShell")
    expect(shell).toBeGreaterThan(0)
    for (const line of [
      'if (gate === "sign-in") redirect("/")',
      'if (gate === "invite") redirect("/yard/invite")',
    ]) {
      expect(body.indexOf(line)).toBeGreaterThan(0)
      expect(body.indexOf(line)).toBeLessThan(shell)
    }
  })

  test("the invite page sends a signed-out visit home and a member on to the app, before its form", async () => {
    const source = await Bun.file(join(YARD, "yard/invite/page.tsx")).text()
    const form = source.indexOf("<InviteGate")
    for (const line of [
      'if (gate === "sign-in") redirect("/")',
      'if (gate === "app") redirect("/yard")',
    ]) {
      expect(source.indexOf(line)).toBeGreaterThan(0)
      expect(source.indexOf(line)).toBeLessThan(form)
    }
  })

  test("the hosted web renders no Inbox aside, so no Preview tab", () => {
    const reached = reach(filesUnder(YARD))
    expect(reached).toContain("components/yard/yard-groups.tsx")
    expect(reached.filter((file) => /dashboard-aside|preview-pane/.test(file))).toEqual([])
  })

  test("the dashboard's own pages do reach the aside, so the walk sees what it checks", () => {
    expect(reach([join(SRC, "app/(protected)/dashboard/layout.tsx")])).toContain(
      "components/dashboard/dashboard-aside.tsx",
    )
  })
})
