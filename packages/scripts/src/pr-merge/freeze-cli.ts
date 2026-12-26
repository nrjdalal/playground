import { parseArgs } from "node:util"

import { factoryRepoOf } from "../playground/setting"
import { FREEZE_LAPSE_MS, freezeStatus, heldPath } from "./held"
import { runGh } from "./merge"
import { startShipChecks } from "./ship-checks"
import { freeze, shipperOf, thisMachine, unfreeze } from "./ship-marker"

const USAGE = `Usage: bun run ship:freeze <version>
       bun run ship:freeze --end
       bun run ship:freeze status

Holds every PR at pr:merge and merge-on-ready while a ship is under way, on every install: the
ship marker on GitHub (the repository variable SHIP_MARKER, naming this machine) and held-prs.json's
"*" line (${heldPath()}), so canary holds still from the candidate's pin to its tag. It then starts
the full check run on canary's tip, which ship:merge needs green.

  <version>  a version, vX.Y.Z: sets the marker and writes the "*" line naming it, keeping every
             other line, then starts auto-check-build and auto-test on canary's tip, each unless
             a full run of it there is going or green, and prints each run's link; run it again
             to restart its lapse, ${FREEZE_LAPSE_MS / 3_600_000} hours, after which both hold nothing. It
             refuses on an install factory.shipper does not name, and while another machine's
             marker stands
  --end      removes the "*" line and this machine's marker, once the tag lands or the ship stops
  status     prints the "*" line, its since (or focus's until) and whether it has lapsed, or that
             none is set, and writes nothing

A "*" line Ops wrote by hand holds every PR already and never lapses, so <version> and --end leave it.`

const MESSAGES = {
  kept: 'ship:freeze: the "*" line is one Ops wrote by hand, so it stays for Ops to remove',
  none: 'ship:freeze: no "*" line to remove',
  removed: 'ship:freeze: removed the "*" line',
}

const MARKERS = {
  cleared: "ship:freeze: cleared this machine's ship marker on GitHub",
  kept: "ship:freeze: the ship marker on GitHub names another machine, so it stays",
  none: "ship:freeze: no ship marker on GitHub to clear",
}

try {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: { end: { type: "boolean" }, help: { short: "h", type: "boolean" } },
  })
  const [version = ""] = positionals
  if (values.help || (values.end ? positionals.length !== 0 : positionals.length !== 1)) {
    console.log(USAGE)
    process.exit(values.help ? 0 : 1)
  }
  if (values.end) {
    const ended = await unfreeze(runGh, await factoryRepoOf(), {
      machine: thisMachine(),
      path: heldPath(),
    })
    console.log(MESSAGES[ended.freeze])
    console.log(MARKERS[ended.marker])
  } else if (version === "status") {
    const status = await freezeStatus(heldPath(), Date.now())
    console.log(
      status
        ? `ship:freeze: "*": ${status.line} (${status.until ? `until ${status.until}` : `since ${status.since ?? "no time"}`})${status.lapsed ? ", lapsed: it holds no PR" : ""}`
        : 'ship:freeze: no "*" line is set',
    )
  } else if (!/^v\d+\.\d+\.\d+$/.test(version)) {
    console.error(`ship:freeze: ${version} is not a version (vX.Y.Z), so nothing is written`)
    console.log(USAGE)
    process.exit(1)
  } else {
    const repo = await factoryRepoOf()
    const frozen = await freeze(runGh, repo, version, {
      machine: thisMachine(),
      now: Date.now(),
      path: heldPath(),
      shipper: shipperOf(),
    })
    if ("refusal" in frozen) {
      console.error(`ship:freeze: ${frozen.refusal}`)
      process.exit(1)
    }
    const { kept, line } = frozen
    console.log(`ship:freeze: the ship marker on GitHub names ${thisMachine()} shipping ${version}`)
    console.log(
      kept
        ? `ship:freeze: every PR is held already, by a "*" line Ops wrote by hand, which stays: ${line}`
        : `ship:freeze: every PR is held: ${line}`,
    )
    const checks = await startShipChecks(runGh, repo)
    for (const said of checks.lines) console.log(`ship:freeze: ${said}`)
    if (!checks.ok) process.exit(1)
  }
} catch (error) {
  console.error(`ship:freeze: ${(error as Error).message}`)
  console.log(USAGE)
  process.exit(1)
}
