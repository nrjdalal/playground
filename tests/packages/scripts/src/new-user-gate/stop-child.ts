// A stand-in gate run for cli.test.ts: under the gate lock it opens the box argv names, whose install runs in a group of its own, prints that group and waits to be stopped
import { dataDir } from "../../../../../packages/env/src/data-dir"
import { groupLimit, startBox } from "../../../../../packages/scripts/src/new-user-gate/cli"
import { withGateLock } from "../../../../../packages/scripts/src/new-user-gate/lock"

const [box, keep, blocks] = process.argv.slice(2)
await withGateLock(dataDir(), async () => {
  const ready = async () => {
    if (blocks) {
      console.log("0")
      Bun.sleepSync(1_500)
      return {}
    }
    const child = Bun.spawn(["sh", "-c", "sleep 300 & sleep 300"], { detached: true })
    groupLimit(child, 600_000)
    console.log(child.pid)
    return {}
  }
  await startBox(() => box!, ready, keep === "keep", 1)
  if (blocks) Bun.sleepSync(20_000)
  await Bun.sleep(300_000)
  return 0
})
