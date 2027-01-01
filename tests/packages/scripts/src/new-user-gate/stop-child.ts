// A stand-in gate run for cli.test.ts: under the gate lock it opens the box argv names, then, by its third word, waits beside an install that runs in a group of its own, blocks in a synchronous call, fails to get the box ready or ends its box as a whole run does; it prints the install's group, or 0, once a stop can come. Its sleeps outlast the tests' 15 s waits, so an install left running is seen, and end soon after
import { dataDir } from "../../../../../packages/env/src/data-dir"
import { endBox, groupLimit, startBox } from "../../../../../packages/scripts/src/new-user-gate/cli"
import { withGateLock } from "../../../../../packages/scripts/src/new-user-gate/lock"

const [box, keep, how] = process.argv.slice(2)
await withGateLock(dataDir(), async () => {
  const ready = () => {
    if (how === "fails") throw new Error("could not clone")
    return {}
  }
  await startBox(() => box!, ready, keep === "keep", 1)
  if (how === "ends") endBox(box!, keep === "keep")
  if (how === "ends" || how === "blocks") console.log("0")
  if (how === "ends") return 0
  if (how === "blocks") Bun.sleepSync(20_000)
  const child = Bun.spawn(["sh", "-c", "sleep 20 & echo up; sleep 20"], { detached: true })
  // a stop before the shell has a child of its own could not tell its group from the shell alone
  await child.stdout.getReader().read()
  groupLimit(child, 600_000)
  console.log(child.pid)
  await Bun.sleep(20_000)
  return 0
})
