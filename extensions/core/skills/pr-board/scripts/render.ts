#!/usr/bin/env -S bun --no-env-file
import { join } from "node:path"

import { type Board, boardPath, type Row } from "./fetch"

export type Config = {
  later: string[]
  never: string[]
  order: string[]
  repos: string[]
  zone: string
}
export type Card = { links: Record<string, Record<string, string>>; text: string; title: string }

const TITLE = "Open PRs this week, all repos"
const MAX = 72
// MAX_CARD_LINKS in api/hono/src/lib/dashboard/inbox.ts, past which ask edit refuses the card.
const MAX_LINKS = 200
const WHAT = 28
const WEEK = 7 * 24 * 3600_000
const LEGEND =
  "_🟢 ready · 📝 draft · 🔔 waits on you · 🟠 in work · 💤 later · 🚫 do not merge · code 🟩 to 125 · 🟨 to 250 · 🟧 to 500 · 🟥 over 500 lines_"

// A line's width in a monospace card: an emoji takes 2 columns, its variation selector none, an ellipsis or a box-drawing glyph 1.
export const width = (line: string): number => {
  let w = 0
  for (const ch of line) {
    const c = ch.codePointAt(0)!
    w += c === 0xfe0f ? 0 : ch === "…" || (c >= 0x2500 && c < 0x2580) ? 1 : c > 0x2000 ? 2 : 1
  }
  return w
}

export const square = (code: number): string =>
  code <= 125 ? "🟩" : code <= 250 ? "🟨" : code <= 500 ? "🟧" : "🟥"

// A PR whose head is a base branch (canary into a feature branch) parents nothing, or every PR on that base would sit under it.
const BASES = ["canary", "main"]

const keyOf = (r: Row) => `${r.repo}#${r.n}`
const urlOf = (r: Row) => `https://github.com/${r.repo}/pull/${r.n}`
const link = (r: Row) => `[#${r.n}](${urlOf(r)})`

const what = (r: Row): string =>
  Array.from(r.title.replace(/^[a-z]+(\([^)]*\))?!?:\s*/, ""))
    .filter((ch) => ch.codePointAt(0)! < 0x2000 || ch === "…")
    .join("")
    .trim()

const cut = (s: string, w: number): string => (s.length <= w ? s : `${s.slice(0, w - 1)}…`)

// A note names a PR by the what column's widest label, so each note stays one short line.
const short = (r: Row): string => cut(what(r), WHAT)

const day = (iso: string | Date, zone: string): string =>
  new Date(iso).toLocaleDateString("en-CA", { timeZone: zone })

// Today's time ("5:13 am") or another day's date ("11 Dec"), in the owner's zone.
const when = (iso: string, now: Date, zone: string): string =>
  day(iso, zone) === day(now, zone)
    ? new Date(iso)
        .toLocaleTimeString("en-US", {
          hour: "numeric",
          hour12: true,
          minute: "2-digit",
          timeZone: zone,
        })
        .toLowerCase()
    : new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: zone })

// CodeRabbit's status text as pr:ready reads it (rabbitDone in packages/scripts/src/pr-merge/reviewed.ts), copied since a skill's script imports nothing outside its folder: its status is a success whatever it did.
export const rabbitDone = (text: string | null): boolean =>
  text === "Review completed" || (text?.startsWith("Path filters excluded") ?? false)

// A row with a merge conflict is in work; a configured repo's row is ready only at its 5/5 at its head, its tester's PASS there where it needs one, no open thread, CodeRabbit's finished review where it posted a status, and green checks.
const state = (r: Row, repos: string[], waiters: Record<string, number>): string => {
  if (r.draft) return "📝"
  if (waiters[keyOf(r)]) return "🔔"
  if (r.merge === "DIRTY") return "🟠"
  if (!repos.includes(r.repo)) return "🟢"
  if (!r.scored || !r.tested || r.threads) return "🟠"
  if (r.rabbit !== null && !rabbitDone(r.rabbit)) return "🟠"
  return r.rollup && r.rollup !== "SUCCESS" ? "🟠" : "🟢"
}

export const build = (
  board: Board,
  config: Config,
  etas: Record<string, string>,
  now: Date,
  waiters: Record<string, number> = {},
): Card => {
  const { zone } = config
  const rows = board.rows.filter((r) => !(r.head === "canary" && r.base === "main"))
  const by = new Map<string, Row[]>()
  for (const r of rows) by.set(r.repo, [...(by.get(r.repo) ?? []), r])
  const newest = (repo: string) => Math.max(...by.get(repo)!.map((r) => Date.parse(r.updated)))
  const pin = (repo: string) => {
    const at = config.repos.indexOf(repo)
    return at < 0 ? config.repos.length : at
  }
  const recent = [...by.keys()]
    .filter((repo) => newest(repo) >= now.getTime() - WEEK)
    .sort((a, b) => pin(a) - pin(b) || newest(b) - newest(a))
  for (const repo of recent) by.get(repo)!.sort((a, b) => b.updated.localeCompare(a.updated))
  const listed = recent.flatMap((repo) => by.get(repo)!)
  const later = listed.filter((r) => config.later.includes(keyOf(r)))
  const never = listed.filter((r) => config.never.includes(keyOf(r)))
  const live = (r: Row) => !later.includes(r) && !never.includes(r)
  // prBoard.order's live rows, each key once, so the chain closes up once one merges or closes.
  const order = [...new Set(config.order)].filter((key) =>
    listed.some((r) => live(r) && keyOf(r) === key),
  )
  const rank = (r: Row) => (order.includes(keyOf(r)) ? order.indexOf(keyOf(r)) : order.length)
  // A PR whose base is another listed PR's head sits under it with a tree glyph, one level deeper per link, so it takes no place of its own in the date order; rows in a loop of parents, which no root reaches, still print once each.
  // The order's rows sit together at the place of the first of them in the date order, each later one a child of the first, ahead of its stack children, so the same tree lines join them.
  const stacked = (set: Row[]): [Row, string][] => {
    const chain = set.filter((r) => order.includes(keyOf(r))).sort((a, b) => rank(a) - rank(b))
    const parent = (r: Row) =>
      chain.includes(r)
        ? chain[0] === r
          ? undefined
          : chain[0]
        : set.find(
            (p) =>
              p !== r &&
              !p.fork &&
              !BASES.includes(p.head) &&
              p.repo === r.repo &&
              p.head === r.base,
          )
    const placed = new Set<Row>()
    const walk = (r: Row, lead: string, glyph: string): [Row, string][] => {
      placed.add(r)
      const kids = set
        .filter((c) => !placed.has(c) && parent(c) === r)
        .sort((a, b) => rank(a) - rank(b))
      const next = lead + (glyph === "├ " ? "│ " : glyph && "  ")
      return [
        [r, lead + glyph],
        ...kids.flatMap((c, i) => walk(c, next, i < kids.length - 1 ? "├ " : "└ ")),
      ]
    }
    const first = set.find((r) => chain.includes(r))
    const roots = set
      .filter((r) => r === first || !parent(r))
      .map((r) => (r === first ? chain[0]! : r))
    return [...roots, ...set].flatMap((r) => (placed.has(r) ? [] : walk(r, "", "")))
  }

  const W = Math.max(5, ...listed.map((r) => `#${r.n}`.length))
  const CW = Math.max(4, ...listed.map((r) => String(r.code).length))
  const UW = Math.max(7, ...listed.map((r) => when(r.updated, now, zone).length))

  const render = (whatWidth: number) => {
    const links: Card["links"] = {}
    const head = `⬛️ ${"PR".padStart(W)}  ${"what".padEnd(whatWidth)}  ⬛️ ${"code".padStart(CW)}  ${"updated".padStart(UW)}  last`
    const lastCol = width(head.slice(0, head.indexOf("last")))
    const group = (name: string, count: number, to?: string) => {
      const start = `⬛️${" ".repeat(W + 3)}${name}`
      if (to)
        links[name] = {
          [name]: `https://github.com/${to}`,
          [`${count} open`]: `https://github.com/${to}/pulls`,
        }
      return `${start}${" ".repeat(Math.max(1, lastCol - width(start) - 3))}⬛️ ${count} open`
    }
    const keyed: [string, string][] = []
    // A row's links sit under its number and label together, words its line alone holds, so one number in two repos keeps each row's own; its label links nothing, the number already opening the PR.
    const line = ([r, glyph]: [Row, string], st: string) => {
      const label = glyph + cut(what(r), Math.max(2, whatWidth - glyph.length))
      const key = `#${r.n}  ${label.padEnd(whatWidth)}`
      // A row an open card names shows its last event as the card's #iN, a label naming the card it waits on, not the PR's last event.
      const shown = st === "🔔" ? `#i${waiters[keyOf(r)]}` : r.last
      const linksMap: Record<string, string> = {
        [`#${r.n}`]: urlOf(r),
        [square(r.code)]: urlOf(r).replace("https://github.com/", "https://diffshub.com/"),
      }
      if (st !== "🔔") linksMap[shown] = r.lastUrl || urlOf(r)
      links[key] = linksMap
      keyed.push([key, `#${r.n}`])
      return `${st} ${`#${r.n}`.padStart(W)}  ${label.padEnd(whatWidth)}  ${square(r.code)} ${String(r.code).padStart(CW)}  ${when(r.updated, now, zone).padStart(UW)}  ${shown}`
    }
    const lines = [head]
    for (const repo of recent) {
      lines.push("", group(repo, by.get(repo)!.length, repo))
      for (const [r, glyph] of stacked(by.get(repo)!.filter(live)))
        lines.push(line([r, glyph], state(r, config.repos, waiters)))
    }
    for (const [name, set, st] of [
      ["later", later, "💤"],
      ["do not merge", never, "🚫"],
    ] as const)
      if (set.length)
        lines.push("", group(name, set.length), ...stacked(set).map((r) => line(r, st)))
    // Past ask's cap on a card's links, the lowest rows keep their number's link alone.
    const count = () => Object.values(links).reduce((sum, map) => sum + Object.keys(map).length, 0)
    for (const [key, number] of keyed.reverse()) {
      if (count() <= MAX_LINKS) break
      links[key] = { [number]: links[key]![number]! }
    }
    return { lines, links }
  }
  let whatWidth = WHAT
  let table = render(whatWidth)
  while (whatWidth > 8 && Math.max(...table.lines.map(width)) > MAX) table = render(--whatWidth)

  const ready = listed
    .filter(
      (r) => live(r) && config.repos.includes(r.repo) && state(r, config.repos, waiters) === "🟢",
    )
    .sort((a, b) => rank(a) - rank(b))
  const today = board.merged
    .filter((m) => day(m.mergedAt, zone) === day(now, zone))
    .sort((a, b) => b.mergedAt.localeCompare(a.mergedAt))
  const notes = [
    ready.length &&
      `- 🟢 Ready on your word: ${ready.map((r) => `${link(r)} ${short(r)}`).join(" · ")}`,
    ...listed
      .filter((r) => live(r) && etas[keyOf(r)] && state(r, config.repos, waiters) !== "🟢")
      .map(
        (r) =>
          `- ${state(r, config.repos, waiters)} ${link(r)} ${short(r)}: about ${when(etas[keyOf(r)]!, now, zone)}`,
      ),
    board.ship &&
      `- 🚀 Last ship: [${board.ship.name}](${board.ship.url}), ${when(board.ship.at, now, zone)}`,
    today.length &&
      `- ✅ Merged today: ${today.map((m) => `[#${m.n}](https://github.com/${m.repo}/pull/${m.n})`).join(", ")}`,
  ].filter(Boolean)
  const text = [
    "```",
    ...table.lines,
    "```",
    "",
    "**Notes** (checked at {now})",
    "",
    ...notes,
    ...(notes.length ? [""] : []),
    LEGEND,
    "",
  ].join("\n")
  return { links: table.links, text, title: TITLE }
}

// ask fills {now} as it posts and the Inbox trims a card's final newline, so the live card's checked-at time reads back as {now} and both texts drop their trailing whitespace before the two are compared.
const words = (card: Card) => ({
  links: card.links,
  text: card.text.replace(/\(checked at [^)]*\)/, "(checked at {now})").trimEnd(),
  title: card.title,
})

export const refresh = async (
  next: Card,
  live: Card,
  edit: (card: Card) => Promise<void>,
): Promise<"edited" | "unchanged"> => {
  if (Bun.deepEquals(words(next), words(live))) return "unchanged"
  await edit(next)
  return "edited"
}

const run = (argv: string[], stdin?: string): string => {
  const done = Bun.spawnSync(argv, { stderr: "pipe", stdin: stdin ? Buffer.from(stdin) : "ignore" })
  if (done.exitCode !== 0)
    throw new Error(`${argv.slice(0, 3).join(" ")}: ${done.stderr.toString().trim()}`)
  return done.stdout.toString()
}

const setting = (key: string): any => JSON.parse(run(["playground", "settings", "get", key])).value

// Each live roster row's ETA by every PR it holds, through pr or prs, as owner/name#number.
export const etasOf = (roster: Record<string, any>): Record<string, string> => {
  const etas: Record<string, string> = {}
  for (const a of roster.agents ?? []) {
    if (a.status === "ended" || typeof a.eta !== "string") continue
    for (const url of [a.pr, ...(Array.isArray(a.prs) ? a.prs : [])]) {
      const pr = typeof url === "string" && /github\.com\/([^/]+\/[^/]+)\/pull\/(\d+)/.exec(url)
      if (pr) etas[`${pr[1]}#${pr[2]}`] = a.eta
    }
  }
  return etas
}

// An open Inbox card names a PR by its github pull link, or by a bare #N. Its own id #iN has a letter after the #, so it never matches, and one bare #N is scoped to the open repos so it names one PR, not several.
const waitsFromCards = (
  cards: { ref: number; text: string }[],
  openKeys: Set<string>,
): Record<string, number> => {
  const byNum = new Map<string, string[]>()
  for (const key of openKeys) {
    const [repo, n] = key.split("#")
    ;(byNum.get(n) ?? byNum.set(n, []).get(n)!).push(repo)
  }
  const waiters: Record<string, number> = {}
  for (const card of cards) {
    const found = new Set<string>()
    const linkRe = /https?:\/\/github\.com\/([^/]+\/[^/]+)\/pull\/(\d+)/g
    let m: RegExpExecArray | null
    while ((m = linkRe.exec(card.text)) !== null) {
      const key = `${m[1]}#${m[2]}`
      if (openKeys.has(key)) found.add(key)
    }
    const bareRe = /#(\d{1,6})/g
    while ((m = bareRe.exec(card.text)) !== null) {
      const ns = byNum.get(m[1])
      if (ns?.length === 1) found.add(`${ns[0]}#${m[1]}`)
    }
    for (const key of found) waiters[key] = card.ref
  }
  return waiters
}

const main = async (args: string[]) => {
  const data = join(boardPath(), "..", "..")
  const config: Config = {
    later: setting("prBoard.later"),
    never: setting("prBoard.never"),
    order: setting("prBoard.order"),
    repos: setting("prBoard.repos"),
    zone: setting("clock.ownerZone"),
  }
  const board: Board = await Bun.file(boardPath()).json()
  // The open PRs the board lists, so an open card's #N or link resolves to one row, not a closed PR's number.
  const openKeys = new Set(
    board.rows
      .filter((r) => !(r.head === "canary" && r.base === "main"))
      .map((r) => `${r.repo}#${r.n}`),
  )
  // One read of the open cards per refresh, keyed by the open PR it waits on; a failed read leaves every row as today.
  let waiters: Record<string, number> = {}
  try {
    const cards = run(["playground", "ask", "open", "--json"])
      .split("\n")
      .filter((line) => line.startsWith("{"))
      .map((line) => {
        const item = JSON.parse(line) as { preview: { text?: string }; ref: number }
        return { ref: item.ref, text: item.preview?.text ?? "" }
      })
    waiters = waitsFromCards(cards, openKeys)
  } catch {
    waiters = {}
  }
  const roster = Bun.file(join(data, "roster.json"))
  const next = build(
    board,
    config,
    etasOf((await roster.exists()) ? await roster.json() : {}),
    new Date(),
    waiters,
  )
  console.log(next.text)
  const id: string = setting("prBoard.card")
  if (!id) return console.log("prBoard.card is unset: printed only, no card edited")
  const item = JSON.parse(run(["playground", "ask", "get", id]))
  const live: Card = {
    links: item.preview.links ?? {},
    text: item.preview.text ?? "",
    title: item.title,
  }
  const edit = async (card: Card) => {
    if (!args.includes("--edit")) return
    const body = {
      from: item.from,
      kind: item.kind,
      preview: { ...item.preview, links: card.links, text: card.text },
      title: card.title,
    }
    run(["playground", "ask", "edit", id], JSON.stringify(body))
  }
  const result = await refresh(next, live, edit)
  console.log(
    result === "unchanged"
      ? `card ${id} unchanged: no edit`
      : args.includes("--edit")
        ? `card ${id} edited`
        : `card ${id} changed: a dry run, --edit writes it`,
  )
}

if (import.meta.main) await main(process.argv.slice(2))
