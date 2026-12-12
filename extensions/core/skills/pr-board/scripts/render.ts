#!/usr/bin/env -S bun --no-env-file
import { join } from "node:path"

import { type Board, boardPath, type Row } from "./fetch"

export type Config = { later: string[]; never: string[]; repos: string[]; zone: string }
export type Card = { links: Record<string, Record<string, string>>; text: string; title: string }

const TITLE = "Open PRs this week, all repos"
const MAX = 72
const WHAT = 28
const WEEK = 7 * 24 * 3600_000
const LEGEND =
  "_🟢 ready · 📝 draft · 🟠 in work · 💤 later · 🚫 do not merge · code 🟩 to 125 · 🟨 to 250 · 🟧 to 500 · 🟥 over 500 lines_"
const WAITING = ["pushed", "canary in", "base in", "tester FAIL"]

// A line's width in a monospace card: an emoji takes 2 columns, its variation selector none.
export const width = (line: string): number => {
  let w = 0
  for (const ch of line) {
    const c = ch.codePointAt(0)!
    w += c === 0xfe0f ? 0 : ch === "…" ? 1 : c > 0x2000 ? 2 : 1
  }
  return w
}

export const square = (code: number): string =>
  code <= 125 ? "🟩" : code <= 250 ? "🟨" : code <= 500 ? "🟧" : "🟥"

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

// A configured repo's row is ready only at its 5/5, its tester's PASS where it needs one, no open thread and green checks.
const state = (r: Row, repos: string[]): string => {
  if (r.draft) return "📝"
  if (r.merge === "DIRTY") return "🟠"
  if (!repos.includes(r.repo)) return "🟢"
  const scoring = r.last.startsWith("review ") && r.last !== "review 5/5"
  if (WAITING.includes(r.last) || scoring || !r.scored || !r.tested) return "🟠"
  if (r.threads || (r.rollup && r.rollup !== "SUCCESS")) return "🟠"
  return "🟢"
}

export const build = (
  board: Board,
  config: Config,
  etas: Record<string, string>,
  now: Date,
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
    const line = (r: Row, st: string) => {
      const label = cut(what(r), whatWidth)
      links[`#${r.n}`] = {
        [`#${r.n}`]: urlOf(r),
        [label]: urlOf(r),
        [square(r.code)]: urlOf(r).replace("https://github.com/", "https://diffshub.com/"),
        [r.last]: r.lastUrl || urlOf(r),
      }
      return `${st} ${`#${r.n}`.padStart(W)}  ${label.padEnd(whatWidth)}  ${square(r.code)} ${String(r.code).padStart(CW)}  ${when(r.updated, now, zone).padStart(UW)}  ${r.last}`
    }
    const lines = [head]
    for (const repo of recent) {
      lines.push("", group(repo, by.get(repo)!.length, repo))
      for (const r of by.get(repo)!.filter(live)) lines.push(line(r, state(r, config.repos)))
    }
    for (const [name, set, st] of [
      ["later", later, "💤"],
      ["do not merge", never, "🚫"],
    ] as const)
      if (set.length) lines.push("", group(name, set.length), ...set.map((r) => line(r, st)))
    return { lines, links }
  }
  let whatWidth = WHAT
  let table = render(whatWidth)
  while (whatWidth > 8 && Math.max(...table.lines.map(width)) > MAX) table = render(--whatWidth)

  const ready = listed.filter(
    (r) => live(r) && config.repos.includes(r.repo) && state(r, config.repos) === "🟢",
  )
  const today = board.merged
    .filter((m) => day(m.mergedAt, zone) === day(now, zone))
    .sort((a, b) => b.mergedAt.localeCompare(a.mergedAt))
  const notes = [
    ready.length &&
      `- 🟢 Ready on your word: ${ready.map((r) => `${link(r)} ${short(r)}`).join(" · ")}`,
    ...listed
      .filter((r) => live(r) && etas[keyOf(r)] && state(r, config.repos) !== "🟢")
      .map(
        (r) =>
          `- ${state(r, config.repos)} ${link(r)} ${short(r)}: about ${when(etas[keyOf(r)]!, now, zone)}`,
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

// ask fills {now} as it posts, so the live card's checked-at time reads back as {now} before the two are compared.
const words = (card: Card) => ({
  links: card.links,
  text: card.text.replace(/\(checked at [^)]*\)/, "(checked at {now})"),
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

// Each live roster row's ETA by the PR it holds, as owner/name#number.
const etasOf = async (data: string): Promise<Record<string, string>> => {
  const file = Bun.file(join(data, "roster.json"))
  const roster = (await file.exists()) ? await file.json() : {}
  const etas: Record<string, string> = {}
  for (const a of roster.agents ?? []) {
    const pr = typeof a.pr === "string" && /github\.com\/([^/]+\/[^/]+)\/pull\/(\d+)/.exec(a.pr)
    if (pr && a.status !== "ended" && typeof a.eta === "string") etas[`${pr[1]}#${pr[2]}`] = a.eta
  }
  return etas
}

const main = async (args: string[]) => {
  const data = join(boardPath(), "..", "..")
  const config: Config = {
    later: setting("prBoard.later"),
    never: setting("prBoard.never"),
    repos: setting("prBoard.repos"),
    zone: setting("clock.ownerZone"),
  }
  const board: Board = await Bun.file(boardPath()).json()
  const next = build(board, config, await etasOf(data), new Date())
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
