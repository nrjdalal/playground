// By relative path, since ops-session-resume's move.ts imports this file from outside the package.
import { CLOCK_SLACK_MS } from "../clock"

// The placeholder `bun run ask new` and `edit` fill with the time they post at, so a "now" in an item is the clock's and never typed (clock.md).
export const NOW = "{now}"

// The zone's own short name, as the owner reads it (IST, UTC, EDT), over a GMT offset where one locale has the name.
const zoneName = (at: Date, zone: string): string => {
  const names = ["en-US", "en-IN"].map(
    (locale) =>
      new Intl.DateTimeFormat(locale, { timeZone: zone, timeZoneName: "short" })
        .formatToParts(at)
        .find((part) => part.type === "timeZoneName")?.value ?? zone,
  )
  return names.find((name) => !name.startsWith("GMT")) ?? names[0]!
}

// The hour and minute a zone's clock reads at a moment.
const wallClock = (at: Date, zone: string): { hour: number; minute: number } => {
  const parts = new Intl.DateTimeFormat("en-US", {
    hour: "numeric",
    hourCycle: "h23",
    minute: "numeric",
    timeZone: zone,
  }).formatToParts(at)
  const value = (type: string) => Number(parts.find((part) => part.type === type)?.value)
  return { hour: value("hour"), minute: value("minute") }
}

// Pure: a moment as the owner reads it, `9:27 pm IST`.
export const ownerTime = (at: Date, zone: string): string => {
  const { hour, minute } = wallClock(at, zone)
  return `${hour % 12 || 12}:${String(minute).padStart(2, "0")} ${hour < 12 ? "am" : "pm"} ${zoneName(at, zone)}`
}

// Pure: every string in an item with each {now} made the time it posts at, in the owner's zone.
export const fillNow = (value: unknown, now: Date, zone: string): unknown => {
  if (typeof value === "string") return value.replaceAll(NOW, ownerTime(now, zone))
  if (Array.isArray(value)) return value.map((entry) => fillNow(entry, now, zone))
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [key, fillNow(entry, now, zone)]),
    )
  return value
}

const strings = (value: unknown): string[] =>
  typeof value === "string"
    ? [value]
    : Array.isArray(value)
      ? value.flatMap(strings)
      : value && typeof value === "object"
        ? Object.values(value).flatMap(strings)
        : []

// The zone names a clock time may carry: UTC and Z, and the owner zone's own short name at that moment (IST for Asia/Kolkata, EST for America/New_York), taken from clock.ownerZone, so no owner's alias is fixed here; a regex alternation.
const zoneNames = (now: Date, zone: string): string =>
  [zoneName(now, zone), "UTC", "Z"]
    .map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    .join("|")

// A weekday (3-letter or full), or a day-of-month and a month, in either order, so a day may lead the time or follow it.
const dayWord =
  "\\b(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday|mon|tue|wed|thu|fri|sat|sun)\\b"
const monthWord =
  "(?:january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)"
const dayToken = `(?:${dayWord}|\\d{1,2}\\s+${monthWord}\\b|${monthWord}\\s+\\d{1,2}\\b)`

// "measured" or "now", then a day or a time right after it, then optionally a day, so an ETA later in the sentence passes: a leading or trailing weekday/day-of-month, then an ISO time, or a clock time with am/pm or a 24-hour one, each with an optional zone of those names.
const stamped = (zones: string) =>
  new RegExp(
    `\\b(?:measured|now)\\b(?:\\s*[:,=]|\\s+at)?\\s*(${dayToken})?\\s*(\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}(?::\\d{2}(?:\\.\\d+)?)?(?:Z|[+-]\\d{2}:\\d{2})|\\b\\d{1,2}:\\d{2}(?:\\s?(?:am|pm))?(?:\\s?(?:${zones}))?)(?:\\s+(?:on\\s+)?(${dayToken}))?`,
    "gi",
  )

// A day's own day number, so the gap between two calendar dates in the current year is a whole number of days.
const dayNumber = (y: number, m: number, d: number): number =>
  new Date(Date.UTC(y, m - 1, d)).getTime() / 86_400_000

// The calendar day the clock now reads in the time's zone, so a weekday or a day-and-month is compared to that zone's today (UTC for a UTC or Z time, else the owner's).
const zoneDate = (at: Date, zone: string): { d: number; m: number; y: number } => {
  const parts = new Intl.DateTimeFormat("en-US", {
    day: "2-digit",
    month: "2-digit",
    timeZone: zone,
    year: "numeric",
  }).formatToParts(at)
  const value = (type: string): number =>
    Number(parts.find((part) => part.type === type)?.value ?? 0)
  return { d: value("day"), m: value("month"), y: value("year") }
}

// A 3-letter weekday, Sunday-first as the calendar gives it, and a 3-letter month, January-first.
const WEEKDAY: Record<string, number> = { mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6, sun: 0 }
const MONTH = {
  jan: 1,
  feb: 2,
  mar: 3,
  apr: 4,
  may: 5,
  jun: 6,
  jul: 7,
  aug: 8,
  sep: 9,
  oct: 10,
  nov: 11,
  dec: 12,
} as Record<string, number>

// How many whole days a weekday or a day-and-month is from the clock now's own day, in the time's zone: a weekday is its latest on or before now (one later in the week counts back a week), a day-and-month is that date this year.
const dayOffset = (now: Date, zone: string, token: string): number => {
  const text = token.toLowerCase().trim()
  const today = zoneDate(now, zone)
  const todayNum = dayNumber(today.y, today.m, today.d)
  const todayWd = new Date(Date.UTC(today.y, today.m - 1, today.d)).getUTCDay()
  const wd = /^(mon|tue|wed|thu|fri|sat|sun)/.exec(text)
  if (wd) {
    let off = WEEKDAY[wd[1]!] - todayWd
    if (off > 0) off -= 7
    return off
  }
  const month = /\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)/i.exec(text)
  if (month) {
    const day = Number(/\d{1,2}/.exec(text)![0])
    return dayNumber(today.y, MONTH[month[1]!], day) - todayNum
  }
  return 0
}

// A weekday or a day-of-month sets the clock time's calendar day (a weekday is its latest on or before now, a day-and-month that date this year), so the time sits on that day and not the next wall-clock occurrence; without one it still reads the next wall-clock, within 12 hours either way.
const aheadBy = (
  time: string,
  now: Date,
  zone: string,
  zones: string,
  day: string | null,
): number | null => {
  const iso = Date.parse(time)
  if (time.includes("-") && !Number.isNaN(iso)) return iso - now.getTime()
  const match = new RegExp(`^(\\d{1,2}):(\\d{2})(?:\\s?(am|pm))?(?:\\s?(${zones}))?$`, "i").exec(
    time,
  )
  if (!match) return null
  const [, h, m, half, named] = match
  let hour = Number(h)
  if (half) hour = (hour % 12) + (half.toLowerCase() === "pm" ? 12 : 0)
  if (hour > 23 || Number(m) > 59) return null
  const clockZone = named && /^(?:utc|z)$/i.test(named) ? "UTC" : zone
  const clock = wallClock(now, clockZone)
  let minutes = hour * 60 + Number(m) - (clock.hour * 60 + clock.minute)
  if (day === null) {
    if (minutes > 12 * 60) minutes -= 24 * 60
    if (minutes < -12 * 60) minutes += 24 * 60
  } else {
    minutes += dayOffset(now, clockZone, day) * 24 * 60
  }
  return minutes * 60 * 1000
}

// Pure: each "measured" or "now" time in an item that runs ahead of the clock past the slack, as `<the words>: <minutes> min ahead`; an ETA or a finish, future by design, carries neither word and passes.
export const futureNowTimes = (value: unknown, now: Date, zone: string): string[] => {
  const zones = zoneNames(now, zone)
  return strings(value).flatMap((text) =>
    [...text.matchAll(stamped(zones))].flatMap((match) => {
      const ahead = aheadBy(match[2]!, now, zone, zones, match[1] || match[3] || null)
      return ahead !== null && ahead > CLOCK_SLACK_MS
        ? [`"${match[0]}": ${Math.round(ahead / 60_000)} min ahead`]
        : []
    }),
  )
}
