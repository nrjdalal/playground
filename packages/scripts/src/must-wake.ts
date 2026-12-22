// The lines `playground alerts-wait --quiet` can never quiet: each is built here by the function its writer calls, or names the queue its writer fills, so a reworded line moves its example with it (must-wake.test.ts holds each to its writer).
import { tagged } from "./ops-outbox/drain"
import { isoSeconds } from "./playground/send"
import { alertText } from "./stuck-alert"

export const dueLine = (pr: number, why: string): string =>
  `#${pr} is due to ship: ${why}; ship it by the release skill`

export const lateLine = (pr: number, opsAt: string): string =>
  `#${pr} is still open an hour after Ops was told it is due to ship (${opsAt})`

// The late-stop line's text: the relay's own on a machine that runs it, else the sweep's, each with the next step and naming only what this machine runs.
export const relayDownLine = (relay: boolean, moved: number, resume: string): string => {
  const since = moved ? `since ${isoSeconds(new Date(moved))}` : "since the watch began"
  if (relay)
    return moved
      ? `The ops relay is down: no ops line has gone out ${since}. Resume ${resume}.`
      : `The ops relay has never run: no ops line has gone out ${since}. Resume ${resume}.`
  return moved
    ? `Ops' sweep is late: no ops line has gone out ${since}. Ops runs its sweep, whose step 2 runs ops:outbox.`
    : `The outbox relay has never run: no ops line has gone out ${since}, and this machine relays through Ops' sweep. Ops runs its sweep, whose step 2 runs ops:outbox.`
}

export const peerDownLine = (peer: string, why: string): string => `${peer}: down: ${why}`

// Queues whose every line is one a manager must act on: the owner's own words, the stuck and failed sessions' alerts, the memory brake's holds (run-slot.sh's `notify.sh mem-brake`), the ship-now line to Ops (pr-merge's `sendAs("ops-ship")`) and the dashboard job's DOWN and ANOMALY results (supervisor.sh).
export const MUST_WAKE_JOBS = [
  "dashboard",
  "dm-watch",
  "mem-brake",
  "ship",
  "stuck",
  "stuck-alert",
  "unstick",
  "wa",
] as const

type Entry = { example: string; id: string; job?: string; test?: RegExp }

const stuck = {
  detail: "",
  last: "",
  name: "w-worker",
  reason: "permission",
  state: "stuck",
  task: "",
}

export const MUST_WAKE: Entry[] = [
  { example: "Owner: please look at the dashboard", id: "owner message", job: "wa" },
  { example: "Owner: please look at the dashboard", id: "owner message (DM)", job: "dm-watch" },
  { example: "#1 carries ship-now: ship canary now", id: "ship now", job: "ship" },
  {
    example: "DOWN dev: the dev stack answers nothing",
    id: "dashboard down",
    job: "dashboard",
    test: /\b(ANOMALY|DOWN)\b/,
  },
  {
    example: dueLine(1, "3 user-facing merges have landed"),
    id: "ship due",
    test: /is due to ship/,
  },
  {
    example: lateLine(1, "2026-01-01T00:00:00Z"),
    id: "ship late",
    test: /is still open an hour after/,
  },
  { example: alertText(stuck), id: "stuck session", job: "stuck-alert" },
  {
    example: alertText({ ...stuck, reason: "an error", state: "failed" }),
    id: "failed session",
    job: "stuck-alert",
  },
  {
    example: "run-slot memory brake: w's run has outgrown the Mac",
    id: "memory brake",
    job: "mem-brake",
  },
  {
    example: relayDownLine(true, 1, "the relay"),
    id: "relay down",
    test: /relay (is down|has never run)/,
  },
  { example: relayDownLine(false, 1, "the relay"), id: "sweep late", test: /sweep is late/ },
  { example: peerDownLine("mac", "the key is missing"), id: "peer down", test: /: down: / },
]

const tag = (e: Entry): string => tagged(`ops-${e.job ?? "tick"}.jsonl`, e.example)

// The example line a quiet pattern would silence, or undefined: a pattern that matches none is allowed.
export const quietRefusal = (pattern: RegExp): string | undefined =>
  MUST_WAKE.map(tag).find((line) =>
    new RegExp(pattern.source, pattern.flags.replace(/[gy]/g, "")).test(line),
  )

// Whether a line printed from queue `file` must return whatever the quiet pattern says.
export const mustWake = (file: string, text: string): boolean =>
  MUST_WAKE.some((e) =>
    e.job ? file === `ops-${e.job}.jsonl` && (!e.test || e.test.test(text)) : e.test?.test(text),
  )
