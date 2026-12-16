import { expect, setDefaultTimeout, test } from "bun:test"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { minutesAgo, spawn } from "./spawn-fake"

// Every case runs spawn.sh, which starts fake processes and waits on them; one took 19.9s on the loaded runner box, so each gets twice that.
setDefaultTimeout(40_000)

// A log of 14 recent pass rows with a line that is not UTF-8 between them, so the gate counts the rows on both sides of it (#3603).
const fresh = (n: number) =>
  [...Array(n)].map(
    () => `${JSON.stringify({ at: minutesAgo(1), gate: null, readings: {}, verdict: "pass" })}\n`,
  )
const withBadLine = () =>
  Buffer.concat([
    Buffer.from(fresh(7).join("")),
    Buffer.from([0xff, 0xfe, 0x0a]),
    Buffer.from(fresh(7).join("")),
  ])
const worker = ["worker", "worker-brave-otter", "b.md"]
const counted = "and 14 started in the last 5 minutes, at or over 11.25: the 15 cores"

test("a line in this machine's capacity.jsonl that is not UTF-8 is skipped, and every good row still counts", async () => {
  const r = await spawn(worker, [], {}, undefined, undefined, (home) =>
    writeFileSync(join(home, ".playground", "ops", "capacity.jsonl"), withBadLine()),
  )
  expect(r.err).toContain(
    `the load gate holds it: max(load1, load5) is 2.00 (load1 1.00, load5 2.00) ${counted}`,
  )
})

test("a line in a peer's capacity.jsonl that is not UTF-8 is skipped, and every good row still counts", async () => {
  const peer = mkdtempSync(join(tmpdir(), "peer-ops-"))
  writeFileSync(join(peer, "capacity.jsonl"), withBadLine())
  try {
    const r = await spawn(worker, [], { SETTINGS_JSON: JSON.stringify({ "slots.peers": [peer] }) })
    expect(r.err).toContain(
      `the load gate holds it: max(load1, load5) is 2.00 (load1 1.00, load5 2.00) ${counted}`,
    )
  } finally {
    rmSync(peer, { force: true, recursive: true })
  }
})
