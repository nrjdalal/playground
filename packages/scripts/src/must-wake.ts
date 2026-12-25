// The lines `playground alerts-wait --quiet` can never quiet: each entry is a line built by its writer's function, a queue its writer fills, or fixed words that a test checks against the writer's own source (must-wake.test.ts).
import { guardsRefuseLine, noSkillNameLine } from "./guard-ask"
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
  { example: "watch-stuck.py exited 1; retrying in 5 min", id: "stuck watch", job: "stuck" },
  {
    example:
      "x-worker is still idle after an API-error stop (e), 10m in all; the resume line did not take.",
    id: "unstick",
    job: "unstick",
  },
  {
    example:
      "ops-sweep has been unhealthy (no beat) for 3 passes in a row; up.py is not bringing it back",
    id: "job unhealthy",
    test: /has been unhealthy/,
  },
  {
    example: "ops-sweep is down, and herdr cannot start it: refused",
    id: "job down",
    test: /is down, and herdr cannot start it/,
  },
  { example: "ops-down:dashboard", id: "job down (sweep)", test: /ops-down:/ },
  {
    example: "could not start ops-sweep in herdr (stale); see ops/up.log",
    id: "job not started",
    test: /could not start \S+ in herdr/,
  },
  {
    example: "ops-sweep is stale but its loop, pid 1, is still alive; not starting a second copy",
    id: "job stale, loop alive",
    test: /is still alive; not starting a second copy/,
  },
  {
    example:
      "User timer unit backup.service failed: result exit-code, exit status 1, at 09:00 UTC.",
    id: "timer failed (sweep)",
    test: /User timer unit \S+ failed/,
  },
  { example: "down:x7mh4d-runner", id: "runner down (sweep)", test: /(^|\s)down:/ },
  {
    example: "ops-beat-unreadable:ops-wa.json",
    id: "beat unreadable (sweep)",
    test: /ops-beat-unreadable:/,
  },
  {
    example: "timers-unreadable (exit 1)",
    id: "timers unreadable (sweep)",
    test: /timers-unreadable/,
  },
  {
    example: "roster-unreadable:EACCES",
    id: "roster unreadable (sweep)",
    test: /roster-unreadable:/,
  },
  {
    example: "ops-failing:ops-wa ops-stale:ops-wa",
    id: "job stopped (sweep)",
    test: /ops-(failing|stale):/,
  },
  {
    example: "The Dashboard has not answered for 5 minutes",
    id: "dashboard silent",
    test: /has not answered for/,
  },
  {
    example: "supervisor exited; the dashboard may be down: restart run.sh",
    id: "dashboard supervisor",
    job: "dashboard",
    test: /supervisor exited/,
  },
  {
    example: relayDownLine(true, 1, "the relay"),
    id: "relay down",
    test: /relay (is down|has never run)/,
  },
  { example: relayDownLine(false, 1, "the relay"), id: "sweep late", test: /sweep is late/ },
  { example: peerDownLine("mac", "the key is missing"), id: "peer down", test: /: down: / },
  {
    example: guardsRefuseLine([{ answer: "refused", name: "with a role", words: "no" }], "/repo"),
    id: "guards refuse",
    test: /Guards on the plain call/,
  },
  {
    example: noSkillNameLine("/repo", "/data"),
    id: "no skill name",
    test: /No skill name can be read/,
  },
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
